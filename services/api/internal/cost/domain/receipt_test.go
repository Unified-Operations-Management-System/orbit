package domain_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/domain"
)

// UC-CA-13 Record Goods Receipt. Test names follow the Validation Model test cases
// (TC-CA-13-xx in "Record Goods Receipt Test Plan").

var receivedAt = time.Date(2026, 11, 30, 14, 5, 0, 0, time.UTC)

var named = map[string]domain.Item{
	"ITM-YAM":  {ID: "ITM-YAM", Name: "Yam flour", WeightKg: "25"},
	"ITM-PALM": {ID: "ITM-PALM", Name: "Red palm oil", WeightKg: "18.4"},
}

func asShipped() []domain.NewReceiptLine {
	return []domain.NewReceiptLine{{ShipmentLineID: "L1", Received: 300}, {ShipmentLineID: "L2", Received: 150}}
}

func receive(t *testing.T, in []domain.NewReceiptLine) (domain.Shipment, error) {
	t.Helper()
	s := shp0009()
	err := s.Receive(po1045(), named, in, receivedAt, "Receiving supervisor")
	return s, err
}

func wantField(t *testing.T, err error, field string) {
	t.Helper()
	var ve domain.ValidationError
	if !errors.As(err, &ve) || ve.Field != field {
		t.Fatalf("want validation error on %s, got %v", field, err)
	}
}

// TC-CA-13-01: everything arrived as shipped (main scenario, extension 5a).
func TestReceiveAllAsShipped(t *testing.T) {
	s, err := receive(t, asShipped())
	if err != nil {
		t.Fatal(err)
	}
	r := s.Receipt
	if r == nil || len(r.Lines) != 2 || r.ReceivedBy != "Receiving supervisor" || !r.ReceivedAt.Equal(receivedAt) || r.Discrepancy != "" {
		t.Fatalf("receipt: %+v", r)
	}
	if r.Lines[0].Usable() != 300 || r.Lines[1].Usable() != 150 {
		t.Fatalf("usable: %+v", r.Lines)
	}
}

// TC-CA-13-02: damaged and rejected goods reduce the usable quantity and need a reason
// (step 6, RULE-CA-14), and the landed cost per usable unit is recalculated (UC-CA-15).
func TestReceiveDamagedNeedsReasonAndRaisesUnitCost(t *testing.T) {
	in := asShipped()
	in[0].Damaged = 6
	if _, err := receive(t, in); err == nil {
		t.Fatal("damaged without a reason was accepted")
	} else {
		wantField(t, err, "lines.L1.reason")
	}
	in[0].Reason = "torn bags"
	s, err := receive(t, in)
	if err != nil {
		t.Fatal(err)
	}
	if s.Receipt.Lines[0].Usable() != 294 {
		t.Fatalf("usable L1 = %d, want 294", s.Receipt.Lines[0].Usable())
	}
	lines, err := domain.LandedCost(po1045(), s, named, domain.ByValue)
	if err != nil {
		t.Fatal(err)
	}
	usable, err1 := domain.ParseDecimal(lines[0].PerUsableUnit)
	ordered, err2 := domain.ParseDecimal(lines[0].PerOrderedUnit)
	if err1 != nil || err2 != nil || usable.Cmp(ordered) <= 0 {
		t.Fatalf("per usable unit %q should exceed per ordered unit %q once 6 bags are damaged", lines[0].PerUsableUnit, lines[0].PerOrderedUnit)
	}
}

// TC-CA-13-03: damaged plus rejected may not exceed received (extension 6a, RULE-CA-14).
func TestReceiveDamagedPlusRejectedCannotExceedReceived(t *testing.T) {
	in := asShipped()
	in[1] = domain.NewReceiptLine{ShipmentLineID: "L2", Received: 150, Damaged: 100, Rejected: 51, Reason: "leaking"}
	_, err := receive(t, in)
	wantField(t, err, "lines.L2.damaged")
}

