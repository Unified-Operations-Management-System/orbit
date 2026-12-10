package app

import (
	"context"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/domain"
)

// ---------- UC-CA-61 Analyze Landed Cost ----------

// AnalysisView is an analysis with the names the screen shows for its items and suppliers.
type AnalysisView struct {
	domain.Analysis
	ItemsByID     map[string]domain.Item
	SuppliersByID map[string]domain.Supplier
}

// Analysis totals landed cost across shipments by charge type and by item and supplier
// (RULE-CA-19…21); finalOnly leaves out provisional shipments.
func (s *Service) Analysis(ctx context.Context, p Principal, finalOnly bool) (AnalysisView, error) {
	if err := s.authorize(ctx, p); err != nil {
		return AnalysisView{}, err
	}
	shipments, err := s.d.Shipments.List(ctx, p.OrgID, "")
	if err != nil {
		return AnalysisView{}, err
	}
	orders, err := s.d.Orders.List(ctx, p.OrgID)
	if err != nil {
		return AnalysisView{}, err
	}
	byID := make(map[string]domain.PurchaseOrder, len(orders))
	for _, po := range orders {
		byID[po.ID] = po
	}
	list := make([]domain.CostedShipment, 0, len(shipments))
	for _, sh := range shipments {
		po, ok := byID[sh.PurchaseOrderID]
		if !ok {
			if po, err = s.d.Orders.Get(ctx, p.OrgID, sh.PurchaseOrderID); err != nil {
				return AnalysisView{}, err
			}
		}
		list = append(list, domain.CostedShipment{Shipment: sh, Order: po})
	}
	items, err := s.itemsByID(ctx, p.OrgID)
	if err != nil {
		return AnalysisView{}, err
	}
	suppliers, err := s.d.Catalog.Suppliers(ctx, p.OrgID)
	if err != nil {
		return AnalysisView{}, err
	}
	a, err := domain.Analyze(list, items, finalOnly)
	if err != nil {
		return AnalysisView{}, err
	}
	v := AnalysisView{Analysis: a, ItemsByID: items, SuppliersByID: make(map[string]domain.Supplier, len(suppliers))}
	for _, sup := range suppliers {
		v.SuppliersByID[sup.ID] = sup
	}
	return v, nil
}
