package domain

import (
	"fmt"
	"strings"
)

// NewOrderLine is a line as entered on the purchase order form.
type NewOrderLine struct {
	ItemID    string
	Quantity  int
	UnitPrice Cents
}

// NewOrder is a purchase order as entered (UC-CA-11), before it has a number.
type NewOrder struct {
	SupplierID       string
	Currency         Currency
	ExpectedDelivery string
	Status           OrderStatus // draft or open
	Lines            []NewOrderLine
}

// Validate applies RULE-CA-03 and RULE-CA-04. A draft only needs a supplier; an open
// order needs at least one line and a delivery date (UC-CA-11 extension 8a). exists
// reports whether a supplier or item id is known.
func (o NewOrder) Validate(supplierExists, itemExists func(id string) bool) error {
	if o.SupplierID == "" || !supplierExists(o.SupplierID) {
		return ValidationError{Field: "supplierId", Message: "Select an existing supplier (RULE-CA-03)."}
	}
	if !o.Currency.Valid() {
		return ValidationError{Field: "currency", Message: "Currency must be CAD or USD."}
	}
	if o.Status != OrderDraft && o.Status != OrderOpen {
		return ValidationError{Field: "status", Message: "A new order is either a draft or open."}
	}
	seen := map[string]bool{}
	for i, l := range o.Lines {
		field := fmt.Sprintf("lines.%d", i)
		if !itemExists(l.ItemID) {
			return ValidationError{Field: field + ".itemId", Message: "Choose an existing item (RULE-CA-03)."}
		}
		if seen[l.ItemID] {
			return ValidationError{Field: field + ".itemId", Message: "This item is already on the order; combine the lines (extension 6c)."}
		}
		seen[l.ItemID] = true
		if l.Quantity <= 0 {
			return ValidationError{Field: field + ".quantity", Message: "Quantity must be a whole number above zero (RULE-CA-04)."}
		}
		if l.UnitPrice <= 0 {
			return ValidationError{Field: field + ".unitPrice", Message: "Unit price must be above zero (RULE-CA-04)."}
		}
	}
	if o.Status == OrderOpen {
		if len(o.Lines) == 0 {
			return ValidationError{Field: "lines", Message: "Add at least one item (extension 8a)."}
		}
		if o.ExpectedDelivery == "" {
			return ValidationError{Field: "expectedDelivery", Message: "Enter the expected delivery date."}
		}
	}
	return nil
}

// NewCharge is a charge as entered on the shipment screen (UC-CA-12).
type NewCharge struct {
	Type       ChargeType
	Amount     Cents // entered as positive
	Currency   Currency
	InvoiceRef string
	LineID     string
}

// AddCharge validates c against the shipment and appends it with the given id. A
// supplier credit is stored as a negative amount.
func (s *Shipment) AddCharge(po PurchaseOrder, c NewCharge, id string) (Charge, error) {
	if s.Status(po) == Final {
		return Charge{}, ErrFinal
	}
	if c.Amount <= 0 {
		return Charge{}, ValidationError{Field: "amount", Message: "Enter an amount above zero (extension 4e)."}
	}
	if c.Currency != CAD && c.Currency != po.Currency {
		return Charge{}, ValidationError{Field: "currency", Message: fmt.Sprintf("A charge is in CAD or the order's currency (%s).", po.Currency)}
	}
	if c.LineID != "" {
		if _, ok := s.Line(c.LineID); !ok {
			return Charge{}, ValidationError{Field: "lineId", Message: "That line isn't on this shipment."}
		}
	}
	switch {
	case c.Type == ChargeDuty && c.LineID == "":
		return Charge{}, ValidationError{Field: "lineId", Message: "Customs duty belongs to the line(s) on the customs entry. Choose the line (RULE-CA-08)."}
	case c.Type == ChargeSupplierCredit && c.LineID == "":
		return Charge{}, ValidationError{Field: "lineId", Message: "A supplier credit is recorded against the rejected line (RULE-CA-17)."}
	}
	amount := c.Amount
	if c.Type == ChargeSupplierCredit {
		amount = -amount
	}
	charge := Charge{ID: id, Type: c.Type, Amount: amount, Currency: c.Currency, InvoiceRef: strings.TrimSpace(c.InvoiceRef), LineID: c.LineID}
	s.Charges = append(s.Charges, charge)
	return charge, nil
}

// NextChargeID is "C<n>" one past the highest numbered charge on the shipment.
func (s Shipment) NextChargeID() string {
	n := 0
	for _, c := range s.Charges {
		var k int
		if _, err := fmt.Sscanf(c.ID, "C%d", &k); err == nil && k > n {
			n = k
		}
	}
	return fmt.Sprintf("C%d", n+1)
}

// SetMethod switches the allocation method while the cost is provisional (RULE-CA-12).
func (s *Shipment) SetMethod(po PurchaseOrder, m Method) error {
	if m != ByValue && m != ByWeight {
		return ValidationError{Field: "method", Message: "Allocate by value or by weight."}
	}
	if s.Status(po) == Final {
		return ErrFinal
	}
	s.Method = m
	return nil
}

// Complete marks every charge recorded and, for a foreign-currency order, records the
// settlement, after which the landed cost is final (RULE-CA-11).
func (s *Shipment) Complete(po PurchaseOrder, settlement *Settlement) error {
	if s.Status(po) == Final {
		return ErrFinal
	}
	if po.Currency != CAD {
		if settlement == nil {
			return ValidationError{Field: "settlement", Message: "Enter the settlement rate and the date the supplier was paid."}
		}
		r, err := ParseDecimal(settlement.Rate)
		if err != nil || r.Sign() <= 0 {
			return ValidationError{Field: "settlement.rate", Message: "The settlement rate must be above zero."}
		}
		if settlement.Date < po.OrderDate {
			return ValidationError{Field: "settlement.date", Message: "The supplier can't be paid before the order date."}
		}
		s.Settlement = &Settlement{Date: settlement.Date, Rate: Rate(r)}
	}
	s.ChargesComplete = true
	return nil
}
