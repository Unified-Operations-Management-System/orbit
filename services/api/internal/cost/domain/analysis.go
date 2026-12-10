package domain

import (
	"math/big"
	"sort"
)

// UC-CA-61 Analyze Landed Cost: what each material really costs once it reaches the
// warehouse, compared with what was paid the supplier, across every shipment. Like
// LandedCost this is pure; the application layer gathers the shipments.

// CostedShipment is a shipment with its order, ready to analyze.
type CostedShipment struct {
	Shipment Shipment
	Order    PurchaseOrder
}

// ChargeTotal is the CAD total of one charge type across the analysed shipments.
type ChargeTotal struct {
	Type   ChargeType
	Amount Cents
}

// ShipmentPoint is one shipment's figures for an item and supplier: a point on its trend.
type ShipmentPoint struct {
	ShipmentID      string
	Reference       string
	ExpectedArrival string
	Status          CostingStatus
	AwaitingReceipt bool
	Units           int    // usable once received, else shipped (RULE-CA-19)
	PerUnit         string // landed cost per unit, 4 decimals; empty when no units
}

// ItemCost is the landed cost of one item from one supplier across shipments.
type ItemCost struct {
	ItemID, SupplierID string
	Shipments          int
	Units              int // usable once received, else shipped (RULE-CA-19)
	QuantityShipped    int
	PurchaseValue      Cents  // CAD
	LandedCost         Cents  // CAD
	PurchasePerUnit    string // purchase value ÷ quantity shipped, 4 decimals
	LandedPerUnit      string // landed cost ÷ units, 4 decimals; empty when no units (RULE-CA-19)
	UpliftPercent      string // RULE-CA-20, 1 decimal; empty when there is no per-unit figure
	AwaitingReceipt    bool   // at least one shipment not received yet
	Provisional        bool   // at least one shipment still provisional
	History            []ShipmentPoint
	upliftRat          *big.Rat
}

// Analysis is the result of UC-CA-61.
type Analysis struct {
	FinalOnly           bool // only final shipments were analysed (RULE-CA-21)
	Shipments           int  // shipments analysed
	ProvisionalIncluded int
	PurchaseValue       Cents // CAD
	Charges             []ChargeTotal
	LandedCost          Cents // CAD: purchase value plus every charge total
	Items               []ItemCost
}

// chargeOrder is the display order of charge types, as on the shipment screens.
var chargeOrder = []ChargeType{
	ChargeFreight, ChargeInsurance, ChargeDuty, ChargeBrokerage, ChargePort,
	ChargeDrayage, ChargeDelivery, ChargeSupplierCredit, ChargeOther,
}

