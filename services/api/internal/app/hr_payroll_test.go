package app

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// TestHrPayrollFollowsContract drives simulated payroll (SCRUM-21), pay statements
// (SCRUM-18) and the yearly tax summary (SCRUM-19) through the real HTTP stack.
func TestHrPayrollFollowsContract(t *testing.T) {
	c := newContractClient(t)
	decode := func(body []byte, v any) {
		t.Helper()
		if err := json.Unmarshal(body, v); err != nil {
			t.Fatalf("decode: %v\n%s", err, body)
		}
	}

	c.token = "dev:employee"
	if code, _ := c.do(http.MethodGet, "/hr/pay-rates", nil); code != http.StatusForbidden {
		t.Fatalf("employee lists rates: want 403, got %d", code)
	}
	if code, _ := c.do(http.MethodPost, "/hr/payroll-runs", map[string]any{"periodId": "pp-prev"}); code != http.StatusForbidden {
		t.Fatalf("employee runs payroll: want 403, got %d", code)
	}

	c.token = "dev:hr-admin"
	code, raw := c.do(http.MethodGet, "/hr/pay-rates", nil)
	var rates []oapi.PayRate
	decode(raw, &rates)
	if code != http.StatusOK || len(rates) != 3 {
		t.Fatalf("rates: %d %s", code, raw)
	}
	if code, _ := c.do(http.MethodPut, "/hr/pay-rates/m-3", map[string]any{"hourlyRateCents": 0}); code != http.StatusUnprocessableEntity {
		t.Fatalf("zero rate: want 422, got %d", code)
	}
	code, raw = c.do(http.MethodPut, "/hr/pay-rates/m-3", map[string]any{"hourlyRateCents": 1900})
	if code != http.StatusOK {
		t.Fatalf("set rate: %d %s", code, raw)
	}
	if code, _ := c.do(http.MethodPost, "/hr/payroll-runs", map[string]any{"periodId": "pp-now"}); code != http.StatusUnprocessableEntity {
		t.Fatalf("open period: want 422, got %d", code)
	}

	code, raw = c.do(http.MethodPost, "/hr/payroll-runs", map[string]any{"periodId": "pp-prev"})
	var run oapi.PayrollRun
	decode(raw, &run)
	if code != http.StatusCreated || len(run.Statements) == 0 || run.GrossCents <= 0 {
		t.Fatalf("run payroll: %d %s", code, raw)
	}
	if run.NetCents != run.GrossCents-run.DeductionsCents {
		t.Fatalf("net does not add up: %+v", run)
	}
	if code, _ := c.do(http.MethodPost, "/hr/payroll-runs", map[string]any{"periodId": "pp-prev"}); code != http.StatusConflict {
		t.Fatalf("second run: want 409, got %d", code)
	}

	c.token = "dev:employee"
	code, raw = c.do(http.MethodGet, "/hr/pay-statements", nil)
	var mine []oapi.PayStatement
	decode(raw, &mine)
	if code != http.StatusOK || len(mine) != 1 || mine[0].MemberId != "m-3" || mine[0].OvertimeHours <= 0 {
		t.Fatalf("my pay stubs: %d %s", code, raw)
	}
	if code, _ := c.do(http.MethodGet, "/hr/pay-statements?memberId=m-2", nil); code != http.StatusNotFound {
		t.Fatalf("someone else's pay: want 404, got %d", code)
	}
	var other string
	for _, s := range run.Statements {
		if s.MemberId != "m-3" {
			other = s.Id
		}
	}
	if code, _ := c.do(http.MethodGet, "/hr/pay-statements/"+other, nil); code != http.StatusNotFound {
		t.Fatalf("open someone else's stub: want 404, got %d", code)
	}

	year := run.PayDate.Year()
	code, raw = c.do(http.MethodGet, "/hr/tax-summary?year="+itoa(int64(year)), nil)
	var tax oapi.TaxSummary
	decode(raw, &tax)
	if code != http.StatusOK || tax.EmploymentIncomeCents != mine[0].GrossCents || tax.IncomeTaxCents != mine[0].IncomeTaxCents {
		t.Fatalf("tax summary: %d %s", code, raw)
	}
}

