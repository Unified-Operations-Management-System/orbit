package domain

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

// UC-CA-12 Record Shipment Costs, steps 1–3 and extension 2a: a shipment is created from
// an open purchase order with the quantities still to ship, then collects its charges.

var (
	ErrOrderNotOpen  = errors.New("only an open purchase order can be shipped; a draft must be opened first and a closed order is finished")
	ErrFullyShipped  = errors.New("everything on this purchase order has already been shipped")
	errNoLineShipped = ValidationError{Field: "lines", Message: "Ship at least one unit."}
)

// NewShipmentLine is how much of an order line is on the new shipment.
type NewShipmentLine struct {
	OrderLineID string
	Quantity    int
}

// NewShipment is a shipment as entered by the bookkeeper. With no lines, everything
// still to ship goes on it (step 2); with lines, only those quantities (extension 2a).
type NewShipment struct {
	Carrier, Reference string
	ExpectedArrival    string // YYYY-MM-DD
	Lines              []NewShipmentLine
}

// Remaining is how much of each order line is not on any shipment yet, by order line id.
func Remaining(po PurchaseOrder, shipments []Shipment) map[string]int {
	left := make(map[string]int, len(po.Lines))
	for _, l := range po.Lines {
		left[l.ID] = l.Quantity
	}
	for _, s := range shipments {
		for _, sl := range s.Lines {
			left[sl.OrderLineID] -= sl.QuantityShipped
		}
	}
	return left
}

// NewShipmentFor validates in against the order and its existing shipments and returns
// the shipment to store under id. It starts provisional, allocated by value (step 2).
func NewShipmentFor(po PurchaseOrder, existing []Shipment, in NewShipment, id string) (Shipment, error) {
	if po.Status != OrderOpen {
		return Shipment{}, ErrOrderNotOpen
	}
	left := Remaining(po, existing)
	anyLeft := false
	for _, n := range left {
		anyLeft = anyLeft || n > 0
	}
	if !anyLeft {
		return Shipment{}, ErrFullyShipped
	}

	carrier, reference := strings.TrimSpace(in.Carrier), strings.TrimSpace(in.Reference)
	switch {
	case carrier == "":
		return Shipment{}, ValidationError{Field: "carrier", Message: "Enter the carrier."}
	case reference == "":
		return Shipment{}, ValidationError{Field: "reference", Message: "Enter the shipment reference (container or delivery number)."}
	}
	if _, err := time.Parse(time.DateOnly, in.ExpectedArrival); err != nil {
		return Shipment{}, ValidationError{Field: "expectedArrival", Message: "Enter the expected arrival date."}
	}
	if in.ExpectedArrival < po.OrderDate {
		return Shipment{}, ValidationError{Field: "expectedArrival", Message: "A shipment can't arrive before the order date."}
	}
	for _, s := range existing {
		if strings.EqualFold(s.Reference, reference) {
			return Shipment{}, ValidationError{Field: "reference", Message: "This order already has a shipment with that reference."}
		}
	}

	sh := Shipment{
		ID: id, OrgID: po.OrgID, PurchaseOrderID: po.ID, Carrier: carrier, Reference: reference,
		ExpectedArrival: in.ExpectedArrival, Method: ByValue,
		Lines: []ShipmentLine{}, Charges: []Charge{}, RecoverableTaxes: []RecoverableTax{},
	}
	add := func(orderLineID string, qty int) {
		sh.Lines = append(sh.Lines, ShipmentLine{ID: fmt.Sprintf("L%d", len(sh.Lines)+1), OrderLineID: orderLineID, QuantityShipped: qty})
	}

	if len(in.Lines) == 0 {
		for _, l := range po.Lines {
			if left[l.ID] > 0 {
				add(l.ID, left[l.ID])
			}
		}
		return sh, nil
	}

	seen := map[string]bool{}
	for i, l := range in.Lines {
		field := fmt.Sprintf("lines.%d", i)
		if _, ok := po.Line(l.OrderLineID); !ok {
			return Shipment{}, ValidationError{Field: field + ".purchaseOrderLineId", Message: "That line isn't on this purchase order."}
		}
		if seen[l.OrderLineID] {
			return Shipment{}, ValidationError{Field: field + ".purchaseOrderLineId", Message: "Each order line appears once on a shipment."}
		}
		seen[l.OrderLineID] = true
		switch {
		case l.Quantity < 0:
			return Shipment{}, ValidationError{Field: field + ".quantity", Message: "Quantity can't be negative."}
		case l.Quantity > left[l.OrderLineID]:
			return Shipment{}, ValidationError{Field: field + ".quantity", Message: fmt.Sprintf("Only %d left to ship on this line.", max(left[l.OrderLineID], 0))}
		case l.Quantity > 0:
			add(l.OrderLineID, l.Quantity) // a zero quantity leaves the line for a later shipment
		}
	}
	if len(sh.Lines) == 0 {
		return Shipment{}, errNoLineShipped
	}
	return sh, nil
}
