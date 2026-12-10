package app

import (
	"context"
	"strings"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/domain"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// ---------- UC-CA-13 Record Goods Receipt ----------
//
// Receiving happens on a phone at the dock, usually by a supervisor. It is gated by the
// goods.receive row of the roles matrix, not costs.view, and the views below carry no
// prices or charges: a supervisor sees what to count, never what it cost.

// ReceivingLine is one shipment line as the receiver sees it.
type ReceivingLine struct {
	ID              string
	ItemName, Unit  string
	QuantityShipped int
}

// ReceivingView is a shipment to receive (or already received), without any cost figures.
type ReceivingView struct {
	ID, Reference, Carrier string
	PurchaseOrderID        string
	PurchaseOrderNumber    string
	SupplierName           string
	ExpectedArrival        string
	Lines                  []ReceivingLine
	Receipt                *domain.Receipt
}

// ReceivingShipments lists shipments for the receiving dock by expected arrival
// (UC-CA-13 steps 1–2). Received ones are included so a second receiver can see that the
// work is done (extension 8b).
func (s *Service) ReceivingShipments(ctx context.Context, p Principal) ([]ReceivingView, error) {
	if err := s.allow(ctx, p, oam.ActionReceiveGoods); err != nil {
		return nil, err
	}
	list, err := s.d.Shipments.List(ctx, p.OrgID, "")
	if err != nil {
		return nil, err
	}
	ref, err := s.reference(ctx, p.OrgID)
	if err != nil {
		return nil, err
	}
	out := make([]ReceivingView, 0, len(list))
	for _, sh := range list {
		po, err := ref.order(ctx, s, p.OrgID, sh.PurchaseOrderID)
		if err != nil {
			return nil, err
		}
		out = append(out, ref.view(sh, po))
	}
	return out, nil
}

// RecordReceipt records what arrived for a shipment (UC-CA-13 steps 7–9) in one
// transaction. The landed cost per usable unit follows from the receipt on the next read
// (UC-CA-15, RULE-CA-18).
func (s *Service) RecordReceipt(ctx context.Context, p Principal, shipmentID string, lines []domain.NewReceiptLine) (ReceivingView, error) {
	if err := s.allow(ctx, p, oam.ActionReceiveGoods); err != nil {
		return ReceivingView{}, err
	}
	ref, err := s.reference(ctx, p.OrgID)
	if err != nil {
		return ReceivingView{}, err
	}
	by := strings.TrimSpace(p.Name)
	if by == "" {
		by = string(p.Email)
	}
	var sh domain.Shipment
	var po domain.PurchaseOrder
	err = s.d.Tx.WithinTx(ctx, func(ctx context.Context) error {
		var err error
		if sh, po, err = s.load(ctx, p.OrgID, shipmentID); err != nil {
			return err
		}
		if err := sh.Receive(po, ref.items, lines, s.d.Clock.Now(), by); err != nil {
			return err
		}
		return s.d.Shipments.Save(ctx, sh)
	})
	if err != nil {
		return ReceivingView{}, err
	}
	return ref.view(sh, po), nil
}

// receivingRef is the reference data a receiving view needs, loaded once per request.
type receivingRef struct {
	items     map[string]domain.Item
	suppliers map[string]string
	orders    map[string]domain.PurchaseOrder
}

func (s *Service) reference(ctx context.Context, org oam.OrgID) (*receivingRef, error) {
	items, err := s.itemsByID(ctx, org)
	if err != nil {
		return nil, err
	}
	sups, err := s.d.Catalog.Suppliers(ctx, org)
	if err != nil {
		return nil, err
	}
	names := make(map[string]string, len(sups))
	for _, x := range sups {
		names[x.ID] = x.Name
	}
	return &receivingRef{items: items, suppliers: names, orders: map[string]domain.PurchaseOrder{}}, nil
}

func (r *receivingRef) order(ctx context.Context, s *Service, org oam.OrgID, id string) (domain.PurchaseOrder, error) {
	if po, ok := r.orders[id]; ok {
		return po, nil
	}
	po, err := s.d.Orders.Get(ctx, org, id)
	if err == nil {
		r.orders[id] = po
	}
	return po, err
}

func (r *receivingRef) view(sh domain.Shipment, po domain.PurchaseOrder) ReceivingView {
	v := ReceivingView{
		ID: sh.ID, Reference: sh.Reference, Carrier: sh.Carrier, PurchaseOrderID: po.ID, PurchaseOrderNumber: po.Number,
		SupplierName: r.suppliers[po.SupplierID], ExpectedArrival: sh.ExpectedArrival, Receipt: sh.Receipt,
	}
	for _, l := range sh.Lines {
		line := ReceivingLine{ID: l.ID, QuantityShipped: l.QuantityShipped, ItemName: "Line " + l.ID}
		if ol, ok := po.Line(l.OrderLineID); ok {
			if it, ok := r.items[ol.ItemID]; ok {
				line.ItemName, line.Unit = it.Name, it.Unit
			}
		}
		v.Lines = append(v.Lines, line)
	}
	return v
}
