package domain_test

import (
	"errors"
	"math/big"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/domain"
)

// Fixtures are the Inception prototype's sample shipments. Their expected figures were
// worked out by hand for the requirements model (UC-CA-15 worked example, SHP-0007) and
// shown on the web prototype; the API must reproduce them to the cent (SCRUM-80).

var items = map[string]domain.Item{
	"ITM-YAM":  {ID: "ITM-YAM", WeightKg: "25"},
	"ITM-CAS":  {ID: "ITM-CAS", WeightKg: "25"},
	"ITM-PALM": {ID: "ITM-PALM", WeightKg: "18.4"},
	"ITM-FILM": {ID: "ITM-FILM", WeightKg: "22"},
	"ITM-CTN":  {ID: "ITM-CTN", WeightKg: "0.35"},
}

func cents(s string) domain.Cents {
	c, err := domain.ParseMoney(s)
	if err != nil {
		panic(err)
	}
	return c
}

func po1042() domain.PurchaseOrder {
	return domain.PurchaseOrder{ID: "po-1042", OrderDate: "2026-08-24", Currency: domain.USD, ProvisionalRate: "1.3650", Lines: []domain.OrderLine{
		{ID: "POL-1", ItemID: "ITM-YAM", Quantity: 400, UnitPrice: cents("18.50")},
		{ID: "POL-2", ItemID: "ITM-CAS", Quantity: 300, UnitPrice: cents("14.00")},
		{ID: "POL-3", ItemID: "ITM-PALM", Quantity: 200, UnitPrice: cents("32.00")},
	}}
}

func shp0007() domain.Shipment {
	return domain.Shipment{
		ID: "shp-0007", Method: domain.ByValue, ChargesComplete: true,
		Settlement: &domain.Settlement{Date: "2026-10-08", Rate: "1.3720"},
		Lines:      []domain.ShipmentLine{{ID: "L1", OrderLineID: "POL-1", QuantityShipped: 400}, {ID: "L2", OrderLineID: "POL-2", QuantityShipped: 300}, {ID: "L3", OrderLineID: "POL-3", QuantityShipped: 200}},
		Charges: []domain.Charge{
			{ID: "C1", Type: domain.ChargeFreight, Amount: cents("3200.00"), Currency: domain.USD},
			{ID: "C2", Type: domain.ChargeInsurance, Amount: cents("180.00"), Currency: domain.USD},
			{ID: "C3", Type: domain.ChargeDuty, Amount: cents("1240.00"), Currency: domain.CAD, LineID: "L3"},
			{ID: "C4", Type: domain.ChargeBrokerage, Amount: cents("425.00"), Currency: domain.CAD},
			{ID: "C5", Type: domain.ChargePort, Amount: cents("310.00"), Currency: domain.CAD},
			{ID: "C6", Type: domain.ChargeDrayage, Amount: cents("650.00"), Currency: domain.CAD},
		},
		RecoverableTaxes: []domain.RecoverableTax{{ID: "T1", Amount: cents("1290.50")}},
		Receipt: &domain.Receipt{Lines: []domain.ReceiptLine{
			{ShipmentLineID: "L1", Received: 400, Damaged: 6}, {ShipmentLineID: "L2", Received: 300}, {ShipmentLineID: "L3", Received: 200, Damaged: 2},
		}},
	}
}

func po1045() domain.PurchaseOrder {
	return domain.PurchaseOrder{ID: "po-1045", OrderDate: "2026-09-21", Currency: domain.USD, ProvisionalRate: "1.3685", Lines: []domain.OrderLine{
		{ID: "POL-1", ItemID: "ITM-YAM", Quantity: 300, UnitPrice: cents("18.75")},
		{ID: "POL-2", ItemID: "ITM-PALM", Quantity: 150, UnitPrice: cents("32.50")},
	}}
}

func shp0009() domain.Shipment {
	return domain.Shipment{
		ID: "shp-0009", Method: domain.ByValue,
		Lines: []domain.ShipmentLine{{ID: "L1", OrderLineID: "POL-1", QuantityShipped: 300}, {ID: "L2", OrderLineID: "POL-2", QuantityShipped: 150}},
		Charges: []domain.Charge{
			{ID: "C1", Type: domain.ChargeFreight, Amount: cents("2600.00"), Currency: domain.USD},
			{ID: "C2", Type: domain.ChargeInsurance, Amount: cents("140.00"), Currency: domain.USD},
		},
	}
}

