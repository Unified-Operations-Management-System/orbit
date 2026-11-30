// Package app is the Cost Analytics application layer: the Cost Capture use cases
// (UC-CA-11 Record Purchase Order, UC-CA-12 Record Shipment Costs, UC-CA-13 Record Goods
// Receipt, UC-CA-14 Review Landed Cost Breakdown, UC-CA-15 Calculate Landed Cost). It checks the caller's permission,
// orchestrates the domain and reaches the database only through domain repositories.
package app

import (
	"context"
	"fmt"
	"strings"
	"time"
	_ "time/tzdata" // company time zone works in containers without zoneinfo

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/domain"
	oamapp "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// Principal is the signed-in caller, as authenticated by OAM.
type Principal = oamapp.Principal

// Deps are the Service's collaborators.
type Deps struct {
	Catalog     domain.Catalog
	Orders      domain.PurchaseOrderRepository
	Shipments   domain.ShipmentRepository
	Permissions oam.PermissionRepository // the editable roles matrix (costs.view)
	Tx          oamapp.TxRunner
	Clock       oamapp.Clock
	NewID       func(prefix string) string
}

// Service implements the Cost Capture use cases.
type Service struct {
	d    Deps
	zone *time.Location
}

// NewService wires a Service. Order dates are company-local (Toronto).
func NewService(d Deps) *Service {
	zone, err := time.LoadLocation("America/Toronto")
	if err != nil {
		zone = time.UTC
	}
	return &Service{d: d, zone: zone}
}

// authorize lets the caller in if the roles matrix grants costs.view to their role.
// Cost figures are company-wide, so there is no team scoping (BR-OAM-R09).
func (s *Service) authorize(ctx context.Context, p Principal) error {
	return s.allow(ctx, p, oam.ActionViewCosts)
}

// allow checks one row of the roles matrix for the caller's role.
func (s *Service) allow(ctx context.Context, p Principal, a oam.Action) error {
	m, err := s.d.Permissions.Get(ctx, p.OrgID)
	if err != nil {
		return err
	}
	return m.Can(p.Role, a)
}

// ShipmentView is a shipment with its order and landed cost under both methods.
type ShipmentView struct {
	Shipment   domain.Shipment
	Order      domain.PurchaseOrder
	Status     domain.CostingStatus
	Missing    []domain.Missing
	LandedCost map[domain.Method][]domain.LineCost
}

// ---------- Reference data ----------

// Suppliers lists suppliers.
func (s *Service) Suppliers(ctx context.Context, p Principal) ([]domain.Supplier, error) {
	if err := s.authorize(ctx, p); err != nil {
		return nil, err
	}
	return s.d.Catalog.Suppliers(ctx, p.OrgID)
}

// AddSupplier adds a supplier from the purchase order form (UC-CA-11 extension 3a).
func (s *Service) AddSupplier(ctx context.Context, p Principal, in domain.Supplier) (domain.Supplier, error) {
	if err := s.authorize(ctx, p); err != nil {
		return domain.Supplier{}, err
	}
	in.Name, in.Country, in.PaymentTerms = strings.TrimSpace(in.Name), strings.TrimSpace(in.Country), strings.TrimSpace(in.PaymentTerms)
	switch {
	case in.Name == "":
		return domain.Supplier{}, domain.ValidationError{Field: "name", Message: "Enter the supplier's name."}
	case !in.Currency.Valid():
		return domain.Supplier{}, domain.ValidationError{Field: "currency", Message: "Currency must be CAD or USD."}
	}
	existing, err := s.d.Catalog.Suppliers(ctx, p.OrgID)
	if err != nil {
		return domain.Supplier{}, err
	}
	for _, e := range existing {
		if strings.EqualFold(e.Name, in.Name) {
			return domain.Supplier{}, domain.ValidationError{Field: "name", Message: "A supplier with this name already exists."}
		}
	}
	if in.Country == "" {
		in.Country = "—"
	}
	in.ID = s.d.NewID("sup")
	return in, s.d.Catalog.AddSupplier(ctx, p.OrgID, in)
}

// Items lists purchasable items.
func (s *Service) Items(ctx context.Context, p Principal) ([]domain.Item, error) {
	if err := s.authorize(ctx, p); err != nil {
		return nil, err
	}
	return s.d.Catalog.Items(ctx, p.OrgID)
}

// ExchangeRates lists the latest rate per foreign currency.
func (s *Service) ExchangeRates(ctx context.Context, p Principal) ([]domain.ExchangeRate, error) {
	if err := s.authorize(ctx, p); err != nil {
		return nil, err
	}
	return s.d.Catalog.LatestRates(ctx, p.OrgID)
}

// ---------- UC-CA-11 Record Purchase Order ----------

// PurchaseOrders lists purchase orders, newest first.
func (s *Service) PurchaseOrders(ctx context.Context, p Principal) ([]domain.PurchaseOrder, error) {
	if err := s.authorize(ctx, p); err != nil {
		return nil, err
	}
	return s.d.Orders.List(ctx, p.OrgID)
}

// PurchaseOrder returns one purchase order.
func (s *Service) PurchaseOrder(ctx context.Context, p Principal, id string) (domain.PurchaseOrder, error) {
	if err := s.authorize(ctx, p); err != nil {
		return domain.PurchaseOrder{}, err
	}
	return s.d.Orders.Get(ctx, p.OrgID, id)
}

// CreatePurchaseOrder validates and saves a new order, numbering it and stamping today's
// provisional rate for a foreign currency (RULE-CA-10), in one transaction.
func (s *Service) CreatePurchaseOrder(ctx context.Context, p Principal, in domain.NewOrder) (domain.PurchaseOrder, error) {
	if err := s.authorize(ctx, p); err != nil {
		return domain.PurchaseOrder{}, err
	}
	suppliers, err := s.d.Catalog.Suppliers(ctx, p.OrgID)
	if err != nil {
		return domain.PurchaseOrder{}, err
	}
	items, err := s.d.Catalog.Items(ctx, p.OrgID)
	if err != nil {
		return domain.PurchaseOrder{}, err
	}
	supplierExists := func(id string) bool { return containsID(suppliers, id, func(x domain.Supplier) string { return x.ID }) }
	itemExists := func(id string) bool { return containsID(items, id, func(x domain.Item) string { return x.ID }) }
	if err := in.Validate(supplierExists, itemExists); err != nil {
		return domain.PurchaseOrder{}, err
	}

	today := s.d.Clock.Now().In(s.zone).Format(time.DateOnly)
	if in.ExpectedDelivery != "" && in.ExpectedDelivery < today {
		return domain.PurchaseOrder{}, domain.ValidationError{Field: "expectedDelivery", Message: "The expected delivery date can't be in the past."}
	}
	po := domain.PurchaseOrder{
		OrgID: p.OrgID, SupplierID: in.SupplierID, OrderDate: today, ExpectedDelivery: in.ExpectedDelivery,
		Currency: in.Currency, Status: in.Status,
	}
	for i, l := range in.Lines {
		po.Lines = append(po.Lines, domain.OrderLine{ID: fmt.Sprintf("POL-%d", i+1), ItemID: l.ItemID, Quantity: l.Quantity, UnitPrice: l.UnitPrice})
	}
	if po.Currency != domain.CAD {
		rate, err := s.d.Catalog.RateOn(ctx, p.OrgID, po.Currency, today)
		if err != nil {
			return domain.PurchaseOrder{}, domain.ValidationError{Field: "currency", Message: "No exchange rate is recorded for " + string(po.Currency) + " yet."}
		}
		po.ProvisionalRate = rate.Rate
	}
	err = s.d.Tx.WithinTx(ctx, func(ctx context.Context) error {
		n, err := s.d.Orders.NextNumber(ctx, p.OrgID)
		if err != nil {
			return err
		}
		po.Number = fmt.Sprintf("PO-%d", n)
		po.ID = fmt.Sprintf("po-%d", n)
		return s.d.Orders.Create(ctx, po)
	})
	return po, err
}

// ---------- UC-CA-14 Review Landed Cost Breakdown / UC-CA-15 Calculate Landed Cost ----------

// Shipments lists shipments with their landed cost, optionally for one order.
func (s *Service) Shipments(ctx context.Context, p Principal, purchaseOrderID string) ([]ShipmentView, error) {
	if err := s.authorize(ctx, p); err != nil {
		return nil, err
	}
	list, err := s.d.Shipments.List(ctx, p.OrgID, purchaseOrderID)
	if err != nil {
		return nil, err
	}
	items, err := s.itemsByID(ctx, p.OrgID)
	if err != nil {
		return nil, err
	}
	orders := map[string]domain.PurchaseOrder{}
	out := make([]ShipmentView, 0, len(list))
	for _, sh := range list {
		po, ok := orders[sh.PurchaseOrderID]
		if !ok {
			if po, err = s.d.Orders.Get(ctx, p.OrgID, sh.PurchaseOrderID); err != nil {
				return nil, err
			}
			orders[po.ID] = po
		}
		v, err := view(sh, po, items)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, nil
}

// Shipment returns one shipment with its landed cost.
func (s *Service) Shipment(ctx context.Context, p Principal, id string) (ShipmentView, error) {
	if err := s.authorize(ctx, p); err != nil {
		return ShipmentView{}, err
	}
	sh, po, err := s.load(ctx, p.OrgID, id)
	if err != nil {
		return ShipmentView{}, err
	}
	items, err := s.itemsByID(ctx, p.OrgID)
	if err != nil {
		return ShipmentView{}, err
	}
	return view(sh, po, items)
}

// ---------- UC-CA-12 Record Shipment Costs ----------

// AddCharge records a charge and returns the recalculated shipment.
func (s *Service) AddCharge(ctx context.Context, p Principal, shipmentID string, c domain.NewCharge) (ShipmentView, error) {
	return s.change(ctx, p, shipmentID, func(sh *domain.Shipment, po domain.PurchaseOrder) error {
		_, err := sh.AddCharge(po, c, sh.NextChargeID())
		return err
	})
}

// SetMethod switches the allocation method (RULE-CA-12).
func (s *Service) SetMethod(ctx context.Context, p Principal, shipmentID string, m domain.Method) (ShipmentView, error) {
	return s.change(ctx, p, shipmentID, func(sh *domain.Shipment, po domain.PurchaseOrder) error {
		return sh.SetMethod(po, m)
	})
}

// Complete marks charges complete and records the settlement (RULE-CA-11).
func (s *Service) Complete(ctx context.Context, p Principal, shipmentID string, settlement *domain.Settlement) (ShipmentView, error) {
	return s.change(ctx, p, shipmentID, func(sh *domain.Shipment, po domain.PurchaseOrder) error {
		return sh.Complete(po, settlement)
	})
}

// change loads a shipment, applies a domain operation and saves it in one transaction,
// then returns the recalculated view.
func (s *Service) change(ctx context.Context, p Principal, id string, apply func(*domain.Shipment, domain.PurchaseOrder) error) (ShipmentView, error) {
	if err := s.authorize(ctx, p); err != nil {
		return ShipmentView{}, err
	}
	var sh domain.Shipment
	var po domain.PurchaseOrder
	err := s.d.Tx.WithinTx(ctx, func(ctx context.Context) error {
		var err error
		if sh, po, err = s.load(ctx, p.OrgID, id); err != nil {
			return err
		}
		if err := apply(&sh, po); err != nil {
			return err
		}
		return s.d.Shipments.Save(ctx, sh)
	})
	if err != nil {
		return ShipmentView{}, err
	}
	items, err := s.itemsByID(ctx, p.OrgID)
	if err != nil {
		return ShipmentView{}, err
	}
	return view(sh, po, items)
}

func (s *Service) load(ctx context.Context, org oam.OrgID, id string) (domain.Shipment, domain.PurchaseOrder, error) {
	sh, err := s.d.Shipments.Get(ctx, org, id)
	if err != nil {
		return sh, domain.PurchaseOrder{}, err
	}
	po, err := s.d.Orders.Get(ctx, org, sh.PurchaseOrderID)
	return sh, po, err
}

func (s *Service) itemsByID(ctx context.Context, org oam.OrgID) (map[string]domain.Item, error) {
	list, err := s.d.Catalog.Items(ctx, org)
	if err != nil {
		return nil, err
	}
	out := make(map[string]domain.Item, len(list))
	for _, it := range list {
		out[it.ID] = it
	}
	return out, nil
}

func view(sh domain.Shipment, po domain.PurchaseOrder, items map[string]domain.Item) (ShipmentView, error) {
	v := ShipmentView{Shipment: sh, Order: po, Status: sh.Status(po), Missing: sh.MissingForFinal(po), LandedCost: map[domain.Method][]domain.LineCost{}}
	for _, m := range domain.Methods {
		lines, err := domain.LandedCost(po, sh, items, m)
		if err != nil {
			return ShipmentView{}, err
		}
		v.LandedCost[m] = lines
	}
	return v, nil
}

func containsID[T any](list []T, id string, key func(T) string) bool {
	for _, x := range list {
		if key(x) == id {
			return true
		}
	}
	return false
}
