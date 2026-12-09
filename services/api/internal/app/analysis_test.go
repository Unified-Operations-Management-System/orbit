package app

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// TestCostAnalysisFollowsContract drives UC-CA-61 Analyze Landed Cost through the real HTTP
// stack against the dev seed (SHP-0007 final, SHP-0009 and SHP-0010 provisional). The
// figures are the hand calculations in internal/cost/domain/analysis_test.go.
func TestCostAnalysisFollowsContract(t *testing.T) {
	c := newContractClient(t)
	get := func(path string) (int, oapi.CostAnalysis) {
		t.Helper()
		code, body := c.do(http.MethodGet, path, nil)
		var a oapi.CostAnalysis
		if code == http.StatusOK {
			if err := json.Unmarshal(body, &a); err != nil {
				t.Fatalf("decode: %v\n%s", err, body)
			}
		}
		return code, a
	}

	// TC-CA-61-08: costs.view is Owner-only in the default matrix.
	if code, _ := get("/cost/analysis"); code != http.StatusUnauthorized {
		t.Fatalf("no token: want 401, got %d", code)
	}
	for _, role := range []string{"employee", "supervisor"} {
		c.token = "dev:" + role
		if code, _ := get("/cost/analysis"); code != http.StatusForbidden {
			t.Fatalf("%s: want 403, got %d", role, code)
		}
	}
	c.token = "dev:owner"

	code, a := get("/cost/analysis")
	if code != http.StatusOK || a.FinalOnly || a.Shipments != 3 || a.ProvisionalIncluded != 2 {
		t.Fatalf("all: %d finalOnly %v, %d shipments (%d provisional)", code, a.FinalOnly, a.Shipments, a.ProvisionalIncluded)
	}
	if a.PurchaseValueCad != "44345.25" || a.LandedCostCad != "55537.30" || len(a.Charges) != 7 || a.Charges[0].Type != oapi.Freight || a.Charges[0].Amount != "7948.50" {
		t.Fatalf("totals: purchase %s landed %s charges %+v", a.PurchaseValueCad, a.LandedCostCad, a.Charges)
	}
	if len(a.Items) != 5 || a.Items[0].ItemName != "Red palm oil" {
		t.Fatalf("rows: want 5 with palm oil first, got %+v", a.Items)
	}
	yam := a.Items[1]
	if yam.ItemName != "Yam flour" || yam.SupplierName != "Lagos Agro Exports Ltd" || yam.Unit != "25 kg bag" ||
		yam.LandedPerUnit == nil || *yam.LandedPerUnit != "32.1833" || yam.UpliftPercent == nil || *yam.UpliftPercent != "26.2" ||
		!yam.AwaitingReceipt || !yam.Provisional || len(yam.History) != 2 || yam.History[0].Reference != "MSKU 482913-7" {
		t.Fatalf("yam: %+v", yam)
	}

	// TC-CA-61-06: final only.
	code, a = get("/cost/analysis?finalOnly=true")
	if code != http.StatusOK || !a.FinalOnly || a.Shipments != 1 || a.LandedCostCad != "31958.36" || len(a.Items) != 3 {
		t.Fatalf("final: %d %+v", code, a)
	}

}
