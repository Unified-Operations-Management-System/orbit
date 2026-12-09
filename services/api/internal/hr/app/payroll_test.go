package app_test

import (
	"context"
	"errors"
	"strconv"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
)

// SCRUM-21, 18, 19: HR runs payroll for the closed pay period; employees see their own pay.
//
// The seed's closed period (pp-prev) has Sam on 40 + 4 hours in week one (a Saturday) and
// 40 hours in week two at $19/h, and Jordan on 40 + 40 hours at $26/h.

func TestRunPayroll(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	f.at(1, 15, 0)

	if _, err := f.svc.RunPayroll(ctx, f.who["supervisor"], "pp-prev"); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("supervisor: want ErrForbidden, got %v", err)
	}
	if _, err := f.svc.RunPayroll(ctx, f.who["hr-admin"], "pp-now"); !errors.Is(err, domain.ErrPeriodNotClosed) {
		t.Fatalf("open period: want ErrPeriodNotClosed, got %v", err)
	}

	// Jordan has hours but no rate: the run names him and saves nothing.
	if _, err := f.conn.ExecContext(ctx, `DELETE FROM hr_pay_rates WHERE member_id = 'm-2'`); err != nil {
		t.Fatal(err)
	}
	var missing domain.MissingRateError
	if _, err := f.svc.RunPayroll(ctx, f.who["hr-admin"], "pp-prev"); !errors.As(err, &missing) || missing.Error() != "set a pay rate first for: Jordan Lee" {
		t.Fatalf("missing rate: got %v", err)
	}
	if _, err := f.svc.SetPayRate(ctx, f.who["hr-admin"], "m-2", 0); !isField(err, "hourlyRate") {
		t.Fatalf("zero rate: want hourlyRate error, got %v", err)
	}
	if _, err := f.svc.SetPayRate(ctx, f.who["hr-admin"], "m-2", 26_00); err != nil {
		t.Fatal(err)
	}

	run, err := f.svc.RunPayroll(ctx, f.who["hr-admin"], "pp-prev")
	if err != nil {
		t.Fatal(err)
	}
	if len(run.Statements) != 2 || run.RunByName != "Riley Chen" {
		t.Fatalf("run: %+v", run)
	}
	jordan, sam := run.Statements[0], run.Statements[1]
	if sam.MemberName != "Sam Patel" || sam.RegularHours != 80 || sam.OvertimeHours != 4 || sam.Gross != 1634_00 {
		t.Fatalf("Sam: %+v", sam)
	}
	if jordan.Gross != 2080_00 || jordan.OvertimeHours != 0 || jordan.Net != jordan.Gross-jordan.Deductions.Total() {
		t.Fatalf("Jordan: %+v", jordan)
	}
	if gross, _, _ := run.Totals(); gross != 3714_00 {
		t.Fatalf("total gross: %v", gross.Dollars())
	}
	if _, err := f.svc.RunPayroll(ctx, f.who["owner"], "pp-prev"); !errors.Is(err, domain.ErrAlreadyRun) {
		t.Fatalf("second run: want ErrAlreadyRun, got %v", err)
	}
	runs, err := f.svc.PayrollRuns(ctx, f.who["owner"])
	if err != nil || len(runs) != 1 || len(runs[0].Statements) != 2 {
		t.Fatalf("runs: %+v %v", runs, err)
	}
}

func TestPayrollWaitsForCorrections(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	f.at(1, 15, 0)
	// Move the seeded pending correction into the closed period.
	if _, err := f.conn.ExecContext(ctx, `UPDATE hr_time_corrections SET clock_in = (SELECT starts_at FROM hr_pay_periods WHERE id = 'pp-prev') WHERE id = 'tc-sam-w-1-fri'`); err != nil {
		t.Fatal(err)
	}
	var pending domain.PendingCorrectionError
	if _, err := f.svc.RunPayroll(ctx, f.who["owner"], "pp-prev"); !errors.As(err, &pending) || pending.Names[0] != "Sam Patel" {
		t.Fatalf("pending correction: got %v", err)
	}
}

func TestPayStatementsArePrivate(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	f.at(1, 15, 0)
	run, err := f.svc.RunPayroll(ctx, f.who["owner"], "pp-prev")
	if err != nil {
		t.Fatal(err)
	}

	mine, err := f.svc.PayStatements(ctx, f.who["employee"], app.PayStatementQuery{})
	if err != nil || len(mine) != 1 || mine[0].MemberName != "Sam Patel" || mine[0].Period.ID != "pp-prev" {
		t.Fatalf("Sam's stubs: %+v %v", mine, err)
	}
	if _, err := f.svc.PayStatements(ctx, f.who["employee"], app.PayStatementQuery{MemberID: "m-2"}); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("Sam asks for Jordan's: want ErrNotFound, got %v", err)
	}
	// Supervisors don't see their team's pay.
	if theirs, err := f.svc.PayStatements(ctx, f.who["supervisor"], app.PayStatementQuery{}); err != nil || len(theirs) != 1 || theirs[0].MemberName != "Jordan Lee" {
		t.Fatalf("Jordan's stubs: %+v %v", theirs, err)
	}
	if all, err := f.svc.PayStatements(ctx, f.who["hr-admin"], app.PayStatementQuery{PeriodID: "pp-prev"}); err != nil || len(all) != 2 {
		t.Fatalf("HR sees all: %d %v", len(all), err)
	}
	if _, err := f.svc.PayStatement(ctx, f.who["employee"], run.Statements[0].ID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("Sam opens Jordan's stub: want ErrNotFound, got %v", err)
	}
	if st, err := f.svc.PayStatement(ctx, f.who["employee"], mine[0].ID); err != nil || st.Gross != 1634_00 {
		t.Fatalf("Sam opens his stub: %+v %v", st, err)
	}

	// Tax summary: the year the stub is paid in.
	year, _ := strconv.Atoi(mine[0].Period.PayDate[:4])
	sum, err := f.svc.TaxSummary(ctx, f.who["employee"], "", year)
	if err != nil || sum.Statements != 1 || sum.Box14 != 1634_00 || sum.Box22 != mine[0].Deductions.IncomeTax {
		t.Fatalf("tax summary: %+v %v", sum, err)
	}
	if _, err := f.svc.TaxSummary(ctx, f.who["employee"], "m-2", year); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("Sam asks for Jordan's summary: want ErrNotFound, got %v", err)
	}
	if _, err := f.svc.PayRates(ctx, f.who["employee"]); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("employee reads pay rates: want ErrForbidden, got %v", err)
	}
}
