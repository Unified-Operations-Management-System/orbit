package domain

import (
	"fmt"
	"math/big"
)

// LineCost is one shipment line's landed cost (RULE-CA-05).
type LineCost struct {
	LineID         string
	PurchaseValue  Cents            // CAD
	Charges        map[string]Cents // CAD allocated to this line, by charge id (every charge appears)
	Total          Cents            // CAD
	PerOrderedUnit string           // total / quantity shipped, 4 decimals
	PerUsableUnit  string           // total / usable units received, 4 decimals; empty until received
}

// LandedCost is the domain service behind UC-CA-15 Calculate Landed Cost. It is pure:
// given an order, a shipment and the items, it returns each line's cost in CAD.
//
//  1. Purchase value in CAD = quantity shipped × unit price × rate, to the cent (RULE-CA-05, 10).
//  2. Each charge is converted to CAD at the same rate, to the cent.
//  3. A line-specific charge (duty, supplier credit) goes to its line in full (RULE-CA-08, 17).
//  4. A shared charge is split in proportion to each line's purchase value, or its shipped
//     weight when the method is by weight (RULE-CA-06). Shares are rounded to the cent and
//     the remainder goes to the line with the largest basis, so the lines add up exactly to
//     the charge (RULE-CA-07).
//  5. Recoverable GST/HST is never included (RULE-CA-09).
//  6. Unit costs divide the total by the quantity shipped and, once goods are received, by
//     the usable quantity (RULE-CA-15).
func LandedCost(po PurchaseOrder, s Shipment, items map[string]Item, method Method) ([]LineCost, error) {
	rate, err := s.rate(po)
	if err != nil {
		return nil, fmt.Errorf("shipment %s: %w", s.ID, err)
	}

	lines := make([]LineCost, len(s.Lines))
	basis := make([]*big.Rat, len(s.Lines))
	for i, sl := range s.Lines {
		ol, ok := po.Line(sl.OrderLineID)
		if !ok {
			return nil, fmt.Errorf("shipment %s line %s: order line %s missing", s.ID, sl.ID, sl.OrderLineID)
		}
		foreign := new(big.Rat).Mul(big.NewRat(int64(sl.QuantityShipped), 1), ol.UnitPrice.Rat())
		value := RoundCents(new(big.Rat).Mul(foreign, rate))
		lines[i] = LineCost{LineID: sl.ID, PurchaseValue: value, Charges: map[string]Cents{}}

		switch method {
		case ByValue:
			basis[i] = value.Rat()
		case ByWeight:
			item, ok := items[ol.ItemID]
			if !ok {
				return nil, fmt.Errorf("item %s missing", ol.ItemID)
			}
			kg, err := ParseDecimal(item.WeightKg)
			if err != nil {
				return nil, fmt.Errorf("item %s weight: %w", item.ID, err)
			}
			basis[i] = new(big.Rat).Mul(kg, big.NewRat(int64(sl.QuantityShipped), 1))
		default:
			return nil, fmt.Errorf("unknown allocation method %q", method)
		}
	}

	for _, c := range s.Charges {
		cad, err := chargeInCAD(c, po, rate)
		if err != nil {
			return nil, err
		}
		for i := range lines {
			lines[i].Charges[c.ID] = 0
		}
		if c.LineID != "" {
			i := indexOf(s.Lines, c.LineID)
			if i < 0 {
				return nil, fmt.Errorf("charge %s: line %s missing", c.ID, c.LineID)
			}
			lines[i].Charges[c.ID] = cad
			continue
		}
		for i, share := range Allocate(cad, basis) {
			lines[i].Charges[c.ID] = share
		}
	}

	for i, sl := range s.Lines {
		total := lines[i].PurchaseValue
		for _, v := range lines[i].Charges {
			total += v
		}
		lines[i].Total = total
		if sl.QuantityShipped > 0 {
			lines[i].PerOrderedUnit = Decimal(new(big.Rat).Quo(total.Rat(), big.NewRat(int64(sl.QuantityShipped), 1)), 4)
		}
		if s.Receipt != nil {
			for _, rl := range s.Receipt.Lines {
				if rl.ShipmentLineID == sl.ID && rl.Usable() > 0 {
					lines[i].PerUsableUnit = Decimal(new(big.Rat).Quo(total.Rat(), big.NewRat(int64(rl.Usable()), 1)), 4)
				}
			}
		}
	}
	return lines, nil
}

// Allocate splits amount in proportion to basis, rounding each share to the cent and
// giving the remainder to the largest basis (the first, on a tie) so the shares always add
// up to amount exactly (RULE-CA-07). With no basis at all, the first line takes it all.
func Allocate(amount Cents, basis []*big.Rat) []Cents {
	shares := make([]Cents, len(basis))
	if len(basis) == 0 {
		return shares
	}
	total := new(big.Rat)
	largest := 0
	for i, b := range basis {
		total.Add(total, b)
		if b.Cmp(basis[largest]) > 0 {
			largest = i
		}
	}
	if total.Sign() == 0 {
		shares[0] = amount
		return shares
	}
	var sum Cents
	for i, b := range basis {
		share := new(big.Rat).Mul(amount.Rat(), b)
		shares[i] = RoundCents(share.Quo(share, total))
		sum += shares[i]
	}
	shares[largest] += amount - sum
	return shares
}

// chargeInCAD converts a charge at the shipment's rate. A charge is in CAD or in the
// order's currency; anything else was rejected when it was recorded.
func chargeInCAD(c Charge, po PurchaseOrder, rate *big.Rat) (Cents, error) {
	switch c.Currency {
	case CAD:
		return c.Amount, nil
	case po.Currency:
		return RoundCents(new(big.Rat).Mul(c.Amount.Rat(), rate)), nil
	}
	return 0, fmt.Errorf("charge %s: currency %s is neither CAD nor the order's %s", c.ID, c.Currency, po.Currency)
}

func indexOf(lines []ShipmentLine, id string) int {
	for i, l := range lines {
		if l.ID == id {
			return i
		}
	}
	return -1
}
