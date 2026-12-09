package app

import (
	"context"
	"errors"
	"fmt"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/domain"
)

// ---------- UC-CA-12 Record Shipment Costs, steps 1–3 ----------

// RecordShipment creates a shipment for an open purchase order, with everything still to
// ship or the quantities given (extension 2a), numbered in the same transaction. An
// unknown order is a validation error on purchaseOrderId.
func (s *Service) RecordShipment(ctx context.Context, p Principal, purchaseOrderID string, in domain.NewShipment) (ShipmentView, error) {
	if err := s.authorize(ctx, p); err != nil {
		return ShipmentView{}, err
	}
	var sh domain.Shipment
	var po domain.PurchaseOrder
	err := s.d.Tx.WithinTx(ctx, func(ctx context.Context) error {
		var err error
		if po, err = s.d.Orders.Get(ctx, p.OrgID, purchaseOrderID); err != nil {
			if errors.Is(err, domain.ErrNotFound) {
				return domain.ValidationError{Field: "purchaseOrderId", Message: "Choose an existing purchase order."}
			}
			return err
		}
		existing, err := s.d.Shipments.List(ctx, p.OrgID, po.ID)
		if err != nil {
			return err
		}
		n, err := s.d.Shipments.NextNumber(ctx, p.OrgID)
		if err != nil {
			return err
		}
		if sh, err = domain.NewShipmentFor(po, existing, in, fmt.Sprintf("shp-%04d", n)); err != nil {
			return err
		}
		return s.d.Shipments.Create(ctx, sh)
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
