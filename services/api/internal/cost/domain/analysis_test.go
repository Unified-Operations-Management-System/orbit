package domain_test

import (
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/domain"
)

// UC-CA-61 Analyze Landed Cost. Expected figures were worked out by hand from the same
// sample shipments as UC-CA-15 (exact fractions, rounded only for display):
//
//	SHP-0007 (final)        total 31,958.36  yam L1 12,628.66 / 394 usable
//	SHP-0009 (provisional)  total 18,118.94  yam L1  9,706.57 / 300 shipped, not received
//	SHP-0010 (provisional)  total  5,460.00  carton L2 1,902.73 / 1,950 usable
//
// Yam flour from Lagos Agro: (12,628.66 + 9,706.57) ÷ (394 + 300) = 32.1833 per unit,
// against (10,152.80 + 7,697.81) ÷ 700 = 25.5009 paid, so the uplift is 26.2%.

func sample() []domain.CostedShipment {
	o42, o45, o46 := po1042(), po1045(), po1046()
	o42.SupplierID, o45.SupplierID, o46.SupplierID = "SUP-01", "SUP-01", "SUP-02"
	s7, s9, s10 := shp0007(), shp0009(), shp0010()
	s7.ExpectedArrival, s9.ExpectedArrival, s10.ExpectedArrival = "2026-09-29", "2026-10-27", "2026-10-14"
	// Listed out of arrival order on purpose: history must still run oldest first.
	return []domain.CostedShipment{{Shipment: s9, Order: o45}, {Shipment: s7, Order: o42}, {Shipment: s10, Order: o46}}
}

