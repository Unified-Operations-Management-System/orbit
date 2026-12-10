package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// Sign-in operations. Each handler takes what the caller may see from the
// context, delegates to app.AuthService and maps domain errors to problem
// responses; no business rules live here.

func (s *Server) SignIn(ctx context.Context, req oapi.SignInRequestObject) (oapi.SignInResponseObject, error) {
	in := app.SignInInput{
		Method:   string(req.Body.Method),
		ClientIP: ClientIPFrom(ctx),
	}
	if req.Body.Email != nil {
		in.Email = string(*req.Body.Email)
	}
	if req.Body.Password != nil {
		in.Password = *req.Body.Password
	}
	if req.Body.BadgeCode != nil {
		in.BadgeCode = *req.Body.BadgeCode
	}
	if req.Body.NfcUid != nil {
		in.NFCUID = *req.Body.NfcUid
	}
	if req.Body.Pin != nil {
		in.PIN = *req.Body.Pin
	}
	if req.Params.XOrbitKiosk != nil {
		in.KioskDevice = *req.Params.XOrbitKiosk
	}
	if req.Body.Location != nil {
		in.Location = &domain.Location{Lat: float64(req.Body.Location.Lat), Lng: float64(req.Body.Location.Lng)}
	}

	token, session, member, err := s.auth.SignIn(ctx, in)
	var rl app.RateLimitedError
	if errors.As(err, &rl) {
		return signInRateLimited{retryAfter: rl.RetryAfter}, nil
	}
	if errors.Is(err, app.ErrSignInFailed) {
		return oapi.SignIn401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: signInFailed()}, nil
	}
	if err != nil {
		return nil, err
	}
	return oapi.SignIn200JSONResponse{Token: token, ExpiresAt: session.ExpiresAt, Member: toMember(member)}, nil
}

// signInRateLimited is the 429 answer to a sign-in that exceeds the attempt
// budget. Its Retry-After header tells the caller when the window opens.
type signInRateLimited struct {
	retryAfter time.Duration
}

func (r signInRateLimited) VisitSignInResponse(w http.ResponseWriter) error {
	seconds := int((r.retryAfter + time.Second - 1) / time.Second)
	if seconds < 1 {
		seconds = 1
	}
	w.Header().Set("Retry-After", strconv.Itoa(seconds))
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(http.StatusTooManyRequests)
	detail := "too many sign-in attempts"
	return json.NewEncoder(w).Encode(oapi.Problem{
		Title:  http.StatusText(http.StatusTooManyRequests),
		Status: http.StatusTooManyRequests,
		Detail: &detail,
	})
}

func (s *Server) SignOut(ctx context.Context, _ oapi.SignOutRequestObject) (oapi.SignOutResponseObject, error) {
	token, _ := TokenFrom(ctx)
	if err := s.auth.SignOut(ctx, token); err != nil {
		return nil, err
	}
	return oapi.SignOut204Response{}, nil
}

func (s *Server) GetAuthMethods(ctx context.Context, req oapi.GetAuthMethodsRequestObject) (oapi.GetAuthMethodsResponseObject, error) {
	email := ""
	if req.Params.Email != nil {
		email = string(*req.Params.Email)
	}
	methods, err := s.auth.MethodsFor(ctx, email)
	if err != nil {
		return nil, err
	}
	out := make(oapi.GetAuthMethods200JSONResponse, len(methods))
	for i, m := range methods {
		out[i] = oapi.AuthMethod(m)
	}
	return out, nil
}

func (s *Server) GetAuthPolicy(ctx context.Context, _ oapi.GetAuthPolicyRequestObject) (oapi.GetAuthPolicyResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.GetAuthPolicy401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	policy, err := s.auth.GetPolicy(ctx, p)
	if errors.Is(err, domain.ErrForbidden) {
		return oapi.GetAuthPolicy403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(problem(http.StatusForbidden, err))}, nil
	}
	if err != nil {
		return nil, err
	}
	return oapi.GetAuthPolicy200JSONResponse(toAuthPolicy(policy)), nil
}

func (s *Server) UpdateAuthPolicy(ctx context.Context, req oapi.UpdateAuthPolicyRequestObject) (oapi.UpdateAuthPolicyResponseObject, error) {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return oapi.UpdateAuthPolicy401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	}
	policy, err := s.auth.UpdatePolicy(ctx, p, fromAuthPolicy(*req.Body))
	var ve domain.ValidationError
	switch {
	case err == nil:
		return oapi.UpdateAuthPolicy200JSONResponse(toAuthPolicy(policy)), nil
	case errors.Is(err, domain.ErrForbidden):
		return oapi.UpdateAuthPolicy403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(problem(http.StatusForbidden, err))}, nil
	case errors.As(err, &ve):
		return oapi.UpdateAuthPolicy422ApplicationProblemPlusJSONResponse{ValidationFailedApplicationProblemPlusJSONResponse: validation(ve)}, nil
	default:
		return nil, err
	}
}

func signInFailed() oapi.UnauthorizedApplicationProblemPlusJSONResponse {
	return oapi.UnauthorizedApplicationProblemPlusJSONResponse(problem(http.StatusUnauthorized, app.ErrSignInFailed))
}

