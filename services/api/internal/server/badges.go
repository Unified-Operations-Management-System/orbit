package server

import (
	"context"
	"errors"
	"net/http"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// Badge and kiosk operations. Each handler takes the caller from the context,
// delegates to app.AuthService and maps domain errors to problem responses; no
// business rules live here.

func (s *Server) IssueBadge(ctx context.Context, req oapi.IssueBadgeRequestObject) (oapi.IssueBadgeResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.IssueBadge401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	issue, err := s.auth.IssueBadge(ctx, p, domain.MemberID(req.MemberId), req.Body.Pin)
	var ve domain.ValidationError
	switch {
	case err == nil:
		return oapi.IssueBadge201JSONResponse{
			BadgeCode: issue.Code,
			QrPayload: "orbit-badge:" + issue.Code,
		}, nil
	case errors.Is(err, domain.ErrForbidden):
		return oapi.IssueBadge403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(problem(http.StatusForbidden, err))}, nil
	case errors.Is(err, domain.ErrNotFound):
		return oapi.IssueBadge404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(problem(http.StatusNotFound, err))}, nil
	case errors.As(err, &ve):
		return oapi.IssueBadge422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: validation(ve)}, nil
	default:
		return nil, err
	}
}

func (s *Server) RevokeBadge(ctx context.Context, req oapi.RevokeBadgeRequestObject) (oapi.RevokeBadgeResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.RevokeBadge401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	_, err := s.auth.RevokeBadge(ctx, p, domain.MemberID(req.MemberId))
	switch {
	case err == nil:
		return oapi.RevokeBadge204Response{}, nil
	case errors.Is(err, domain.ErrForbidden):
		return oapi.RevokeBadge403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(problem(http.StatusForbidden, err))}, nil
	case errors.Is(err, domain.ErrNotFound):
		return oapi.RevokeBadge404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(problem(http.StatusNotFound, err))}, nil
	default:
		return nil, err
	}
}

func (s *Server) SetBadgeNFC(ctx context.Context, req oapi.SetBadgeNFCRequestObject) (oapi.SetBadgeNFCResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.SetBadgeNFC401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	_, err := s.auth.SetBadgeNFC(ctx, p, domain.MemberID(req.MemberId), req.Body.Uid)
	var ve domain.ValidationError
	switch {
	case err == nil:
		return oapi.SetBadgeNFC204Response{}, nil
	case errors.Is(err, domain.ErrForbidden):
		return oapi.SetBadgeNFC403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(problem(http.StatusForbidden, err))}, nil
	case errors.Is(err, domain.ErrNotFound):
		return oapi.SetBadgeNFC404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(problem(http.StatusNotFound, err))}, nil
	case errors.As(err, &ve):
		return oapi.SetBadgeNFC422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: validation(ve)}, nil
	default:
		return nil, err
	}
}

// GetKioskDevice lets a tablet check the token it is about to store. No caller
// session is involved: the token itself is the only credential.
func (s *Server) GetKioskDevice(ctx context.Context, req oapi.GetKioskDeviceRequestObject) (oapi.GetKioskDeviceResponseObject, error) {
	token := ""
	if req.Params.XOrbitKiosk != nil {
		token = *req.Params.XOrbitKiosk
	}
	device, err := s.auth.KioskDeviceByToken(ctx, token)
	switch {
	case err == nil:
		return oapi.GetKioskDevice200JSONResponse{Id: string(device.ID), Name: device.Name, CreatedAt: device.CreatedAt}, nil
	case errors.Is(err, domain.ErrNotFound):
		return oapi.GetKioskDevice401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	default:
		return nil, err
	}
}

func (s *Server) ListKioskDevices(ctx context.Context, _ oapi.ListKioskDevicesRequestObject) (oapi.ListKioskDevicesResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.ListKioskDevices401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	devices, err := s.auth.ListKioskDevices(ctx, p)
	if errors.Is(err, domain.ErrForbidden) {
		return oapi.ListKioskDevices403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(problem(http.StatusForbidden, err))}, nil
	}
	if err != nil {
		return nil, err
	}
	out := make(oapi.ListKioskDevices200JSONResponse, len(devices))
	for i, d := range devices {
		out[i] = oapi.KioskDevice{Id: string(d.ID), Name: d.Name, CreatedAt: d.CreatedAt}
	}
	return out, nil
}

func (s *Server) RegisterKioskDevice(ctx context.Context, req oapi.RegisterKioskDeviceRequestObject) (oapi.RegisterKioskDeviceResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.RegisterKioskDevice401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	issue, err := s.auth.RegisterKioskDevice(ctx, p, req.Body.Name)
	var ve domain.ValidationError
	switch {
	case err == nil:
		return oapi.RegisterKioskDevice201JSONResponse{
			Id: string(issue.Device.ID), Name: issue.Device.Name, DeviceToken: issue.Token,
		}, nil
	case errors.Is(err, domain.ErrForbidden):
		return oapi.RegisterKioskDevice403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(problem(http.StatusForbidden, err))}, nil
	case errors.As(err, &ve):
		return oapi.RegisterKioskDevice422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: validation(ve)}, nil
	default:
		return nil, err
	}
}

func (s *Server) RevokeKioskDevice(ctx context.Context, req oapi.RevokeKioskDeviceRequestObject) (oapi.RevokeKioskDeviceResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.RevokeKioskDevice401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	_, err := s.auth.RevokeKioskDevice(ctx, p, domain.KioskDeviceID(req.Id))
	switch {
	case err == nil:
		return oapi.RevokeKioskDevice204Response{}, nil
	case errors.Is(err, domain.ErrForbidden):
		return oapi.RevokeKioskDevice403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(problem(http.StatusForbidden, err))}, nil
	case errors.Is(err, domain.ErrNotFound):
		return oapi.RevokeKioskDevice404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(problem(http.StatusNotFound, err))}, nil
	default:
		return nil, err
	}
}