func po1046() domain.PurchaseOrder {
	return domain.PurchaseOrder{ID: "po-1046", OrderDate: "2026-10-05", Currency: domain.CAD, Lines: []domain.OrderLine{
		{ID: "POL-1", ItemID: "ITM-FILM", Quantity: 40, UnitPrice: cents("86.00")},
		{ID: "POL-2", ItemID: "ITM-CTN", Quantity: 2000, UnitPrice: cents("0.92")},
	}}
}

func shp0010() domain.Shipment {
	return domain.Shipment{
		ID: "shp-0010", Method: domain.ByValue,
		Lines:   []domain.ShipmentLine{{ID: "L1", OrderLineID: "POL-1", QuantityShipped: 40}, {ID: "L2", OrderLineID: "POL-2", QuantityShipped: 2000}},
		Charges: []domain.Charge{{ID: "C1", Type: domain.ChargeDelivery, Amount: cents("180.00"), Currency: domain.CAD}},
		Receipt: &domain.Receipt{Lines: []domain.ReceiptLine{{ShipmentLineID: "L1", Received: 40, Damaged: 1}, {ShipmentLineID: "L2", Received: 1950}}},
	}
}

// want is one line's expected figures: purchase value, charges in id order, total, unit costs.
type want struct {
	value   string
	charges []string
	total   string
	ordered string
	usable  string
}

func check(t *testing.T, po domain.PurchaseOrder, s domain.Shipment, m domain.Method, expected []want) {
	t.Helper()
	got, err := domain.LandedCost(po, s, items, m)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != len(expected) {
		t.Fatalf("%s by %s: %d lines, want %d", s.ID, m, len(got), len(expected))
	}
	for i, w := range expected {
		g := got[i]
		if g.PurchaseValue.String() != w.value || g.Total.String() != w.total || g.PerOrderedUnit != w.ordered || g.PerUsableUnit != w.usable {
			t.Errorf("%s %s by %s: value %s total %s ordered %s usable %q, want %s %s %s %q",
				s.ID, g.LineID, m, g.PurchaseValue, g.Total, g.PerOrderedUnit, g.PerUsableUnit, w.value, w.total, w.ordered, w.usable)
		}
		for j, c := range s.Charges {
			if g.Charges[c.ID].String() != w.charges[j] {
				t.Errorf("%s %s by %s charge %s: %s, want %s", s.ID, g.LineID, m, c.ID, g.Charges[c.ID], w.charges[j])
			}
		}
	}
}

func TestWorkedExampleByValue(t *testing.T) {
	check(t, po1042(), shp0007(), domain.ByValue, []want{
		{"10152.80", []string{"1804.94", "101.53", "0.00", "174.72", "127.45", "267.22"}, "12628.66", "31.5717", "32.0524"},
		{"5762.40", []string{"1024.43", "57.62", "0.00", "99.17", "72.33", "151.67"}, "7167.62", "23.8921", "23.8921"},
		{"8780.80", []string{"1561.03", "87.81", "1240.00", "151.11", "110.22", "231.11"}, "12162.08", "60.8104", "61.4246"},
	})
}

func TestWorkedExampleByWeight(t *testing.T) {
	check(t, po1042(), shp0007(), domain.ByWeight, []want{
		{"10152.80", []string{"2072.90", "116.60", "0.00", "200.66", "146.37", "306.89"}, "12996.22", "32.4906", "32.9853"},
		{"5762.40", []string{"1554.67", "87.45", "0.00", "150.50", "109.77", "230.17"}, "7894.96", "26.3165", "26.3165"},
		{"8780.80", []string{"762.83", "42.91", "1240.00", "73.84", "53.86", "112.94"}, "11067.18", "55.3359", "55.8948"},
	})
}

func TestProvisionalUsesOrderDateRate(t *testing.T) {
	check(t, po1045(), shp0009(), domain.ByValue, []want{
		{"7697.81", []string{"1906.12", "102.64"}, "9706.57", "32.3552", ""},
		{"6671.44", []string{"1651.98", "88.95"}, "8412.37", "56.0825", ""},
	})
	check(t, po1045(), shp0009(), domain.ByWeight, []want{
		{"7697.81", []string{"2600.95", "140.05"}, "10438.81", "34.7960", ""},
		{"6671.44", []string{"957.15", "51.54"}, "7680.13", "51.2009", ""},
	})
}

