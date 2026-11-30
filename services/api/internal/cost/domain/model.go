// Package domain is the Cost Analytics domain layer: purchase orders, shipments and
// their charges, and the landed-cost rules (RULE-CA-01…17 in the requirements model).
// It has no knowledge of HTTP or SQL.
package domain

import (
	"errors"
	"math/big"
	"time"

	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// Errors returned by the Cost domain and application layers. Validation problems reuse
// OAM's ValidationError so every area reports them the same way.
var (
	ErrNotFound  = errors.New("not found")
	ErrForbidden = oam.ErrForbidden
	ErrFinal     = errors.New("this landed cost is final; record a late charge as an adjustment (RULE-CA-13)")
)

// ValidationError is OAM's field error (field + message).
type ValidationError = oam.ValidationError

// Currency is an ISO 4217 code. CAD is the home currency (RULE-CA-01).
type Currency string

const (
	CAD Currency = "CAD"
	USD Currency = "USD"
)

// Valid reports whether the currency is one the system trades in.
func (c Currency) Valid() bool { return c == CAD || c == USD }

// Method is how shared charges are split across a shipment's lines (RULE-CA-06).
type Method string

const (
	ByValue  Method = "value"
	ByWeight Method = "weight"
)

// Methods lists both allocation methods in display order.
var Methods = []Method{ByValue, ByWeight}

// CostingStatus is Provisional until settled and complete, then Final.
type CostingStatus string

const (
	Provisional CostingStatus = "provisional"
	Final       CostingStatus = "final"
)

// OrderStatus is a purchase order's lifecycle.
type OrderStatus string

const (
	OrderDraft  OrderStatus = "draft"
	OrderOpen   OrderStatus = "open"
	OrderClosed OrderStatus = "closed"
)

// ChargeType is a kind of shipment charge.
type ChargeType string

const (
	ChargeFreight        ChargeType = "freight"
	ChargeInsurance      ChargeType = "insurance"
	ChargeDuty           ChargeType = "duty"
	ChargeBrokerage      ChargeType = "brokerage"
	ChargePort           ChargeType = "port"
	ChargeDrayage        ChargeType = "drayage"
	ChargeDelivery       ChargeType = "delivery"
	ChargeSupplierCredit ChargeType = "supplier-credit"
	ChargeOther          ChargeType = "other"
)

// Supplier sells to the company.
type Supplier struct {
	ID, Name, Country string
	Currency          Currency
	PaymentTerms      string
}

// Item is a raw material or packaging the company buys.
type Item struct {
	ID, Code, Name, Unit string
	WeightKg             string // decimal, per unit: the basis for allocation by weight
}

// ExchangeRate is CAD per one unit of Currency on Date (YYYY-MM-DD).
type ExchangeRate struct {
	Currency Currency
	Date     string
	Rate     string
}

// OrderLine is one item on a purchase order.
type OrderLine struct {
	ID        string
	ItemID    string
	Quantity  int
	UnitPrice Cents // in the order's currency
}

// PurchaseOrder is what was bought, from whom, at what price (UC-CA-11).
type PurchaseOrder struct {
	ID               string
	OrgID            oam.OrgID
	Number           string
	SupplierID       string
	OrderDate        string // YYYY-MM-DD
	ExpectedDelivery string // YYYY-MM-DD, empty on a draft
	Currency         Currency
	ProvisionalRate  string // CAD per unit on the order date; empty for CAD (RULE-CA-10)
	Status           OrderStatus
	Lines            []OrderLine
}

// Line returns the order line with id.
func (po PurchaseOrder) Line(id string) (OrderLine, bool) {
	for _, l := range po.Lines {
		if l.ID == id {
			return l, true
		}
	}
	return OrderLine{}, false
}

// ShipmentLine is how much of an order line travelled on a shipment.
type ShipmentLine struct {
	ID              string
	OrderLineID     string
	QuantityShipped int
}

// Charge is a cost of getting the goods here. LineID empty means shared across lines.
type Charge struct {
	ID         string
	Type       ChargeType
	Amount     Cents // negative for a supplier credit
	Currency   Currency
	InvoiceRef string
	LineID     string
}

// RecoverableTax is GST/HST paid on import: shown, never part of cost (RULE-CA-09).
type RecoverableTax struct {
	ID, Label string
	Amount    Cents
}

// ReceiptLine is what arrived for one shipment line (UC-CA-13).
type ReceiptLine struct {
	ShipmentLineID              string
	Received, Damaged, Rejected int
	Reason                      string
}

// Usable is the quantity that can be used: received less damaged and rejected.
func (r ReceiptLine) Usable() int { return r.Received - r.Damaged - r.Rejected }

// Receipt is the goods receipt for a shipment.
type Receipt struct {
	ReceivedAt  time.Time
	ReceivedBy  string
	Discrepancy string
	Lines       []ReceiptLine
}

// Settlement is when and at what rate the supplier was paid.
type Settlement struct {
	Date string // YYYY-MM-DD
	Rate string // CAD per unit of the order currency
}

// Shipment carries some or all of a purchase order and collects its charges (UC-CA-12).
type Shipment struct {
	ID               string
	OrgID            oam.OrgID
	PurchaseOrderID  string
	Carrier          string
	Reference        string
	ExpectedArrival  string
	Method           Method
	ChargesComplete  bool
	Settlement       *Settlement
	Lines            []ShipmentLine
	Charges          []Charge
	RecoverableTaxes []RecoverableTax
	Receipt          *Receipt
}

// Line returns the shipment line with id.
func (s Shipment) Line(id string) (ShipmentLine, bool) {
	for _, l := range s.Lines {
		if l.ID == id {
			return l, true
		}
	}
	return ShipmentLine{}, false
}

// Missing is something that keeps a landed cost provisional.
type Missing string

const (
	MissingSettlement      Missing = "settlement-rate"
	MissingChargesComplete Missing = "charges-complete"
)

// MissingForFinal lists what still keeps the cost provisional (RULE-CA-11). CAD
// purchases never need a settlement rate.
func (s Shipment) MissingForFinal(po PurchaseOrder) []Missing {
	out := []Missing{}
	if po.Currency != CAD && s.Settlement == nil {
		out = append(out, MissingSettlement)
	}
	if !s.ChargesComplete {
		out = append(out, MissingChargesComplete)
	}
	return out
}

// Status is Final once nothing is missing (RULE-CA-11), else Provisional (RULE-CA-10).
func (s Shipment) Status(po PurchaseOrder) CostingStatus {
	if len(s.MissingForFinal(po)) == 0 {
		return Final
	}
	return Provisional
}

// rate is CAD per unit of the order currency: 1 for CAD, the settlement rate once the
// supplier is paid, else the provisional rate from the order date (RULE-CA-10).
func (s Shipment) rate(po PurchaseOrder) (*big.Rat, error) {
	switch {
	case po.Currency == CAD:
		return big.NewRat(1, 1), nil
	case s.Settlement != nil:
		return ParseDecimal(s.Settlement.Rate)
	default:
		return ParseDecimal(po.ProvisionalRate)
	}
}