// Analyze totals the landed cost of the given shipments (each under its own allocation
// method, RULE-CA-21) by charge type and by item and supplier; finalOnly leaves out
// provisional shipments. Items are ordered by uplift, highest first; history points by
// expected arrival, oldest first.
func Analyze(list []CostedShipment, items map[string]Item, finalOnly bool) (Analysis, error) {
	sorted := append([]CostedShipment(nil), list...)
	sort.SliceStable(sorted, func(i, j int) bool {
		a, b := sorted[i].Shipment, sorted[j].Shipment
		if a.ExpectedArrival != b.ExpectedArrival {
			return a.ExpectedArrival < b.ExpectedArrival
		}
		return a.ID < b.ID
	})

	out := Analysis{FinalOnly: finalOnly, Charges: []ChargeTotal{}, Items: []ItemCost{}}
	byType := map[ChargeType]Cents{}
	type key struct{ item, supplier string }
	groups := map[key]*ItemCost{}
	var order []key

	for _, cs := range sorted {
		sh, po := cs.Shipment, cs.Order
		status := sh.Status(po)
		if finalOnly && status != Final {
			continue
		}
		lines, err := LandedCost(po, sh, items, sh.Method)
		if err != nil {
			return Analysis{}, err
		}
		out.Shipments++
		if status == Provisional {
			out.ProvisionalIncluded++
		}
		types := make(map[string]ChargeType, len(sh.Charges))
		for _, c := range sh.Charges {
			types[c.ID] = c.Type
		}

		// One point per item on this shipment, in case an item is on two lines.
		type point struct {
			ShipmentPoint
			total Cents
		}
		points := map[key]*point{}
		for i, lc := range lines {
			sl := sh.Lines[i]
			ol, _ := po.Line(sl.OrderLineID) // LandedCost already checked it exists
			k := key{ol.ItemID, po.SupplierID}
			g, ok := groups[k]
			if !ok {
				g = &ItemCost{ItemID: ol.ItemID, SupplierID: po.SupplierID, History: []ShipmentPoint{}}
				groups[k] = g
				order = append(order, k)
			}
			p, ok := points[k]
			if !ok {
				p = &point{ShipmentPoint: ShipmentPoint{ShipmentID: sh.ID, Reference: sh.Reference, ExpectedArrival: sh.ExpectedArrival, Status: status}}
				points[k] = p
				g.Shipments++
				if status == Provisional {
					g.Provisional = true
				}
			}

			units, received := usableUnits(sh, sl)
			if !received {
				p.AwaitingReceipt, g.AwaitingReceipt = true, true
			}
			p.Units += units
			g.Units += units
			g.QuantityShipped += sl.QuantityShipped
			g.PurchaseValue += lc.PurchaseValue
			g.LandedCost += lc.Total
			out.PurchaseValue += lc.PurchaseValue
			out.LandedCost += lc.Total
			for id, amount := range lc.Charges {
				byType[types[id]] += amount
			}
			p.total += lc.Total
		}
		for k, p := range points {
			p.PerUnit = perUnit(p.total, p.Units)
			groups[k].History = append(groups[k].History, p.ShipmentPoint)
		}
	}

	for _, t := range chargeOrder {
		if amount, ok := byType[t]; ok {
			out.Charges = append(out.Charges, ChargeTotal{Type: t, Amount: amount})
		}
	}
	for _, k := range order {
		g := groups[k]
		if g.QuantityShipped > 0 {
			g.PurchasePerUnit = Decimal(new(big.Rat).Quo(g.PurchaseValue.Rat(), big.NewRat(int64(g.QuantityShipped), 1)), 4)
		}
		g.LandedPerUnit = perUnit(g.LandedCost, g.Units)
		if g.Units > 0 && g.PurchaseValue > 0 {
			// uplift = (landed ÷ units) ÷ (purchase ÷ shipped) − 1, kept exact until display.
			landed := new(big.Rat).Quo(g.LandedCost.Rat(), big.NewRat(int64(g.Units), 1))
			paid := new(big.Rat).Quo(g.PurchaseValue.Rat(), big.NewRat(int64(g.QuantityShipped), 1))
			u := new(big.Rat).Sub(new(big.Rat).Quo(landed, paid), big.NewRat(1, 1))
			g.upliftRat = u.Mul(u, big.NewRat(100, 1))
			g.UpliftPercent = Decimal(g.upliftRat, 1)
		}
		out.Items = append(out.Items, *g)
	}
	sort.SliceStable(out.Items, func(i, j int) bool {
		a, b := out.Items[i].upliftRat, out.Items[j].upliftRat
		switch {
		case a == nil:
			return false
		case b == nil:
			return true
		}
		return a.Cmp(b) > 0
	})
	return out, nil
}

// usableUnits is the line's usable quantity once received, else its shipped quantity.
func usableUnits(sh Shipment, sl ShipmentLine) (units int, received bool) {
	if sh.Receipt == nil {
		return sl.QuantityShipped, false
	}
	for _, rl := range sh.Receipt.Lines {
		if rl.ShipmentLineID == sl.ID {
			return rl.Usable(), true
		}
	}
	return 0, true // received, but this line never arrived
}

func perUnit(total Cents, units int) string {
	if units <= 0 {
		return ""
	}
	return Decimal(new(big.Rat).Quo(total.Rat(), big.NewRat(int64(units), 1)), 4)
}
