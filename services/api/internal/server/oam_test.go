package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/httpx"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/infra"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// These tests drive the OAM handlers through the real HTTP stack — contract
// validation → Authenticate → strict router → handlers — the same wiring as
// internal/app.NewHandler, over the in-memory infra repos and the dev:<role>
// authenticator. Each test pins one domain error → HTTP status mapping in oam.go.

type testAPI struct {
	t       *testing.T
	handler http.Handler
	mailer  *captureMailer
	clock   *fixedClock
}

// captureMailer stands in for the invitation email sender, recording the plain
// one-time tokens of every invitation sent.
type captureMailer struct{ tokens []string }

func (m *captureMailer) SendInvite(_ context.Context, _ domain.Member, token string) error {
	m.tokens = append(m.tokens, token)
	return nil
}

// fixedClock is a Clock the tests move forward themselves.
type fixedClock struct{ now time.Time }

func (c *fixedClock) Now() time.Time { return c.now }

func newTestAPI(t *testing.T) *testAPI {
	t.Helper()
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	members := infra.NewMemoryMemberRepository(infra.DemoMembers(now)...)
	auth := infra.NewDevAuthenticator(members, infra.DemoOrg)
	mailer := &captureMailer{}
	clock := &fixedClock{now: now}
	svc := app.NewMemberService(app.Deps{
		Members:     members,
		Permissions: infra.NewMemoryPermissionRepository(),
		Audit:       &infra.MemoryAuditLog{},
		Tx:          app.NoTx{},
		Mailer:      mailer,
		Clock:       clock,
		NewID:       infra.NewIDGenerator(),
		Invites:     infra.NewMemoryInviteRepository(map[domain.OrgID]string{infra.DemoOrg: "INVEX Foods (demo)"}),
		NewToken:    infra.NewInviteTokenGenerator(),
		Credentials: app.NoopCredentialSetter{},
		Sessions:    infra.NewMemorySessionStore(),
	})
	authSvc := app.NewAuthService(app.AuthDeps{
		Members:     members,
		Credentials: infra.NewMemoryCredentialStore(),
		Sessions:    infra.NewMemorySessionStore(),
		Policies:    infra.NewMemoryPolicyStore(),
		Badges:      infra.NewMemoryBadgeStore(infra.DemoOrg),
		Devices:     infra.NewMemoryKioskDeviceStore(),
		Audit:       &infra.MemoryAuditLog{},
		Tx:          app.NoTx{},
		Hasher:      infra.NewBcryptHasher(infra.BcryptCost),
		Tokens:      infra.NewTokenGenerator(),
		Clock:       app.SystemClock{},
		NewID:       infra.NewIDGenerator(),
		Org:         infra.DemoOrg,
	})

	strict := oapi.NewStrictHandlerWithOptions(New(svc, app.NewTeamService(infra.NewMemoryTeamRepository(infra.DemoTeams()...), members), authSvc, nil, nil), nil, oapi.StrictHTTPServerOptions{
		RequestErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
			httpx.WriteProblem(w, http.StatusUnprocessableEntity, err.Error(), nil)
		},
		ResponseErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
			t.Errorf("handler error on %s %s: %v", r.Method, r.URL.Path, err)
			httpx.WriteProblem(w, http.StatusInternalServerError, "internal error", nil)
		},
	})
	api := oapi.HandlerWithOptions(strict, oapi.StdHTTPServerOptions{
		BaseRouter: http.NewServeMux(),
		ErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
			httpx.WriteProblem(w, http.StatusUnprocessableEntity, err.Error(), nil)
		},
	})

	// One copy of the spec: the validator mutates its copy, so it stays to itself.
	spec, err := oapi.GetSwagger()
	if err != nil {
		t.Fatal(err)
	}
	return &testAPI{t: t, handler: httpx.RequestValidator(spec)(Authenticate(auth)(api)), mailer: mailer, clock: clock}
}

func (a *testAPI) do(method, path, token string, body any) (int, []byte) {
	a.t.Helper()
	var buf []byte
	if body != nil {
		buf, _ = json.Marshal(body)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(buf))
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	a.handler.ServeHTTP(rec, req)
	resBody, _ := io.ReadAll(rec.Body)
	return rec.Code, resBody
}

// GetSession without a bearer token: no principal in the context → 401.
func TestSessionWithoutBearerTokenIsUnauthorized(t *testing.T) {
	a := newTestAPI(t)
	if code, body := a.do(http.MethodGet, "/auth/session", "", nil); code != http.StatusUnauthorized {
		t.Fatalf("GET /auth/session without token: got %d, want 401: %s", code, body)
	}
}