// toAuthPolicy turns the domain policy into the contract shape. Empty lists are
// sent as empty arrays, never null.
func toAuthPolicy(p domain.AuthPolicy) oapi.AuthPolicy {
	var out oapi.AuthPolicy
	out.Methods.Owner = toAPIMethods(p.Methods[domain.RoleOwner])
	out.Methods.Supervisor = toAPIMethods(p.Methods[domain.RoleSupervisor])
	out.Methods.Employee = toAPIMethods(p.Methods[domain.RoleEmployee])
	out.Methods.HRAdmin = toAPIMethods(p.Methods[domain.RoleHRAdmin])
	out.SiteChecks.Owner = toAPIChecks(p.SiteChecks[domain.RoleOwner])
	out.SiteChecks.Supervisor = toAPIChecks(p.SiteChecks[domain.RoleSupervisor])
	out.SiteChecks.Employee = toAPIChecks(p.SiteChecks[domain.RoleEmployee])
	out.SiteChecks.HRAdmin = toAPIChecks(p.SiteChecks[domain.RoleHRAdmin])
	if len(p.TrustedCIDRs) > 0 {
		cidrs := append([]string(nil), p.TrustedCIDRs...)
		out.TrustedCidrs = &cidrs
	}
	if p.Geofence != nil {
		out.Geofence = &oapi.Geofence{
			Lat: float32(p.Geofence.Lat), Lng: float32(p.Geofence.Lng), RadiusM: float32(p.Geofence.RadiusM),
		}
	}
	ttl := oapi.SessionTtlMinutes{}
	var set bool
	if minutes, ok := p.SessionTTLMinutes[domain.AuthMethodPassword]; ok {
		ttl.Password, set = &minutes, true
	}
	if minutes, ok := p.SessionTTLMinutes[domain.AuthMethodBadgeQR]; ok {
		ttl.BadgeQr, set = &minutes, true
	}
	if minutes, ok := p.SessionTTLMinutes[domain.AuthMethodBadgeNFC]; ok {
		ttl.BadgeNfc, set = &minutes, true
	}
	if set {
		out.SessionTtlMinutes = &ttl
	}
	return out
}

// fromAuthPolicy turns the contract shape into the domain policy. Omitted values
// keep their zero value; the domain fills session defaults when it needs them.
func fromAuthPolicy(p oapi.AuthPolicy) domain.AuthPolicy {
	out := domain.AuthPolicy{
		Methods: map[domain.Role][]domain.AuthMethod{
			domain.RoleOwner:      toDomainMethods(p.Methods.Owner),
			domain.RoleSupervisor: toDomainMethods(p.Methods.Supervisor),
			domain.RoleEmployee:   toDomainMethods(p.Methods.Employee),
			domain.RoleHRAdmin:    toDomainMethods(p.Methods.HRAdmin),
		},
		SiteChecks: map[domain.Role][]domain.SiteCheck{
			domain.RoleOwner:      toDomainChecks(p.SiteChecks.Owner),
			domain.RoleSupervisor: toDomainChecks(p.SiteChecks.Supervisor),
			domain.RoleEmployee:   toDomainChecks(p.SiteChecks.Employee),
			domain.RoleHRAdmin:    toDomainChecks(p.SiteChecks.HRAdmin),
		},
		SessionTTLMinutes: map[domain.AuthMethod]int{},
	}
	if p.TrustedCidrs != nil {
		out.TrustedCIDRs = append([]string(nil), (*p.TrustedCidrs)...)
	}
	if p.Geofence != nil {
		out.Geofence = &domain.Geofence{
			Lat: float64(p.Geofence.Lat), Lng: float64(p.Geofence.Lng), RadiusM: float64(p.Geofence.RadiusM),
		}
	}
	if p.SessionTtlMinutes != nil {
		if p.SessionTtlMinutes.Password != nil {
			out.SessionTTLMinutes[domain.AuthMethodPassword] = *p.SessionTtlMinutes.Password
		}
		if p.SessionTtlMinutes.BadgeQr != nil {
			out.SessionTTLMinutes[domain.AuthMethodBadgeQR] = *p.SessionTtlMinutes.BadgeQr
		}
		if p.SessionTtlMinutes.BadgeNfc != nil {
			out.SessionTTLMinutes[domain.AuthMethodBadgeNFC] = *p.SessionTtlMinutes.BadgeNfc
		}
	}
	return out
}

func toAPIMethods(methods []domain.AuthMethod) []oapi.AuthMethod {
	out := make([]oapi.AuthMethod, len(methods))
	for i, m := range methods {
		out[i] = oapi.AuthMethod(m)
	}
	return out
}

func toAPIChecks(checks []domain.SiteCheck) []oapi.SiteCheck {
	out := make([]oapi.SiteCheck, len(checks))
	for i, c := range checks {
		out[i] = oapi.SiteCheck(c)
	}
	return out
}

func toDomainMethods(methods []oapi.AuthMethod) []domain.AuthMethod {
	out := make([]domain.AuthMethod, len(methods))
	for i, m := range methods {
		out[i] = domain.AuthMethod(m)
	}
	return out
}

func toDomainChecks(checks []oapi.SiteCheck) []domain.SiteCheck {
	out := make([]domain.SiteCheck, len(checks))
	for i, c := range checks {
		out[i] = domain.SiteCheck(c)
	}
	return out
}