// TC-CA-13-04: more than 2% short needs a note and is flagged for the bookkeeper
// (extension 5b, RULE-CA-16).
func TestReceiveShortOverThresholdIsFlagged(t *testing.T) {
	in := asShipped()
	in[0].Received = 290 // 3.3% short
	_, err := receive(t, in)
	wantField(t, err, "lines.L1.note")

	in[0].Note = "Ten bags left at the port"
	s, err := receive(t, in)
	if err != nil {
		t.Fatal(err)
	}
	want := "Yam flour: 290 received against 300 shipped (3.3% short). Note: Ten bags left at the port. Flagged for the bookkeeper."
	if s.Receipt.Discrepancy != want {
		t.Fatalf("discrepancy:\n got %q\nwant %q", s.Receipt.Discrepancy, want)
	}
}

// TC-CA-13-05: within 2% is not a discrepancy; exactly 2% is not flagged either.
func TestReceiveWithinThresholdIsNotFlagged(t *testing.T) {
	for received, flagged := range map[int]bool{300: false, 294: false, 293: true, 306: false, 307: true} {
		if got := domain.IsDiscrepancy(received, 300); got != flagged {
			t.Errorf("IsDiscrepancy(%d, 300) = %v, want %v", received, got, flagged)
		}
	}
	in := asShipped()
	in[0].Received = 294
	s, err := receive(t, in)
	if err != nil || s.Receipt.Discrepancy != "" {
		t.Fatalf("294 of 300: err %v, discrepancy %q", err, s.Receipt.Discrepancy)
	}
}

// TC-CA-13-06: more than shipped must be confirmed as an overage (extension 5c).
func TestReceiveOverageMustBeConfirmed(t *testing.T) {
	in := asShipped()
	in[1].Received = 152 // 1.3% over: no note needed, but the overage must be confirmed
	_, err := receive(t, in)
	wantField(t, err, "lines.L2.overageConfirmed")
	in[1].OverageConfirmed = true
	if _, err := receive(t, in); err != nil {
		t.Fatal(err)
	}
}

// TC-CA-13-07: rejected goods returned to the supplier ask for a supplier credit
// (extension 6b, RULE-CA-17); only rejected goods can be returned.
func TestReceiveReturnedToSupplier(t *testing.T) {
	in := asShipped()
	in[1].ReturnedToSupplier = true
	_, err := receive(t, in)
	wantField(t, err, "lines.L2.returnedToSupplier")

	in[1] = domain.NewReceiptLine{ShipmentLineID: "L2", Received: 150, Rejected: 3, Reason: "Seals broken.", ReturnedToSupplier: true}
	s, err := receive(t, in)
	if err != nil {
		t.Fatal(err)
	}
	if r := s.Receipt.Lines[1].Reason; !strings.HasPrefix(r, "Seals broken. Returned to supplier") {
		t.Fatalf("reason %q", r)
	}
}

// TC-CA-13-08: every line is entered once, and only lines on the shipment.
func TestReceiveEveryLineOnce(t *testing.T) {
	_, err := receive(t, asShipped()[:1])
	wantField(t, err, "lines")
	_, err = receive(t, append(asShipped(), domain.NewReceiptLine{ShipmentLineID: "L1", Received: 1}))
	wantField(t, err, "lines.2.shipmentLineId")
	_, err = receive(t, append(asShipped(), domain.NewReceiptLine{ShipmentLineID: "L9", Received: 1}))
	wantField(t, err, "lines.2.shipmentLineId")
	in := asShipped()
	in[0].Received = -1
	_, err = receive(t, in)
	wantField(t, err, "lines.L1")
}

// TC-CA-13-09: a shipment is received once; a second receipt is refused (extension 8b).
func TestReceiveTwiceIsRefused(t *testing.T) {
	s, err := receive(t, asShipped())
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Receive(po1045(), named, asShipped(), receivedAt, "Someone else"); !errors.Is(err, domain.ErrAlreadyReceived) {
		t.Fatalf("second receipt: want ErrAlreadyReceived, got %v", err)
	}
}