// InviteMember as an Employee: the permission matrix denies the action → 403.
func TestInviteAsEmployeeIsForbidden(t *testing.T) {
	a := newTestAPI(t)
	invite := map[string]any{"name": "Dana Fox", "email": "dana@example.com", "role": "Employee"}
	if code, body := a.do(http.MethodPost, "/members", "dev:employee", invite); code != http.StatusForbidden {
		t.Fatalf("POST /members as Employee: got %d, want 403: %s", code, body)
	}
}

// InviteMember with an invalid email: domain.ValidationError surfaces as 422
// with the field at "body.email" — the location validation() builds as
// "body." + ve.Field. The address is one the transport accepts ("alex@localhost"
// passes net/mail.ParseAddress in oapi-codegen's types.Email) but the domain
// rejects for want of a dot in the domain part; an address invalid to RFC 5322
// would already fail at JSON decoding, before any handler runs.
func TestInviteWithInvalidEmailIsUnprocessable(t *testing.T) {
	a := newTestAPI(t)
	invite := map[string]any{"name": "Alex", "email": "alex@localhost", "role": "Employee"}
	code, body := a.do(http.MethodPost, "/members", "dev:hr-admin", invite)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("POST /members with invalid email: got %d, want 422: %s", code, body)
	}
	var p oapi.Problem
	if err := json.Unmarshal(body, &p); err != nil {
		t.Fatalf("decode problem details: %v\nbody: %s", err, body)
	}
	if p.Errors == nil || len(*p.Errors) == 0 {
		t.Fatalf("no field errors in response: %s", body)
	}
	if got := (*p.Errors)[0].Location; got != "body.email" {
		t.Fatalf("first field error at %q, want body.email: %s", got, body)
	}
	// The message is domain.ParseEmail's, proving the handler's validation() —
	// not the contract validator — produced this error.
	if got := (*p.Errors)[0].Message; got != "is not a valid email address" {
		t.Fatalf("first field error message %q, want the domain's: %s", got, body)
	}
}

// ApproveMember for an ID that does not exist: domain.ErrNotFound → 404.
func TestApproveUnknownMemberIsNotFound(t *testing.T) {
	a := newTestAPI(t)
	if code, body := a.do(http.MethodPost, "/members/m-nope/approve", "dev:owner", nil); code != http.StatusNotFound {
		t.Fatalf("POST /members/m-nope/approve: got %d, want 404: %s", code, body)
	}
}

// DeactivateMember of Alex (m-1, the dev:owner principal): domain.ErrOwnerProtected → 409.
func TestDeactivateOwnerIsConflict(t *testing.T) {
	a := newTestAPI(t)
	if code, body := a.do(http.MethodPost, "/members/m-1/deactivate", "dev:owner", nil); code != http.StatusConflict {
		t.Fatalf("POST /members/m-1/deactivate: got %d, want 409: %s", code, body)
	}
}

// ListMembers as the Owner: 200 with the whole seeded org (BR-OAM-R09).
func TestListMembersAsOwnerSucceeds(t *testing.T) {
	a := newTestAPI(t)
	code, body := a.do(http.MethodGet, "/members", "dev:owner", nil)
	if code != http.StatusOK {
		t.Fatalf("GET /members as owner: got %d, want 200: %s", code, body)
	}
	var members []oapi.Member
	if err := json.Unmarshal(body, &members); err != nil {
		t.Fatalf("decode member list: %v\nbody: %s", err, body)
	}
	if len(members) != 6 {
		t.Fatalf("owner sees %d members, want the 6 seeded: %s", len(members), body)
	}
}

// inviteMember posts a fresh invitation as the owner and returns the new member's
// ID and the plain invite token the mailer captured.
func (a *testAPI) inviteMember(t *testing.T) (string, string) {
	t.Helper()
	code, body := a.do(http.MethodPost, "/members", "dev:owner",
		map[string]any{"name": "Dana Fox", "email": "dana@example.com", "role": "Employee"})
	if code != http.StatusCreated {
		t.Fatalf("POST /members: got %d, want 201: %s", code, body)
	}
	var m oapi.Member
	if err := json.Unmarshal(body, &m); err != nil {
		t.Fatalf("decode member: %v\nbody: %s", err, body)
	}
	return m.Id, a.mailer.tokens[len(a.mailer.tokens)-1]
}

// RevokeInvite as the owner: the member turns Revoked.
func TestRevokeInviteEndpoint(t *testing.T) {
	a := newTestAPI(t)
	id, _ := a.inviteMember(t)

	code, body := a.do(http.MethodDelete, "/members/"+id+"/invite", "dev:owner", nil)
	if code != http.StatusOK {
		t.Fatalf("DELETE /members/%s/invite: got %d, want 200: %s", id, code, body)
	}
	var m oapi.Member
	if err := json.Unmarshal(body, &m); err != nil {
		t.Fatalf("decode member: %v\nbody: %s", err, body)
	}
	if m.Status != oapi.Revoked {
		t.Fatalf("status = %q, want Revoked", m.Status)
	}
}

