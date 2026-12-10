package domain

import (
	"context"

	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// Catalog reads and extends the reference data purchase orders point at.
type Catalog interface {
	Suppliers(ctx context.Context, org oam.OrgID) ([]Supplier, error)
	AddSupplier(ctx context.Context, org oam.OrgID, s Supplier) error
	Items(ctx context.Context, org oam.OrgID) ([]Item, error)
	// LatestRates is the newest rate per foreign currency.
	LatestRates(ctx context.Context, org oam.OrgID) ([]ExchangeRate, error)
	// RateOn is the newest rate for currency on or before date, or ErrNotFound.
	RateOn(ctx context.Context, org oam.OrgID, currency Currency, date string) (ExchangeRate, error)
}

// PurchaseOrderRepository reads and writes purchase orders with their lines.
type PurchaseOrderRepository interface {
	List(ctx context.Context, org oam.OrgID) ([]PurchaseOrder, error)
	Get(ctx context.Context, org oam.OrgID, id string) (PurchaseOrder, error)
	// NextNumber is one past the highest order number in the company.
	NextNumber(ctx context.Context, org oam.OrgID) (int, error)
	Create(ctx context.Context, po PurchaseOrder) error
}

// ShipmentRepository reads and writes shipments with their lines, charges, recoverable
// taxes and goods receipt.
type ShipmentRepository interface {
	// List returns shipments by expected arrival; purchaseOrderID narrows it when set.
	List(ctx context.Context, org oam.OrgID, purchaseOrderID string) ([]Shipment, error)
	Get(ctx context.Context, org oam.OrgID, id string) (Shipment, error)
	// NextNumber is one past the highest shipment number in the company (shp-NNNN).
	NextNumber(ctx context.Context, org oam.OrgID) (int, error)
	// Create stores a new shipment with its lines (UC-CA-12 steps 1–3).
	Create(ctx context.Context, s Shipment) error
	// Save updates the shipment's method, completion and settlement and inserts any
	// charges, and the goods receipt, not yet stored. Recorded charges are never changed
	// (RULE-CA-13) and a stored receipt is never overwritten (UC-CA-13 extension 8b).
	Save(ctx context.Context, s Shipment) error
}
