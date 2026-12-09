package domain

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

// ErrAlreadyReceived is returned when a shipment already has a goods receipt (UC-CA-13
// extension 8b): only one receipt is recorded per shipment.
var ErrAlreadyReceived = errors.New("this shipment has already been received; add a correction note instead (UC-CA-13 extension 8b)")

// DiscrepancyPercent is the RULE-CA-16 threshold: a received quantity more than this far
// from the shipped quantity is flagged for the bookkeeper.
const DiscrepancyPercent = 2

// IsDiscrepancy reports whether received differs from shipped by more than
// DiscrepancyPercent (RULE-CA-16). Integer arithmetic, so 2.0% exactly is not flagged.
func IsDiscrepancy(received, shipped int) bool {
	if shipped <= 0 {
		return received != 0
	}
	diff := received - shipped
	if diff < 0 {
		diff = -diff
	}
	return diff*100 > DiscrepancyPercent*shipped
}

// NewReceiptLine is what the supervisor entered for one shipment line (UC-CA-13 steps 5–6).
type NewReceiptLine struct {
	ShipmentLineID              string
	Received, Damaged, Rejected int
	Reason                      string // why goods were damaged or rejected (step 6)
	Note                        string // explains a difference over 2% (extension 5b, RULE-CA-16)
	OverageConfirmed            bool   // more arrived than shipped and the supervisor confirmed it (extension 5c)
	ReturnedToSupplier          bool   // rejected goods go back for a supplier credit (extension 6b)
}

// Receive records the goods receipt for the shipment (UC-CA-13 steps 7–8). Every
// shipment line must be entered once. It enforces RULE-CA-14 (damaged + rejected never
// exceed received) and RULE-CA-16 (a difference over 2% needs a note and is flagged for
// the bookkeeper). items names the lines in the discrepancy summary.
func (s *Shipment) Receive(po PurchaseOrder, items map[string]Item, in []NewReceiptLine, at time.Time, by string) error {
	if s.Receipt != nil {
		return ErrAlreadyReceived
	}
	entered := make(map[string]NewReceiptLine, len(in))
	for i, l := range in {
		field := fmt.Sprintf("lines.%d", i)
		if _, ok := s.Line(l.ShipmentLineID); !ok {
			return ValidationError{Field: field + ".shipmentLineId", Message: "That line isn't on this shipment."}
		}
		if _, dup := entered[l.ShipmentLineID]; dup {
			return ValidationError{Field: field + ".shipmentLineId", Message: "Each line is received once."}
		}
		entered[l.ShipmentLineID] = l
	}

	rec := Receipt{ReceivedAt: at.UTC().Truncate(time.Second), ReceivedBy: by}
	var flagged []string
	for _, sl := range s.Lines {
		l, ok := entered[sl.ID]
		if !ok {
			return ValidationError{Field: "lines", Message: fmt.Sprintf("Enter what arrived for line %s.", sl.ID)}
		}
		field := "lines." + sl.ID
		name := s.itemName(po, items, sl)
		reason, note := strings.TrimSpace(l.Reason), strings.TrimSpace(l.Note)
		switch {
		case l.Received < 0 || l.Damaged < 0 || l.Rejected < 0:
			return ValidationError{Field: field, Message: "Quantities can't be negative."}
		case l.Damaged+l.Rejected > l.Received:
			return ValidationError{Field: field + ".damaged", Message: fmt.Sprintf("%s: damaged plus rejected can't be more than received (RULE-CA-14).", name)}
		case (l.Damaged > 0 || l.Rejected > 0) && reason == "":
			return ValidationError{Field: field + ".reason", Message: fmt.Sprintf("%s: say why goods were damaged or rejected.", name)}
		case l.ReturnedToSupplier && l.Rejected == 0:
			return ValidationError{Field: field + ".returnedToSupplier", Message: fmt.Sprintf("%s: only rejected goods can be returned to the supplier.", name)}
		case l.Received > sl.QuantityShipped && !l.OverageConfirmed:
			return ValidationError{Field: field + ".overageConfirmed", Message: fmt.Sprintf("%s: more arrived than shipped. Confirm the overage.", name)}
		case IsDiscrepancy(l.Received, sl.QuantityShipped) && note == "":
			return ValidationError{Field: field + ".note", Message: fmt.Sprintf("%s: received is more than %d%% off what was shipped. Add a note (RULE-CA-16).", name, DiscrepancyPercent)}
		}

		if l.ReturnedToSupplier {
			reason = strings.TrimSuffix(reason, ".") + ". Returned to supplier; request a supplier credit (RULE-CA-17)."
		}
		rec.Lines = append(rec.Lines, ReceiptLine{ShipmentLineID: sl.ID, Received: l.Received, Damaged: l.Damaged, Rejected: l.Rejected, Reason: reason})
		if IsDiscrepancy(l.Received, sl.QuantityShipped) {
			flagged = append(flagged, discrepancyText(name, l.Received, sl.QuantityShipped, note))
		}
	}
	if len(flagged) > 0 {
		rec.Discrepancy = strings.Join(flagged, " ") + " Flagged for the bookkeeper."
	}
	s.Receipt = &rec
	return nil
}

// itemName is the item's name for a shipment line, or the line id if it can't be found.
func (s Shipment) itemName(po PurchaseOrder, items map[string]Item, sl ShipmentLine) string {
	if ol, ok := po.Line(sl.OrderLineID); ok {
		if it, ok := items[ol.ItemID]; ok && it.Name != "" {
			return it.Name
		}
	}
	return "Line " + sl.ID
}

// discrepancyText reads like "Cartons: 1,950 received against 2,000 shipped (2.5% short)."
func discrepancyText(name string, received, shipped int, note string) string {
	diff := received - shipped
	word := "over"
	if diff < 0 {
		word, diff = "short", -diff
	}
	tenths := 0
	if shipped > 0 {
		tenths = (diff*1000 + shipped/2) / shipped // percent to one decimal, rounded
	}
	out := fmt.Sprintf("%s: %s received against %s shipped (%d.%d%% %s).", name, thousands(received), thousands(shipped), tenths/10, tenths%10, word)
	if note != "" {
		out += " Note: " + strings.TrimSuffix(note, ".") + "."
	}
	return out
}

func thousands(n int) string {
	s := fmt.Sprint(n)
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return s
}