func analyze(t *testing.T, list []domain.CostedShipment, finalOnly bool) domain.Analysis {
	t.Helper()
	a, err := domain.Analyze(list, items, finalOnly)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func itemCost(t *testing.T, a domain.Analysis, itemID, supplierID string) domain.ItemCost {
	t.Helper()
	for _, ic := range a.Items {
		if ic.ItemID == itemID && ic.SupplierID == supplierID {
			return ic
		}
	}
	t.Fatalf("no row for %s from %s", itemID, supplierID)
	return domain.ItemCost{}
}

// TC-CA-61-01: the charge-type split adds up exactly to the total landed cost.
func TestAnalysisChargeSplitAddsUp(t *testing.T) {
	a := analyze(t, sample(), false)
	if a.Shipments != 3 || a.ProvisionalIncluded != 2 {
		t.Fatalf("shipments %d (provisional %d), want 3 (2)", a.Shipments, a.ProvisionalIncluded)
	}
	want := []struct {
		t      domain.ChargeType
		amount string
	}{
		{domain.ChargeFreight, "7948.50"}, {domain.ChargeInsurance, "438.55"}, {domain.ChargeDuty, "1240.00"},
		{domain.ChargeBrokerage, "425.00"}, {domain.ChargePort, "310.00"}, {domain.ChargeDrayage, "650.00"},
		{domain.ChargeDelivery, "180.00"},
	}
	if len(a.Charges) != len(want) {
		t.Fatalf("%d charge types, want %d: %+v", len(a.Charges), len(want), a.Charges)
	}
	sum := a.PurchaseValue
	for i, w := range want {
		if a.Charges[i].Type != w.t || a.Charges[i].Amount.String() != w.amount {
			t.Errorf("charge %d = %s %s, want %s %s", i, a.Charges[i].Type, a.Charges[i].Amount, w.t, w.amount)
		}
		sum += a.Charges[i].Amount
	}
	if a.PurchaseValue.String() != "44345.25" || a.LandedCost.String() != "55537.30" {
		t.Errorf("purchase %s landed %s, want 44345.25 and 55537.30", a.PurchaseValue, a.LandedCost)
	}
	if sum != a.LandedCost {
		t.Errorf("purchase value + charges = %s, landed cost %s", sum, a.LandedCost)
	}
}

// TC-CA-61-02 / 03 / 04: weighted average over usable (received) and shipped (awaiting)
// units, the uplift from the hand calculation, and the awaiting-receipt label.
func TestAnalysisAverageAndUplift(t *testing.T) {
	a := analyze(t, sample(), false)
	yam := itemCost(t, a, "ITM-YAM", "SUP-01")
	checks := []struct{ name, got, want string }{
		{"landed cost", yam.LandedCost.String(), "22335.23"},
		{"purchase value", yam.PurchaseValue.String(), "17850.61"},
		{"landed per unit", yam.LandedPerUnit, "32.1833"},
		{"purchase per unit", yam.PurchasePerUnit, "25.5009"},
		{"uplift", yam.UpliftPercent, "26.2"},
	}
	for _, c := range checks {
		if c.got != c.want {
			t.Errorf("yam %s = %s, want %s", c.name, c.got, c.want)
		}
	}
	if yam.Units != 694 || yam.QuantityShipped != 700 || yam.Shipments != 2 {
		t.Errorf("yam units %d shipped %d shipments %d, want 694, 700, 2", yam.Units, yam.QuantityShipped, yam.Shipments)
	}
	if !yam.AwaitingReceipt || !yam.Provisional {
		t.Error("yam includes SHP-0009, so it should be awaiting receipt and provisional")
	}
	cas := itemCost(t, a, "ITM-CAS", "SUP-01")
	if cas.AwaitingReceipt || cas.Provisional || cas.LandedPerUnit != "23.8921" || cas.UpliftPercent != "24.4" {
		t.Errorf("cassava = %+v, want final, received, 23.8921 and 24.4%%", cas)
	}

	// Highest uplift first: palm oil 33.9, yam 26.2, cassava 24.4, cartons 6.0608, film 6.0605.
	var order []string
	for _, ic := range a.Items {
		order = append(order, ic.ItemID+" "+ic.UpliftPercent)
	}
	want := []string{"ITM-PALM 33.9", "ITM-YAM 26.2", "ITM-CAS 24.4", "ITM-CTN 6.1", "ITM-FILM 6.1"}
	for i := range want {
		if i >= len(order) || order[i] != want[i] {
			t.Fatalf("order = %v, want %v", order, want)
		}
	}
}

// TC-CA-61-05: a line with nothing usable adds its cost but no units.
func TestAnalysisNothingUsable(t *testing.T) {
	list := sample()[2:] // SHP-0010 only
	list[0].Shipment.Receipt.Lines[0] = domain.ReceiptLine{ShipmentLineID: "L1", Received: 40, Damaged: 30, Rejected: 10}
	a := analyze(t, list, false)
	film := itemCost(t, a, "ITM-FILM", "SUP-02")
	if film.Units != 0 || film.LandedPerUnit != "" || film.UpliftPercent != "" || film.LandedCost.String() != "3557.27" {
		t.Errorf("film = %+v, want its cost 3557.27 with no units, per-unit or uplift", film)
	}
	if film.History[0].PerUnit != "" {
		t.Errorf("film history per unit = %q, want none", film.History[0].PerUnit)
	}
	if a.Items[len(a.Items)-1].ItemID != "ITM-FILM" {
		t.Error("a row without an uplift should sort last")
	}
}

// TC-CA-61-06: "final only" leaves out provisional shipments.
func TestAnalysisFinalOnly(t *testing.T) {
	a := analyze(t, sample(), true)
	if a.Shipments != 1 || a.ProvisionalIncluded != 0 || a.LandedCost.String() != "31958.36" {
		t.Fatalf("final only: %d shipments, %d provisional, landed %s; want 1, 0, 31958.36", a.Shipments, a.ProvisionalIncluded, a.LandedCost)
	}
	yam := itemCost(t, a, "ITM-YAM", "SUP-01")
	if yam.LandedPerUnit != "32.0524" || yam.UpliftPercent != "26.3" || yam.Provisional || yam.AwaitingReceipt {
		t.Errorf("yam final only = %+v, want 32.0524 and 26.3%%, final and received", yam)
	}
	if len(a.Items) != 3 {
		t.Errorf("%d rows, want the 3 items on SHP-0007", len(a.Items))
	}

	none := analyze(t, sample()[:1], true)
	if none.Shipments != 0 || len(none.Items) != 0 || len(none.Charges) != 0 || none.LandedCost != 0 {
		t.Errorf("no final shipments: %+v, want an empty analysis", none)
	}
}

// TC-CA-61-07: history lists an item's shipments oldest to newest, with each one's per-unit figure.
func TestAnalysisHistory(t *testing.T) {
	a := analyze(t, sample(), false)
	yam := itemCost(t, a, "ITM-YAM", "SUP-01")
	if len(yam.History) != 2 {
		t.Fatalf("yam history has %d points, want 2", len(yam.History))
	}
	first, second := yam.History[0], yam.History[1]
	if first.ShipmentID != "shp-0007" || first.PerUnit != "32.0524" || first.Units != 394 || first.AwaitingReceipt || first.Status != domain.Final {
		t.Errorf("first point = %+v, want SHP-0007 final at 32.0524 over 394 usable", first)
	}
	if second.ShipmentID != "shp-0009" || second.PerUnit != "32.3552" || second.Units != 300 || !second.AwaitingReceipt || second.Status != domain.Provisional {
		t.Errorf("second point = %+v, want SHP-0009 provisional at 32.3552 over 300 shipped", second)
	}
}
