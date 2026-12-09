package app

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// TestRecordShipmentFollowsContract drives UC-CA-12 steps 1–3 through the real HTTP stack:
// a new open order is shipped in two parts, then charged, and every response is checked
// against the contract. Every seeded order is already fully shipped, draft or closed.
func TestRecordShipmentFollowsContract(t *testing.T) {
	c := newContractClient(t)
	decode := func(body []byte, v any) {
		t.Helper()
		if err := json.Unmarshal(body, v); err != nil {
			t.Fatalf("decode: %v\n%s", err, body)
		}
	}
	ship := func(body map[string]any) (int, oapi.Shipment) {
		t.Helper()
		code, raw := c.do(http.MethodPost, "/cost/shipments", body)
		var s oapi.Shipment
		if code == http.StatusCreated {
			decode(raw, &s)
		}
		return code, s
	}
	body := func(po, ref string, lines ...map[string]any) map[string]any {
		b := map[string]any{"purchaseOrderId": po, "carrier": "Northern Packaging fleet", "reference": ref, "expectedArrival": "2027-07-02"}
		if lines != nil {
			b["lines"] = lines
		}
		return b
	}

	if code, _ := ship(body("po-1046", "X")); code != http.StatusUnauthorized {
		t.Fatalf("no token: want 401, got %d", code)
	}
	c.token = "dev:employee"
	if code, _ := ship(body("po-1046", "X")); code != http.StatusForbidden {
		t.Fatalf("employee: want 403, got %d", code)
	}
	c.token = "dev:owner"

	// TC-CA-12-03 and fully shipped: the seed's draft order and its fully shipped open order.
	if code, _ := ship(body("po-1047", "X")); code != http.StatusConflict {
		t.Fatalf("draft order: want 409, got %d", code)
	}
	if code, _ := ship(body("po-1046", "X")); code != http.StatusConflict {
		t.Fatalf("fully shipped order: want 409, got %d", code)
	}
	if code, _ := ship(body("po-nope", "X")); code != http.StatusUnprocessableEntity {
		t.Fatalf("unknown order: want 422, got %d", code)
	}

	code, raw := c.do(http.MethodPost, "/cost/purchase-orders", map[string]any{
		"supplierId": "SUP-02", "currency": "CAD", "status": "open", "expectedDelivery": "2027-07-01",
		"lines": []map[string]any{{"itemId": "ITM-FILM", "quantity": 30, "unitPrice": "86.00"}, {"itemId": "ITM-CTN", "quantity": 1000, "unitPrice": "0.92"}},
	})
	var po oapi.PurchaseOrder
	decode(raw, &po)
	if code != http.StatusCreated {
		t.Fatalf("create order: %d %s", code, raw)
	}

	// TC-CA-12-02: part of the order now, the rest later.
	if code, _ := ship(body(po.Id, "NPC-1", map[string]any{"purchaseOrderLineId": "POL-2", "quantity": 1001})); code != http.StatusUnprocessableEntity {
		t.Fatalf("more than ordered: want 422, got %d", code)
	}
	code, first := ship(body(po.Id, "NPC-1", map[string]any{"purchaseOrderLineId": "POL-2", "quantity": 600}))
	if code != http.StatusCreated || first.Id != "shp-0011" || first.CostingStatus != oapi.Provisional || first.AllocationMethod != oapi.Value ||
		len(first.Lines) != 1 || first.Lines[0].QuantityShipped != 600 || first.LandedCost.Value[0].Total != "552.00" {
		t.Fatalf("first shipment: %d %+v", code, first)
	}
	if code, _ := ship(body(po.Id, "npc-1")); code != http.StatusUnprocessableEntity {
		t.Fatalf("reference reused on the order: want 422, got %d", code)
	}
	// TC-CA-12-01: no lines ships everything still to ship.
	code, second := ship(body(po.Id, "NPC-2"))
	if code != http.StatusCreated || second.Id != "shp-0012" || len(second.Lines) != 2 ||
		second.Lines[0].QuantityShipped != 30 || second.Lines[1].QuantityShipped != 400 {
		t.Fatalf("second shipment: %d %+v", code, second)
	}
	if code, _ := ship(body(po.Id, "NPC-3")); code != http.StatusConflict {
		t.Fatalf("third shipment: want 409, got %d", code)
	}

	// The new shipment takes charges like any other (UC-CA-12 steps 4–5) and is listed on its order.
	code, raw = c.do(http.MethodPost, "/cost/shipments/shp-0011/charges", map[string]any{"type": "delivery", "amount": "48.00", "currency": "CAD", "invoiceRef": "NPC-INV-1"})
	var charged oapi.Shipment
	decode(raw, &charged)
	if code != http.StatusCreated || charged.LandedCost.Value[0].Total != "600.00" {
		t.Fatalf("charge on new shipment: %d %+v", code, charged.LandedCost)
	}
	code, raw = c.do(http.MethodGet, "/cost/shipments?purchaseOrderId="+po.Id, nil)
	var list []oapi.Shipment
	decode(raw, &list)
	if code != http.StatusOK || len(list) != 2 {
		t.Fatalf("shipments for the order: %d, %d listed", code, len(list))
	}
}