// RevokeInvite as an employee: the permission matrix denies the action → 403.
func TestRevokeInviteAsEmployeeIsForbidden(t *testing.T) {
	a := newTestAPI(t)
	id, _ := a.inviteMember(t)

	if code, body := a.do(http.MethodDelete, "/members/"+id+"/invite", "dev:employee", nil); code != http.StatusForbidden {
		t.Fatalf("DELETE invite as employee: got %d, want 403: %s", code, body)
	}
}

// RevokeInvite of an Active member: domain.ErrInvalidTransition → 409.
func TestRevokeActiveMemberIsConflict(t *testing.T) {
	a := newTestAPI(t)

	if code, body := a.do(http.MethodDelete, "/members/m-3/invite", "dev:owner", nil); code != http.StatusConflict {
		t.Fatalf("DELETE invite of an active member: got %d, want 409: %s", code, body)
	}
}

// RevokeInvite of an unknown member: domain.ErrNotFound → 404.
func TestRevokeUnknownMemberIsNotFound(t *testing.T) {
	a := newTestAPI(t)

	if code, body := a.do(http.MethodDelete, "/members/m-nope/invite", "dev:owner", nil); code != http.StatusNotFound {
		t.Fatalf("DELETE invite of an unknown member: got %d, want 404: %s", code, body)
	}
}

// ResendInvite issues a fresh token and answers the still-Pending member.
func TestResendInviteEndpoint(t *testing.T) {
	a := newTestAPI(t)
	id, old := a.inviteMember(t)

	code, body := a.do(http.MethodPost, "/members/"+id+"/invite/resend", "dev:hr-admin", nil)
	if code != http.StatusOK {
		t.Fatalf("POST resend: got %d, want 200: %s", code, body)
	}
	if fresh := a.mailer.tokens[len(a.mailer.tokens)-1]; fresh == old {
		t.Fatal("resend issued the same token again")
	}
	var m oapi.Member
	if err := json.Unmarshal(body, &m); err != nil {
		t.Fatalf("decode member: %v\nbody: %s", err, body)
	}
	if m.Status != oapi.Pending {
		t.Fatalf("status = %q, want Pending", m.Status)
	}
}

// ResendInvite of an Active member: domain.ErrInvalidTransition → 409.
func TestResendActiveMemberIsConflict(t *testing.T) {
	a := newTestAPI(t)

	if code, body := a.do(http.MethodPost, "/members/m-3/invite/resend", "dev:owner", nil); code != http.StatusConflict {
		t.Fatalf("POST resend of an active member: got %d, want 409: %s", code, body)
	}
}

// The public invite link, end to end: look it up anonymously, accept it, and the
// token is dead afterwards (UC-OAM-10). Unknown and used tokens answer 404, an
// expired one answers 200 with expired set but refuses accepting with 409.
func TestInviteLinkLifecycle(t *testing.T) {
	a := newTestAPI(t)
	id, token := a.inviteMember(t)

	code, body := a.do(http.MethodGet, "/invites/"+token, "", nil)
	if code != http.StatusOK {
		t.Fatalf("GET /invites/%s: got %d, want 200: %s", token, code, body)
	}
	var info oapi.InviteInfo
	if err := json.Unmarshal(body, &info); err != nil {
		t.Fatalf("decode invite info: %v\nbody: %s", err, body)
	}
	if info.Organization != "INVEX Foods (demo)" || string(info.Email) != "dana@example.com" || info.Role != oapi.Employee || info.Expired {
		t.Fatalf("invite info = %+v, want the demo company, dana, Employee, not expired", info)
	}

	code, body = a.do(http.MethodPost, "/invites/"+token+"/accept", "", map[string]any{"name": "Dana Fox", "password": "correct-horse-battery-staple"})
	if code != http.StatusOK {
		t.Fatalf("POST accept: got %d, want 200: %s", code, body)
	}
	var m oapi.Member
	if err := json.Unmarshal(body, &m); err != nil {
		t.Fatalf("decode member: %v\nbody: %s", err, body)
	}
	if m.Id != id || m.Status != oapi.Pending || m.Name != "Dana Fox" {
		t.Fatalf("member = %+v, want the invited one, named, still Pending", m)
	}

	// A used token answers like an unknown one.
	if code, _ := a.do(http.MethodGet, "/invites/"+token, "", nil); code != http.StatusNotFound {
		t.Fatalf("GET a used link: got %d, want 404", code)
	}
	if code, _ := a.do(http.MethodPost, "/invites/"+token+"/accept", "", map[string]any{"name": "Dana Again"}); code != http.StatusNotFound {
		t.Fatalf("POST accept a used link: got %d, want 404", code)
	}
}