func TestCADOrderWithShortReceipt(t *testing.T) {
	check(t, po1046(), shp0010(), domain.ByValue, []want{
		{"3440.00", []string{"117.27"}, "3557.27", "88.9318", "91.2121"},
		{"1840.00", []string{"62.73"}, "1902.73", "0.9514", "0.9758"},
	})
	check(t, po1046(), shp0010(), domain.ByWeight, []want{
		{"3440.00", []string{"100.25"}, "3540.25", "88.5063", "90.7756"},
		{"1840.00", []string{"79.75"}, "1919.75", "0.9599", "0.9845"},
	})
}

func TestAllocateAlwaysAddsUp(t *testing.T) {
	// Three equal lines can't split one cent evenly: the remainder goes to the first largest.
	got := domain.Allocate(100, []*big.Rat{big.NewRat(1, 1), big.NewRat(1, 1), big.NewRat(1, 1)})
	if got[0] != 34 || got[1] != 33 || got[2] != 33 {
		t.Fatalf("got %v", got)
	}
	// Negative amounts (credits) split the same way.
	got = domain.Allocate(-100, []*big.Rat{big.NewRat(1, 1), big.NewRat(2, 1)})
	if got[0]+got[1] != -100 || got[1] != -67 {
		t.Fatalf("got %v", got)
	}
}

func TestStatusAndMissing(t *testing.T) {
	if s := shp0007(); s.Status(po1042()) != domain.Final {
		t.Fatal("settled and complete should be final")
	}
	s := shp0009()
	if s.Status(po1045()) != domain.Provisional || len(s.MissingForFinal(po1045())) != 2 {
		t.Fatalf("missing %v", s.MissingForFinal(po1045()))
	}
	// CAD orders need no settlement rate.
	c := shp0010()
	if m := c.MissingForFinal(po1046()); len(m) != 1 || m[0] != domain.MissingChargesComplete {
		t.Fatalf("missing %v", m)
	}
}

func TestAddChargeRules(t *testing.T) {
	po, s := po1045(), shp0009()
	var ve domain.ValidationError
	if _, err := s.AddCharge(po, domain.NewCharge{Type: domain.ChargeDuty, Amount: 100, Currency: domain.CAD}, "C3"); !errors.As(err, &ve) || ve.Field != "lineId" {
		t.Fatalf("duty without a line: %v", err)
	}
	if _, err := s.AddCharge(po, domain.NewCharge{Type: domain.ChargeFreight, Amount: 0, Currency: domain.CAD}, "C3"); !errors.As(err, &ve) {
		t.Fatalf("zero amount: %v", err)
	}
	c, err := s.AddCharge(po, domain.NewCharge{Type: domain.ChargeSupplierCredit, Amount: 5000, Currency: domain.USD, LineID: "L2"}, s.NextChargeID())
	if err != nil || c.ID != "C3" || c.Amount != -5000 {
		t.Fatalf("credit: %+v %v", c, err)
	}
	final := shp0007()
	if _, err := final.AddCharge(po1042(), domain.NewCharge{Type: domain.ChargeOther, Amount: 100, Currency: domain.CAD}, "C7"); !errors.Is(err, domain.ErrFinal) {
		t.Fatalf("final shipment: %v", err)
	}
	if err := final.SetMethod(po1042(), domain.ByWeight); !errors.Is(err, domain.ErrFinal) {
		t.Fatalf("method on final: %v", err)
	}
}

func TestCompleteMakesFinal(t *testing.T) {
	po, s := po1045(), shp0009()
	if err := s.Complete(po, nil); err == nil {
		t.Fatal("USD order needs a settlement")
	}
	if err := s.Complete(po, &domain.Settlement{Date: "2026-11-02", Rate: "1.371"}); err != nil {
		t.Fatal(err)
	}
	if s.Status(po) != domain.Final || s.Settlement.Rate != "1.3710" {
		t.Fatalf("status %s rate %s", s.Status(po), s.Settlement.Rate)
	}
}

func TestMoney(t *testing.T) {
	for in, out := range map[string]string{"12": "12.00", "12.5": "12.50", "-0.07": "-0.07", "1240.00": "1240.00"} {
		if c, err := domain.ParseMoney(in); err != nil || c.String() != out {
			t.Errorf("%s -> %s %v", in, c, err)
		}
	}
	if _, err := domain.ParseMoney("1.234"); err == nil {
		t.Error("three decimals should fail")
	}
	if got := domain.RoundCents(big.NewRat(-5, 1000)); got != -1 {
		t.Errorf("-0.005 rounds away from zero: %d", got)
	}
}
