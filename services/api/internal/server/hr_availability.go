package server

import (
	"context"
	"fmt"
	"net/http"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// Handlers for weekly availability (SCRUM-12). The rules live in hr/app and hr/domain.

func clock(min int) string { return fmt.Sprintf("%02d:%02d", min/60, min%60) }

func minutes(s string) (int, bool) {
	var h, m int
	if _, err := fmt.Sscanf(s, "%d:%d", &h, &m); err != nil {
		return 0, false
	}
	return h*60 + m, true
}

func toAvailability(a domain.Availability) oapi.Availability {
	out := oapi.Availability{MemberId: string(a.MemberID), MemberName: a.MemberName, Days: make([]oapi.DayAvailability, 7), UpdatedAt: a.UpdatedAt}
	for i, d := range a.Days {
		from, to := d.From, d.To
		if !d.Available {
			from, to = 0, domain.EndOfDay
		}
		out.Days[i] = oapi.DayAvailability{Weekday: domain.IsoDay(d.Weekday), Available: d.Available, From: clock(from), To: clock(to)}
	}
	return out
}

func (s *Server) GetAvailability(ctx context.Context, req oapi.GetAvailabilityRequestObject) (oapi.GetAvailabilityResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.GetAvailability401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	a, err := s.hr.Availability(ctx, p, oam.MemberID(deref(req.Params.MemberId)))
	if err == nil {
		return oapi.GetAvailability200JSONResponse(toAvailability(a)), nil
	}
	if status, pr := classify(err); status == http.StatusNotFound {
		return oapi.GetAvailability404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}

func (s *Server) SetAvailability(ctx context.Context, req oapi.SetAvailabilityRequestObject) (oapi.SetAvailabilityResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.SetAvailability401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	days := make([]domain.DayAvailability, len(req.Body.Days))
	for i, d := range req.Body.Days {
		from, okFrom := minutes(d.From)
		to, okTo := minutes(d.To)
		if !okFrom || !okTo || d.Weekday < 1 || d.Weekday > 7 {
			err := domain.ValidationError{Field: "days", Message: "each day needs a weekday from 1 to 7 and times like 08:00"}
			_, pr := classify(err)
			return oapi.SetAvailability422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
		}
		days[i] = domain.DayAvailability{Weekday: domain.Weekdays[d.Weekday-1], Available: d.Available, From: from, To: to}
	}
	a, err := s.hr.SetAvailability(ctx, p, days)
	if err == nil {
		return oapi.SetAvailability200JSONResponse(toAvailability(a)), nil
	}
	if status, pr := classify(err); status == http.StatusUnprocessableEntity {
		return oapi.SetAvailability422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(pr)}, nil
	}
	return nil, err
}
