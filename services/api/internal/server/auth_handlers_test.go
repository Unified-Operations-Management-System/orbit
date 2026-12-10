package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/infra"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// fastHasher stands in for bcrypt so the handler test runs instantly.
type fastHasher struct{}

func (fastHasher) Hash(password string) (string, error) { return "h:" + password, nil }
func (fastHasher) Verify(hash, password string) bool    { return hash == "h:"+password }

// The 429 response carries the Retry-After header, in whole seconds.
func TestSignInRateLimitedResponse(t *testing.T) {
	rec := httptest.NewRecorder()
	if err := (signInRateLimited{retryAfter: 90 * time.Second}).VisitSignInResponse(rec); err != nil {
		t.Fatalf("VisitSignInResponse: %v", err)
	}
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("status = %d, want 429", rec.Code)
	}
	if got := rec.Header().Get("Retry-After"); got != "90" {
		t.Fatalf("Retry-After = %q, want 90", got)
	}
}

// An exhausted attempt budget surfaces as a 429, not the generic 401.
func TestSignInHandlerRateLimit(t *testing.T) {
	ctx := context.Background()
	email := "alex@example.com"
	clock := app.SystemClock{}
	limiter := app.NewSignInLimiter(clock, 10, 5*time.Minute)
	for i := 0; i < 10; i++ {
		limiter.RecordFailure("", email)
	}

	authSvc := app.NewAuthService(app.AuthDeps{
		Members:     infra.NewMemoryMemberRepository(infra.DemoMembers(time.Now())...),
		Credentials: infra.NewMemoryCredentialStore(),
		Sessions:    infra.NewMemorySessionStore(),
		Policies:    infra.NewMemoryPolicyStore(),
		Badges:      infra.NewMemoryBadgeStore(infra.DemoOrg),
		Devices:     infra.NewMemoryKioskDeviceStore(),
		Audit:       &infra.MemoryAuditLog{},
		Tx:          app.NoTx{},
		Hasher:      fastHasher{},
		Tokens:      infra.NewTokenGenerator(),
		Clock:       clock,
		NewID:       infra.NewIDGenerator(),
		Org:         infra.DemoOrg,
		Limiter:     limiter,
	})
	s := New(nil, nil, authSvc, nil, nil)

	addr := openapi_types.Email(email)
	resp, err := s.SignIn(ctx, oapi.SignInRequestObject{
		Body: &oapi.SignInJSONRequestBody{
			Method:   oapi.Password,
			Email:    &addr,
			Password: stringPtr("wrong"),
		},
	})
	if err != nil {
		t.Fatalf("SignIn: %v", err)
	}
	rl, ok := resp.(signInRateLimited)
	if !ok {
		t.Fatalf("response = %T, want signInRateLimited", resp)
	}
	rec := httptest.NewRecorder()
	if err := rl.VisitSignInResponse(rec); err != nil {
		t.Fatalf("VisitSignInResponse: %v", err)
	}
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("status = %d, want 429", rec.Code)
	}
}

func stringPtr(s string) *string { return &s }
