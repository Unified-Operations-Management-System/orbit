package server

import (
	"context"
	"errors"
	"net/http"

	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// Public invitation-link operations (UC-OAM-10): an anonymous caller holding the
// one-time token looks an invitation up or accepts it. Each handler delegates to
// app.MemberService and maps domain errors to problem responses; no business
// rules live here.

// GetInvite answers what an invited person sees before accepting.
func (s *Server) GetInvite(ctx context.Context, req oapi.GetInviteRequestObject) (oapi.GetInviteResponseObject, error) {
	info, err := s.members.GetInvite(ctx, req.Token)
	if errors.Is(err, domain.ErrNotFound) {
		// Unknown, used and revoked tokens all answer 404.
		return oapi.GetInvite404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(problem(http.StatusNotFound, err))}, nil
	}
	if err != nil {
		return nil, err
	}
	return oapi.GetInvite200JSONResponse(oapi.InviteInfo{
		Organization: info.Organization,
		Email:        openapi_types.Email(info.Email),
		Role:         oapi.MemberRole(info.Role),
		Expired:      info.Expired,
	}), nil
}

// AcceptInvite marks a one-time token used and names the new member.
func (s *Server) AcceptInvite(ctx context.Context, req oapi.AcceptInviteRequestObject) (oapi.AcceptInviteResponseObject, error) {
	m, err := s.members.AcceptInvite(ctx, req.Token, app.AcceptInput{Name: req.Body.Name, Password: req.Body.Password})
	var ve domain.ValidationError
	switch {
	case err == nil:
		return oapi.AcceptInvite200JSONResponse(toMember(m)), nil
	case errors.Is(err, domain.ErrNotFound), errors.Is(err, domain.ErrInviteUsed):
		// Unknown, used and revoked tokens all answer 404, including the
		// losing side of a concurrent acceptance.
		return oapi.AcceptInvite404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: oapi.NotFoundApplicationProblemPlusJSONResponse(problem(http.StatusNotFound, err))}, nil
	case errors.Is(err, domain.ErrInviteExpired), errors.Is(err, domain.ErrInvalidTransition):
		return oapi.AcceptInvite409ApplicationProblemPlusJSONResponse{ConflictApplicationProblemPlusJSONResponse: oapi.ConflictApplicationProblemPlusJSONResponse(problem(http.StatusConflict, err))}, nil
	case errors.As(err, &ve):
		return oapi.AcceptInvite422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: validation(ve)}, nil
	default:
		return nil, err
	}
}
