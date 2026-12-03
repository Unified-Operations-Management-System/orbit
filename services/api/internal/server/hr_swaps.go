package server

import (
	"context"
	"net/http"

	hrapp "github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// Handlers for shift swaps (SCRUM-15). The rules live in hr/app and hr/domain.

func toSwap(w domain.Swap) oapi.ShiftSwap {
	return oapi.ShiftSwap{
		Id: string(w.ID), Shift: toShift(w.Shift), FromMemberId: string(w.FromID), FromName: w.FromName,
		ToMemberId: string(w.ToID), ToName: w.ToName, Status: oapi.SwapStatus(w.Status), Note: w.Note,
		SubmittedAt: w.SubmittedAt, ReviewerId: optional(string(w.ReviewerID)), ReviewedAt: w.ReviewedAt,
	}
}

func (s *Server) ListShiftSwaps(ctx context.Context, req oapi.ListShiftSwapsRequestObject) (oapi.ListShiftSwapsResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListShiftSwaps401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	var status domain.SwapStatus
	if req.Params.Status != nil {
		status = domain.SwapStatus(*req.Params.Status)
	}
	list, err := s.hr.ListSwaps(ctx, p, status)
	if err != nil {
		return nil, err
	}
	out := make(oapi.ListShiftSwaps200JSONResponse, len(list))
	for i, w := range list {
		out[i] = toSwap(w)
	}
	return out, nil
}

func (s *Server) ListSwapCandidates(ctx context.Context, req oapi.ListSwapCandidatesRequestObject) (oapi.ListSwapCandidatesResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListSwapCandidates401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	list, err := s.hr.SwapCandidates(ctx, p, domain.ShiftID(req.ShiftId))
	if err != nil {
		if status, pr := classify(err); status == http.StatusNotFound {
			return oapi.ListSwapCandidates404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
		}
		return nil, err
	}
	out := make(oapi.ListSwapCandidates200JSONResponse, len(list))
	for i, c := range list {
		out[i] = oapi.SwapCandidate{MemberId: string(c.MemberID), Name: c.Name, Free: c.Free, Reason: optional(c.Reason)}
	}
	return out, nil
}

func (s *Server) RequestShiftSwap(ctx context.Context, req oapi.RequestShiftSwapRequestObject) (oapi.RequestShiftSwapResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.RequestShiftSwap401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	w, err := s.hr.RequestSwap(ctx, p, hrapp.SwapInput{
		ShiftID: domain.ShiftID(req.Body.ShiftId), ToID: oam.MemberID(req.Body.ToMemberId), Note: deref(req.Body.Note),
	})
	if err == nil {
		return oapi.RequestShiftSwap201JSONResponse(toSwap(w)), nil
	}
	switch status, pr := classify(err); status {
	case http.StatusNotFound:
		return oapi.RequestShiftSwap404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusConflict:
		return oapi.RequestShiftSwap409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusUnprocessableEntity:
		return oapi.RequestShiftSwap422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) WithdrawShiftSwap(ctx context.Context, req oapi.WithdrawShiftSwapRequestObject) (oapi.WithdrawShiftSwapResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.WithdrawShiftSwap401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	w, err := s.hr.WithdrawSwap(ctx, p, domain.SwapID(req.SwapId))
	if err == nil {
		return oapi.WithdrawShiftSwap200JSONResponse(toSwap(w)), nil
	}
	switch status, pr := classify(err); status {
	case http.StatusNotFound:
		return oapi.WithdrawShiftSwap404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusConflict:
		return oapi.WithdrawShiftSwap409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) ApproveShiftSwap(ctx context.Context, req oapi.ApproveShiftSwapRequestObject) (oapi.ApproveShiftSwapResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ApproveShiftSwap401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	w, err := s.hr.ReviewSwap(ctx, p, domain.SwapID(req.SwapId), true)
	if err == nil {
		return oapi.ApproveShiftSwap200JSONResponse(toSwap(w)), nil
	}
	switch status, pr := classify(err); status {
	case http.StatusForbidden:
		return oapi.ApproveShiftSwap403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.ApproveShiftSwap404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusConflict:
		return oapi.ApproveShiftSwap409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusUnprocessableEntity:
		return oapi.ApproveShiftSwap422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) RejectShiftSwap(ctx context.Context, req oapi.RejectShiftSwapRequestObject) (oapi.RejectShiftSwapResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.RejectShiftSwap401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	w, err := s.hr.ReviewSwap(ctx, p, domain.SwapID(req.SwapId), false)
	if err == nil {
		return oapi.RejectShiftSwap200JSONResponse(toSwap(w)), nil
	}
	switch status, pr := classify(err); status {
	case http.StatusForbidden:
		return oapi.RejectShiftSwap403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusNotFound:
		return oapi.RejectShiftSwap404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	case http.StatusConflict:
		return oapi.RejectShiftSwap409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}
