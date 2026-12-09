package server

import (
	"context"
	"net/http"
	"time"

	openapi_types "github.com/oapi-codegen/runtime/types"

	hrapp "github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// Handlers for simulated payroll (SCRUM-21), pay statements (SCRUM-18) and the yearly tax
// summary (SCRUM-19). The rules live in hr/app and hr/domain.

func dateOf(s string) openapi_types.Date {
	d, _ := time.Parse("2006-01-02", s)
	return openapi_types.Date{Time: d}
}

func toPayStatement(s domain.PayStatement) oapi.PayStatement {
	return oapi.PayStatement{
		Id: string(s.ID), RunId: string(s.RunID), PeriodId: string(s.Period.ID),
		PeriodStartsAt: s.Period.StartsAt, PeriodEndsAt: s.Period.EndsAt, PayDate: dateOf(s.Period.PayDate),
		MemberId: string(s.MemberID), MemberName: s.MemberName,
		RegularHours: float32(s.RegularHours), OvertimeHours: float32(s.OvertimeHours), HourlyRateCents: int(s.Hourly),
		GrossCents: int(s.Gross), CppCents: int(s.Deductions.CPP), EiCents: int(s.Deductions.EI),
		IncomeTaxCents: int(s.Deductions.IncomeTax), DeductionsCents: int(s.Deductions.Total()), NetCents: int(s.Net),
	}
}

func toPayrollRun(r domain.PayrollRun) oapi.PayrollRun {
	gross, deductions, net := r.Totals()
	out := oapi.PayrollRun{
		Id: string(r.ID), PeriodId: string(r.Period.ID), PeriodStartsAt: r.Period.StartsAt, PeriodEndsAt: r.Period.EndsAt,
		PayDate: dateOf(r.Period.PayDate), RunById: string(r.RunByID), RunByName: r.RunByName, RunAt: r.RunAt,
		Statements: make([]oapi.PayStatement, len(r.Statements)),
		GrossCents: int(gross), DeductionsCents: int(deductions), NetCents: int(net),
	}
	for i, s := range r.Statements {
		out.Statements[i] = toPayStatement(s)
	}
	return out
}

func toPayRate(r domain.PayRate) oapi.PayRate {
	return oapi.PayRate{MemberId: string(r.MemberID), MemberName: r.MemberName, HourlyRateCents: int(r.Hourly), UpdatedAt: r.UpdatedAt}
}

func (s *Server) ListPayRates(ctx context.Context, _ oapi.ListPayRatesRequestObject) (oapi.ListPayRatesResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListPayRates401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	rates, err := s.hr.PayRates(ctx, p)
	if err != nil {
		if status, pr := classify(err); status == http.StatusForbidden {
			return oapi.ListPayRates403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	out := make(oapi.ListPayRates200JSONResponse, len(rates))
	for i, r := range rates {
		out[i] = toPayRate(r)
	}
	return out, nil
}

func (s *Server) SetPayRate(ctx context.Context, req oapi.SetPayRateRequestObject) (oapi.SetPayRateResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.SetPayRate401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	r, err := s.hr.SetPayRate(ctx, p, oam.MemberID(req.MemberId), domain.Cents(req.Body.HourlyRateCents))
	if err == nil {
		return oapi.SetPayRate200JSONResponse(toPayRate(r)), nil
	}
	switch status, pr := classify(err); status {
	case http.StatusForbidden:
		return oapi.SetPayRate403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.SetPayRate404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusUnprocessableEntity:
		return oapi.SetPayRate422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) ListPayrollRuns(ctx context.Context, _ oapi.ListPayrollRunsRequestObject) (oapi.ListPayrollRunsResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListPayrollRuns401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	runs, err := s.hr.PayrollRuns(ctx, p)
	if err != nil {
		if status, pr := classify(err); status == http.StatusForbidden {
			return oapi.ListPayrollRuns403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	out := make(oapi.ListPayrollRuns200JSONResponse, len(runs))
	for i, r := range runs {
		out[i] = toPayrollRun(r)
	}
	return out, nil
}

func (s *Server) RunPayroll(ctx context.Context, req oapi.RunPayrollRequestObject) (oapi.RunPayrollResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.RunPayroll401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	run, err := s.hr.RunPayroll(ctx, p, domain.PeriodID(req.Body.PeriodId))
	if err == nil {
		return oapi.RunPayroll201JSONResponse(toPayrollRun(run)), nil
	}
	switch status, pr := classify(err); status {
	case http.StatusForbidden:
		return oapi.RunPayroll403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.RunPayroll404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusConflict:
		return oapi.RunPayroll409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusUnprocessableEntity:
		return oapi.RunPayroll422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) ListPayStatements(ctx context.Context, req oapi.ListPayStatementsRequestObject) (oapi.ListPayStatementsResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListPayStatements401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	list, err := s.hr.PayStatements(ctx, p, hrapp.PayStatementQuery{
		PeriodID: domain.PeriodID(deref(req.Params.PeriodId)), MemberID: oam.MemberID(deref(req.Params.MemberId)),
	})
	if err != nil {
		if status, pr := classify(err); status == http.StatusNotFound {
			return oapi.ListPayStatements404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	out := make(oapi.ListPayStatements200JSONResponse, len(list))
	for i, st := range list {
		out[i] = toPayStatement(st)
	}
	return out, nil
}

func (s *Server) GetPayStatement(ctx context.Context, req oapi.GetPayStatementRequestObject) (oapi.GetPayStatementResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.GetPayStatement401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	st, err := s.hr.PayStatement(ctx, p, domain.StatementID(req.StatementId))
	if err != nil {
		if status, pr := classify(err); status == http.StatusNotFound {
			return oapi.GetPayStatement404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	return oapi.GetPayStatement200JSONResponse(toPayStatement(st)), nil
}

func (s *Server) GetTaxSummary(ctx context.Context, req oapi.GetTaxSummaryRequestObject) (oapi.GetTaxSummaryResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.GetTaxSummary401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	year := 0
	if req.Params.Year != nil {
		year = *req.Params.Year
	}
	t, err := s.hr.TaxSummary(ctx, p, oam.MemberID(deref(req.Params.MemberId)), year)
	if err != nil {
		if status, pr := classify(err); status == http.StatusNotFound {
			return oapi.GetTaxSummary404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	return oapi.GetTaxSummary200JSONResponse(oapi.TaxSummary{
		MemberId: string(t.MemberID), MemberName: t.MemberName, Year: t.Year, Statements: t.Statements,
		EmploymentIncomeCents: int(t.Box14), CppCents: int(t.Box16), EiCents: int(t.Box18),
		IncomeTaxCents: int(t.Box22), EiInsurableCents: int(t.Box24), CppPensionableCents: int(t.Box26),
	}), nil
}