// A token nobody ever issued answers 404 for both public operations.
func TestUnknownInviteLinkIsNotFound(t *testing.T) {
	a := newTestAPI(t)

	if code, _ := a.do(http.MethodGet, "/invites/no-such-token", "", nil); code != http.StatusNotFound {
		t.Fatalf("GET an unknown link: got %d, want 404", code)
	}
	if code, _ := a.do(http.MethodPost, "/invites/no-such-token/accept", "", map[string]any{"name": "Dana Fox"}); code != http.StatusNotFound {
		t.Fatalf("POST accept an unknown link: got %d, want 404", code)
	}
}

// An expired invitation is still shown (expired: true) but accepting refuses with 409.
func TestExpiredInviteLink(t *testing.T) {
	a := newTestAPI(t)
	_, token := a.inviteMember(t)
	a.clock.now = a.clock.now.Add(8 * 24 * time.Hour)

	code, body := a.do(http.MethodGet, "/invites/"+token, "", nil)
	if code != http.StatusOK {
		t.Fatalf("GET an expired link: got %d, want 200: %s", code, body)
	}
	var info oapi.InviteInfo
	if err := json.Unmarshal(body, &info); err != nil {
		t.Fatalf("decode invite info: %v\nbody: %s", err, body)
	}
	if !info.Expired {
		t.Fatalf("expired = false, want true: %s", body)
	}
	if code, _ := a.do(http.MethodPost, "/invites/"+token+"/accept", "", map[string]any{"name": "Dana Fox"}); code != http.StatusConflict {
		t.Fatalf("POST accept an expired link: got %d, want 409", code)
	}
}

// Accepting with a name the domain rejects: domain.ValidationError → 422.
func TestAcceptInviteWithInvalidNameIsUnprocessable(t *testing.T) {
	a := newTestAPI(t)
	_, token := a.inviteMember(t)

	if code, body := a.do(http.MethodPost, "/invites/"+token+"/accept", "", map[string]any{"name": "  "}); code != http.StatusUnprocessableEntity {
		t.Fatalf("POST accept with a blank name: got %d, want 422: %s", code, body)
	}
}

// A tablet checks its pasted token before storing it: GET /kiosk/device takes
// only X-Orbit-Kiosk, so no member session is involved.
func TestGetKioskDeviceByToken(t *testing.T) {
	a := newTestAPI(t)
	code, body := a.do(http.MethodPost, "/kiosk/devices", "dev:owner", map[string]any{"name": "Line 1 tablet"})
	if code != http.StatusCreated {
		t.Fatalf("POST /kiosk/devices: got %d, want 201: %s", code, body)
	}
	var issued oapi.KioskDeviceIssued
	if err := json.Unmarshal(body, &issued); err != nil {
		t.Fatalf("decode device: %v\nbody: %s", err, body)
	}

	get := func(token string) (int, []byte) {
		req := httptest.NewRequest(http.MethodGet, "/kiosk/device", nil)
		if token != "" {
			req.Header.Set("X-Orbit-Kiosk", token)
		}
		rec := httptest.NewRecorder()
		a.handler.ServeHTTP(rec, req)
		out, _ := io.ReadAll(rec.Body)
		return rec.Code, out
	}

	code, body = get(issued.DeviceToken)
	if code != http.StatusOK {
		t.Fatalf("GET /kiosk/device: got %d, want 200: %s", code, body)
	}
	var device oapi.KioskDevice
	if err := json.Unmarshal(body, &device); err != nil {
		t.Fatalf("decode device: %v\nbody: %s", err, body)
	}
	if device.Id != issued.Id || device.Name != "Line 1 tablet" {
		t.Fatalf("device = %+v, want %s/Line 1 tablet", device, issued.Id)
	}

	if code, _ := get("not-a-token"); code != http.StatusUnauthorized {
		t.Fatalf("GET /kiosk/device with an unknown token: got %d, want 401", code)
	}
	if code, _ := get(""); code != http.StatusUnauthorized {
		t.Fatalf("GET /kiosk/device without a token: got %d, want 401", code)
	}

	if code, body := a.do(http.MethodDelete, "/kiosk/devices/"+issued.Id, "dev:owner", nil); code != http.StatusNoContent {
		t.Fatalf("DELETE /kiosk/devices/{id}: got %d, want 204: %s", code, body)
	}
	if code, _ := get(issued.DeviceToken); code != http.StatusUnauthorized {
		t.Fatalf("GET /kiosk/device with a revoked token: got %d, want 401", code)
	}
}
