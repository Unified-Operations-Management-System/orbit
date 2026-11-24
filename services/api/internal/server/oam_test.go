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
}

// noopMailer stands in for the invitation email sender: every invite below
// fails before a message would be sent.
type noopMailer struct{}

func (noopMailer) SendInvite(context.Context, domain.Member) error { return nil }

func newTestAPI(t *testing.T) *testAPI {
	t.Helper()
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	members := infra.NewMemoryMemberRepository(infra.DemoMembers(now)...)
	auth := infra.NewDevAuthenticator(members, infra.DemoOrg)
	svc := app.NewMemberService(app.Deps{
		Members:     members,
		Permissions: infra.NewMemoryPermissionRepository(),
		Audit:       &infra.MemoryAuditLog{},
		Tx:          app.NoTx{},
		Mailer:      noopMailer{},
		Clock:       app.SystemClock{},
		NewID:       infra.NewIDGenerator(),
	})
	authSvc := app.NewAuthService(app.AuthDeps{
		Members:     members,
		Credentials: infra.NewMemoryCredentialStore(),
		Sessions:    infra.NewMemorySessionStore(),
		Policies:    infra.NewMemoryPolicyStore(),
		Audit:       &infra.MemoryAuditLog{},
		Tx:          app.NoTx{},
		Hasher:      infra.NewBcryptHasher(infra.BcryptCost),
		Tokens:      infra.NewTokenGenerator(),
		Clock:       app.SystemClock{},
		NewID:       infra.NewIDGenerator(),
		Org:         infra.DemoOrg,
	})

	strict := oapi.NewStrictHandlerWithOptions(New(svc, authSvc), nil, oapi.StrictHTTPServerOptions{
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
	return &testAPI{t: t, handler: httpx.RequestValidator(spec)(Authenticate(auth)(api))}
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
