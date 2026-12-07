package domain_test

import (
	"errors"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/domain"
)

// UC-CA-12 steps 1–3 and extension 2a: recording a shipment against an open order.
// PO-1045 orders 300 yam flour (POL-1) and 150 palm oil (POL-2).

func open1045() domain.PurchaseOrder {
	po := po1045()
	po.Status = domain.OrderOpen
	return po
}

func entry(lines ...domain.NewShipmentLine) domain.NewShipment {
	return domain.NewShipment{Carrier: " CMA CGM ", Reference: "CMAU 771045-2", ExpectedArrival: "2026-10-27", Lines: lines}
}

func field(err error) string {
	var ve domain.ValidationError
	if errors.As(err, &ve) {
		return ve.Field
	}
	return ""
}

// TC-CA-12-01: with no lines, the shipment carries everything on the order, by value, provisional.
func TestNewShipmentShipsEverything(t *testing.T) {
	po := open1045()
	sh, err := domain.NewShipmentFor(po, nil, entry(), "shp-0011")
	if err != nil {
		t.Fatal(err)
	}
	if sh.ID != "shp-0011" || sh.PurchaseOrderID != "po-1045" || sh.Carrier != "CMA CGM" || sh.Method != domain.ByValue || sh.Status(po) != domain.Provisional {
		t.Fatalf("shipment = %+v", sh)
	}
	want := []domain.ShipmentLine{{ID: "L1", OrderLineID: "POL-1", QuantityShipped: 300}, {ID: "L2", OrderLineID: "POL-2", QuantityShipped: 150}}
	if len(sh.Lines) != 2 || sh.Lines[0] != want[0] || sh.Lines[1] != want[1] {
		t.Fatalf("lines = %+v, want %+v", sh.Lines, want)
	}
	if _, err := domain.LandedCost(po, sh, items, sh.Method); err != nil {
		t.Fatalf("a new shipment should cost without charges: %v", err)
	}
}

// TC-CA-12-02: a partial shipment leaves the rest on the order, and the next one gets only the rest.
func TestNewShipmentPartialThenRest(t *testing.T) {
	po := open1045()
	first, err := domain.NewShipmentFor(po, nil, entry(domain.NewShipmentLine{OrderLineID: "POL-1", Quantity: 200}, domain.NewShipmentLine{OrderLineID: "POL-2", Quantity: 0}), "shp-0011")
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Lines) != 1 || first.Lines[0].QuantityShipped != 200 {
		t.Fatalf("first = %+v, want only 200 yam flour", first.Lines)
	}
	left := domain.Remaining(po, []domain.Shipment{first})
	if left["POL-1"] != 100 || left["POL-2"] != 150 {
		t.Fatalf("remaining = %v, want POL-1 100 and POL-2 150", left)
	}

	rest := entry()
	rest.Reference = "CMAU 771045-3"
	second, err := domain.NewShipmentFor(po, []domain.Shipment{first}, rest, "shp-0012")
	if err != nil {
		t.Fatal(err)
	}
	if len(second.Lines) != 2 || second.Lines[0].QuantityShipped != 100 || second.Lines[1].QuantityShipped != 150 {
		t.Fatalf("second = %+v, want 100 yam flour and 150 palm oil", second.Lines)
	}
	if _, err := domain.NewShipmentFor(po, []domain.Shipment{first, second}, entry(), "shp-0013"); !errors.Is(err, domain.ErrFullyShipped) {
		t.Fatalf("third shipment: want ErrFullyShipped, got %v", err)
	}
}

// TC-CA-12-03: only an open order can be shipped.
func TestNewShipmentNeedsOpenOrder(t *testing.T) {
	for _, status := range []domain.OrderStatus{domain.OrderDraft, domain.OrderClosed} {
		po := open1045()
		po.Status = status
		if _, err := domain.NewShipmentFor(po, nil, entry(), "shp-0011"); !errors.Is(err, domain.ErrOrderNotOpen) {
			t.Errorf("%s order: want ErrOrderNotOpen, got %v", status, err)
		}
	}
}

// TC-CA-12-04: what the bookkeeper enters is checked field by field.
func TestNewShipmentValidation(t *testing.T) {
	po := open1045()
	existing := []domain.Shipment{{Reference: "MSKU 1", Lines: []domain.ShipmentLine{{OrderLineID: "POL-1", QuantityShipped: 250}}}}
	line := func(id string, q int) domain.NewShipmentLine { return domain.NewShipmentLine{OrderLineID: id, Quantity: q} }
	cases := []struct {
		name  string
		edit  func(*domain.NewShipment)
		field string
	}{
		{"no carrier", func(n *domain.NewShipment) { n.Carrier = "  " }, "carrier"},
		{"no reference", func(n *domain.NewShipment) { n.Reference = "" }, "reference"},
		{"reference already on the order", func(n *domain.NewShipment) { n.Reference = "msku 1" }, "reference"},
		{"no arrival date", func(n *domain.NewShipment) { n.ExpectedArrival = "" }, "expectedArrival"},
		{"arrives before the order", func(n *domain.NewShipment) { n.ExpectedArrival = "2026-09-20" }, "expectedArrival"},
		{"line not on the order", func(n *domain.NewShipment) { n.Lines = append(n.Lines, line("POL-9", 1)) }, "lines.0.purchaseOrderLineId"},
		{"line twice", func(n *domain.NewShipment) { n.Lines = append(n.Lines, line("POL-2", 1), line("POL-2", 1)) }, "lines.1.purchaseOrderLineId"},
		{"more than is left", func(n *domain.NewShipment) { n.Lines = append(n.Lines, line("POL-1", 51)) }, "lines.0.quantity"},
		{"negative quantity", func(n *domain.NewShipment) { n.Lines = append(n.Lines, line("POL-2", -1)) }, "lines.0.quantity"},
		{"nothing shipped", func(n *domain.NewShipment) { n.Lines = append(n.Lines, line("POL-1", 0), line("POL-2", 0)) }, "lines"},
	}
	for _, c := range cases {
		in := entry()
		c.edit(&in)
		_, err := domain.NewShipmentFor(po, existing, in, "shp-0011")
		if got := field(err); got != c.field {
			t.Errorf("%s: field %q (%v), want %q", c.name, got, err, c.field)
		}
	}
	// Exactly what is left is fine.
	if _, err := domain.NewShipmentFor(po, existing, entry(line("POL-1", 50)), "shp-0011"); err != nil {
		t.Errorf("shipping the last 50: %v", err)
	}
}
