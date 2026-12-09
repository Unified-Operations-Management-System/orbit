package app

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// TestGoodsReceiptFollowsContract drives UC-CA-13 Record Goods Receipt through the real
// HTTP stack and the dev seed, as the mobile app does: a supervisor lists the dock's
// shipments without any prices, records what arrived for CMAU 771045-2 (shp-0009), and the
// owner then sees the landed cost per usable unit on the web. Responses are checked
// against packages/api-spec by contractClient.
func TestGoodsReceiptFollowsContract(t *testing.T) {
	c := newContractClient(t)
	decode := func(body []byte, v any) {
		t.Helper()
		if err := json.Unmarshal(body, v); err != nil {
			t.Fatalf("decode: %v\n%s", err, body)
		}
	}

	// TC-CA-13-10: goods.receive is owner and supervisor by default; employees can't.
	if code, _ := c.do(http.MethodGet, "/cost/receiving", nil); code != http.StatusUnauthorized {
		t.Fatalf("no token: want 401, got %d", code)
	}
	c.token = "dev:employee"
	if code, _ := c.do(http.MethodGet, "/cost/receiving", nil); code != http.StatusForbidden {
		t.Fatalf("employee: want 403, got %d", code)
	}

	// The supervisor receives but can't see costs.
	c.token = "dev:supervisor"
	if code, _ := c.do(http.MethodGet, "/cost/shipments", nil); code != http.StatusForbidden {
		t.Fatalf("supervisor reading costs: want 403, got %d", code)
	}
	code, body := c.do(http.MethodGet, "/cost/receiving", nil)
	if code != http.StatusOK {
		t.Fatalf("receiving list: %d %s", code, body)
	}
	if strings.Contains(string(body), "unitPrice") || strings.Contains(string(body), "landedCost") {
		t.Fatalf("receiving list leaks cost figures: %s", body)
	}
	var list []oapi.ReceivingShipment
	decode(body, &list)
	var shp *oapi.ReceivingShipment
	for i := range list {
		if list[i].Id == "shp-0009" {
			shp = &list[i]
		}
	}
	if shp == nil || shp.Receipt != nil || shp.PurchaseOrderNumber != "PO-1045" || len(shp.Lines) != 2 || shp.Lines[0].ItemName == "" || shp.Lines[0].QuantityShipped != 300 {
		t.Fatalf("shp-0009 to receive: %+v", shp)
	}

	path := "/cost/shipments/shp-0009/receipt"
	line := func(id string, received int, extra map[string]any) map[string]any {
		m := map[string]any{"shipmentLineId": id, "received": received}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}

	// TC-CA-13-03: damaged plus rejected over received is refused (RULE-CA-14).
	bad := map[string]any{"lines": []any{line("L1", 300, nil), line("L2", 150, map[string]any{"damaged": 100, "rejected": 60, "reason": "leaking"})}}
	if code, body := c.do(http.MethodPost, path, bad); code != http.StatusUnprocessableEntity {
		t.Fatalf("RULE-CA-14: want 422, got %d %s", code, body)
	}
	// TC-CA-13-04: more than 2% short without a note is refused (RULE-CA-16).
	short := map[string]any{"lines": []any{line("L1", 290, nil), line("L2", 150, nil)}}
	if code, body := c.do(http.MethodPost, path, short); code != http.StatusUnprocessableEntity {
		t.Fatalf("RULE-CA-16: want 422, got %d %s", code, body)
	}
	if code, _ := c.do(http.MethodPost, "/cost/shipments/shp-nope/receipt", short); code != http.StatusNotFound {
		t.Fatalf("unknown shipment: want 404, got %d", code)
	}

	// TC-CA-13-02 + 04: a valid receipt with damage and a short line is recorded and flagged.
	good := map[string]any{"lines": []any{
		line("L1", 290, map[string]any{"damaged": 6, "reason": "Torn bags", "note": "Ten bags left at the port"}),
		line("L2", 150, nil),
	}}
	code, body = c.do(http.MethodPost, path, good)
	var got oapi.ReceivingShipment
	decode(body, &got)
	if code != http.StatusCreated || got.Receipt == nil || len(got.Receipt.Lines) != 2 || got.Receipt.Discrepancy == nil {
		t.Fatalf("record receipt: %d %s", code, body)
	}
	if got.Receipt.ReceivedBy == "" || !strings.Contains(*got.Receipt.Discrepancy, "290 received against 300 shipped (3.3% short)") {
		t.Fatalf("receipt details: %+v / %s", got.Receipt, deref(got.Receipt.Discrepancy))
	}

	// TC-CA-13-09: a second receipt is refused (extension 8b).
	if code, _ := c.do(http.MethodPost, path, good); code != http.StatusConflict {
		t.Fatalf("second receipt: want 409, got %d", code)
	}

	// UC-CA-15: the owner now sees landed cost per usable unit (290 − 6 = 284 bags).
	c.token = "dev:owner"
	code, body = c.do(http.MethodGet, "/cost/shipments/shp-0009", nil)
	var full oapi.Shipment
	decode(body, &full)
	if code != http.StatusOK || full.Receipt == nil || full.LandedCost.Value[0].PerUsableUnit == nil {
		t.Fatalf("landed cost after receipt: %d %s", code, body)
	}
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
