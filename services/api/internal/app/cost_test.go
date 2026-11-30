package app

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// TestCostFollowsContract drives the Cost Analytics endpoints through the real HTTP stack
// (contract validation, dev auth, roles matrix, handlers, use cases, SQLite with the dev
// seed). Every response is checked against packages/api-spec by contractClient. This is the
// architecturally significant path for UC-CA-15 Calculate Landed Cost: UI request → API →
// application service → domain calculator → SQLite and back.
func TestCostFollowsContract(t *testing.T) {
	c := newContractClient(t)
	decode := func(body []byte, v any) {
		t.Helper()
		if err := json.Unmarshal(body, v); err != nil {
			t.Fatalf("decode: %v\n%s", err, body)
		}
	}

	if code, _ := c.do(http.MethodGet, "/cost/shipments", nil); code != http.StatusUnauthorized {
		t.Fatalf("no token: want 401, got %d", code)
	}
	// costs.view is Owner-only in the default matrix.
	c.token = "dev:employee"
	if code, _ := c.do(http.MethodGet, "/cost/shipments/shp-0007", nil); code != http.StatusForbidden {
		t.Fatalf("employee: want 403, got %d", code)
	}

	c.token = "dev:owner"

	// UC-CA-14/15: the worked example, calculated by the API from stored facts.
	code, body := c.do(http.MethodGet, "/cost/shipments/shp-0007", nil)
	var shp oapi.Shipment
	decode(body, &shp)
	if code != http.StatusOK || shp.CostingStatus != oapi.Final || len(shp.MissingForFinal) != 0 {
		t.Fatalf("shp-0007: %d %s %v", code, shp.CostingStatus, shp.MissingForFinal)
	}
	l1 := shp.LandedCost.Value[0]
	if l1.Total != "12628.66" || l1.PerOrderedUnit != "31.5717" || l1.PerUsableUnit == nil || *l1.PerUsableUnit != "32.0524" || l1.Charges["C1"] != "1804.94" {
		t.Fatalf("shp-0007 L1 by value: %+v", l1)
	}
	if w3 := shp.LandedCost.Weight[2]; w3.Total != "11067.18" {
		t.Fatalf("shp-0007 L3 by weight: %+v", w3)
	}
	if code, _ := c.do(http.MethodGet, "/cost/shipments/shp-nope", nil); code != http.StatusNotFound {
		t.Fatalf("unknown shipment: want 404, got %d", code)
	}

	// A final cost can't change (RULE-CA-12, RULE-CA-13).
	if code, _ := c.do(http.MethodPut, "/cost/shipments/shp-0007/allocation-method", map[string]any{"method": "weight"}); code != http.StatusConflict {
		t.Fatalf("method on final: want 409, got %d", code)
	}

	// UC-CA-12 on a provisional shipment: duty needs a line, then a valid charge recalculates.
	if code, _ := c.do(http.MethodPost, "/cost/shipments/shp-0009/charges", map[string]any{"type": "duty", "amount": "410.00", "currency": "CAD"}); code != http.StatusUnprocessableEntity {
		t.Fatalf("duty without line: want 422, got %d", code)
	}
	code, body = c.do(http.MethodPost, "/cost/shipments/shp-0009/charges", map[string]any{"type": "drayage", "amount": "450.00", "currency": "CAD", "invoiceRef": "DRY-0502"})
	decode(body, &shp)
	if code != http.StatusCreated || len(shp.Charges) != 3 || shp.Charges[2].Id != "C3" {
		t.Fatalf("add charge: %d %+v", code, shp.Charges)
	}
	var sum domain.Cents
	for _, l := range shp.LandedCost.Value {
		c, err := domain.ParseMoney(l.Charges["C3"])
		if err != nil {
			t.Fatal(err)
		}
		sum += c
	}
	if sum != 45000 {
		t.Fatalf("C3 shares add to %d cents, want 45000", sum)
	}

	code, body = c.do(http.MethodPut, "/cost/shipments/shp-0009/allocation-method", map[string]any{"method": "weight"})
	decode(body, &shp)
	if code != http.StatusOK || shp.AllocationMethod != oapi.Weight {
		t.Fatalf("set method: %d %s", code, shp.AllocationMethod)
	}

	// RULE-CA-11: a USD order needs the settlement to become final.
	if code, _ := c.do(http.MethodPost, "/cost/shipments/shp-0009/complete", map[string]any{}); code != http.StatusUnprocessableEntity {
		t.Fatalf("complete without settlement: want 422, got %d", code)
	}
	code, body = c.do(http.MethodPost, "/cost/shipments/shp-0009/complete", map[string]any{"settlement": map[string]any{"date": "2026-11-02", "rate": "1.3710"}})
	decode(body, &shp)
	if code != http.StatusOK || shp.CostingStatus != oapi.Final || shp.Settlement == nil || shp.LandedCost.Value[0].PurchaseValueCad != "7711.88" {
		t.Fatalf("complete: %d %s %+v", code, shp.CostingStatus, shp.LandedCost.Value[0])
	}

	// UC-CA-11: record a purchase order; the API numbers it and stamps the rate.
	if code, _ := c.do(http.MethodPost, "/cost/purchase-orders", map[string]any{
		"supplierId": "SUP-01", "currency": "USD", "status": "open", "expectedDelivery": "2099-01-15",
		"lines": []map[string]any{{"itemId": "ITM-YAM", "quantity": 0, "unitPrice": "18.50"}},
	}); code != http.StatusUnprocessableEntity {
		t.Fatalf("zero quantity: want 422, got %d", code)
	}
	code, body = c.do(http.MethodPost, "/cost/purchase-orders", map[string]any{
		"supplierId": "SUP-01", "currency": "USD", "status": "open", "expectedDelivery": "2099-01-15",
		"lines": []map[string]any{{"itemId": "ITM-YAM", "quantity": 250, "unitPrice": "18.90"}},
	})
	var po oapi.PurchaseOrder
	decode(body, &po)
	if code != http.StatusCreated || po.Number != "PO-1048" || po.ProvisionalRate == nil || *po.ProvisionalRate != "1.3702" || po.Lines[0].Id != "POL-1" {
		t.Fatalf("create PO: %d %+v", code, po)
	}
	code, body = c.do(http.MethodGet, "/cost/purchase-orders", nil)
	var orders []oapi.PurchaseOrder
	decode(body, &orders)
	if code != http.StatusOK || len(orders) != 5 || orders[0].Id != po.Id {
		t.Fatalf("list POs: %d %d", code, len(orders))
	}

	// Extension 3a: a new supplier, then the lists the form needs.
	code, body = c.do(http.MethodPost, "/cost/suppliers", map[string]any{"name": "Kumasi Cocoa Co.", "currency": "USD", "paymentTerms": "Net 30"})
	var sup oapi.Supplier
	decode(body, &sup)
	if code != http.StatusCreated || sup.Country != "—" {
		t.Fatalf("add supplier: %d %+v", code, sup)
	}
	for _, path := range []string{"/cost/suppliers", "/cost/items", "/cost/exchange-rates", "/cost/shipments?purchaseOrderId=po-1042"} {
		if code, _ := c.do(http.MethodGet, path, nil); code != http.StatusOK {
			t.Fatalf("%s: %d", path, code)
		}
	}
}
