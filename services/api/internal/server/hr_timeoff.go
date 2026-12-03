package server

import (
	"context"
	"net/http"

	hrapp "github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// Handlers for time-off requests (SCRUM-16). The rules live in hr/app and hr/domain.

func toTimeOff(t domain.TimeOff) oapi.TimeOff {
	out := oapi.TimeOff{
		Id: string(t.ID), MemberId: string(t.MemberID), MemberName: t.MemberName, StartsAt: t.StartsAt, EndsAt: t.EndsAt,
		Kind: oapi.TimeOffKind(t.Kind), Status: oapi.TimeOffStatus(t.Status), Note: t.Note, SubmittedAt: t.SubmittedAt,
		ReviewerId: optional(string(t.ReviewerID)), ReviewedAt: t.ReviewedAt,
	}
	if t.ShiftsAffected > 0 {
		out.ShiftsAffected = &t.ShiftsAffected
	}
	return out
}

func (s *Server) ListTimeOff(ctx context.Context, req oapi.ListTimeOffRequestObject) (oapi.ListTimeOffResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListTimeOff401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	q := hrapp.TimeOffQuery{}
	if req.Params.Status != nil {
		q.Statuses = []domain.TimeOffStatus{domain.TimeOffStatus(*req.Params.Status)}
	}
	if req.Params.From != nil {
		q.From = *req.Params.From
	}
	if req.Params.To != nil {
		q.To = *req.Params.To
	}
	list, err := s.hr.ListTimeOff(ctx, p, q)
	if err != nil {
		if status, pr := classify(err); status == http.StatusUnprocessableEntity {
			return oapi.ListTimeOff422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	out := make(oapi.ListTimeOff200JSONResponse, len(list))
	for i, t := range list {
		out[i] = toTimeOff(t)
	}
	return out, nil
}

func (s *Server) RequestTimeOff(ctx context.Context, req oapi.RequestTimeOffRequestObject) (oapi.RequestTimeOffResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.RequestTimeOff401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	t, err := s.hr.RequestTimeOff(ctx, p, hrapp.TimeOffInput{
		StartsAt: req.Body.StartsAt, EndsAt: req.Body.EndsAt, Kind: domain.TimeOffKind(req.Body.Kind), Note: deref(req.Body.Note),
	})
	if err == nil {
		return oapi.RequestTimeOff201JSONResponse(toTimeOff(t)), nil
	}
	if status, pr := classify(err); status == http.StatusUnprocessableEntity {
		return oapi.RequestTimeOff422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) WithdrawTimeOff(ctx context.Context, req oapi.WithdrawTimeOffRequestObject) (oapi.WithdrawTimeOffResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.WithdrawTimeOff401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	t, err := s.hr.WithdrawTimeOff(ctx, p, domain.TimeOffID(req.TimeOffId))
	if err == nil {
		return oapi.WithdrawTimeOff200JSONResponse(toTimeOff(t)), nil
	}
	switch status, pr := classify(err); status {
	case http.StatusForbidden:
		return oapi.WithdrawTimeOff403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.WithdrawTimeOff404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusConflict:
		return oapi.WithdrawTimeOff409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) ApproveTimeOff(ctx context.Context, req oapi.ApproveTimeOffRequestObject) (oapi.ApproveTimeOffResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ApproveTimeOff401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	t, err := s.hr.ReviewTimeOff(ctx, p, domain.TimeOffID(req.TimeOffId), true)
	if err == nil {
		return oapi.ApproveTimeOff200JSONResponse(toTimeOff(t)), nil
	}
	switch status, pr := classify(err); status {
	case http.StatusForbidden:
		return oapi.ApproveTimeOff403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.ApproveTimeOff404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusConflict:
		return oapi.ApproveTimeOff409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) RejectTimeOff(ctx context.Context, req oapi.RejectTimeOffRequestObject) (oapi.RejectTimeOffResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.RejectTimeOff401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	t, err := s.hr.ReviewTimeOff(ctx, p, domain.TimeOffID(req.TimeOffId), false)
	if err == nil {
		return oapi.RejectTimeOff200JSONResponse(toTimeOff(t)), nil
	}
	switch status, pr := classify(err); status {
	case http.StatusForbidden:
		return oapi.RejectTimeOff403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.RejectTimeOff404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusConflict:
		return oapi.RejectTimeOff409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

// GetLeaveBalance returns days allowed, used, pending and left by kind (SCRUM-20).
func (s *Server) GetLeaveBalance(ctx context.Context, req oapi.GetLeaveBalanceRequestObject) (oapi.GetLeaveBalanceResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.GetLeaveBalance401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	year := 0
	if req.Params.Year != nil {
		year = *req.Params.Year
	}
	b, err := s.hr.LeaveBalance(ctx, p, oam.MemberID(deref(req.Params.MemberId)), year)
	if err != nil {
		if status, pr := classify(err); status == http.StatusNotFound {
			return oapi.GetLeaveBalance404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	out := oapi.LeaveBalances{MemberId: string(b.MemberID), Year: b.Year, Balances: make([]oapi.LeaveBalance, len(b.Balances))}
	for i, x := range b.Balances {
		out.Balances[i] = oapi.LeaveBalance{Kind: oapi.LeaveBalanceKind(x.Kind), Allowed: x.Allowed, Used: x.Used, Pending: x.Pending, Remaining: x.Remaining}
	}
	return oapi.GetLeaveBalance200JSONResponse(out), nil
}
