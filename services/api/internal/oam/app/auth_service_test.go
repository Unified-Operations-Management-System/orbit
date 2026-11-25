package app_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/infra"
)

// plainHasher is a fast stand-in for bcrypt: tests care about the flow, not the
// hashing algorithm.
type plainHasher struct{}

func (plainHasher) Hash(password string) (string, error) { return "h:" + password, nil }
func (plainHasher) Verify(hash, password string) bool    { return hash == "h:"+password }

type fixedTokens struct{ n int }

func (t *fixedTokens) NewToken() (string, error) {
	t.n++
	return fmt.Sprintf("token-%d", t.n), nil
}

type authFixture struct {
	svc         *app.AuthService
	clock       *fakeClock
	members     *infra.MemoryMemberRepository
	credentials *infra.MemoryCredentialStore
	sessions    *infra.MemorySessionStore
	policies    *infra.MemoryPolicyStore
	audit       *infra.MemoryAuditLog
}

func newAuthFixture(t *testing.T) *authFixture {
	t.Helper()
	ctx := context.Background()
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	members := infra.NewMemoryMemberRepository(infra.DemoMembers(now)...)
	credentials := infra.NewMemoryCredentialStore()
	for _, m := range infra.DemoMembers(now) {
		hash, err := plainHasher{}.Hash(infra.DemoPassword)
		if err != nil {
			t.Fatal(err)
		}
		if err := credentials.SetPasswordHash(ctx, m.ID, hash); err != nil {
			t.Fatal(err)
		}
	}
	sessions := infra.NewMemorySessionStore()
	policies := infra.NewMemoryPolicyStore()
	audit := &infra.MemoryAuditLog{}
	clock := &fakeClock{now: now}
	svc := app.NewAuthService(app.AuthDeps{
		Members: members, Credentials: credentials, Sessions: sessions, Policies: policies,
		Audit: audit, Tx: app.NoTx{}, Hasher: plainHasher{}, Tokens: &fixedTokens{},
		Clock: clock, NewID: func() domain.MemberID { return "m-audit" }, Org: infra.DemoOrg,
	})
	return &authFixture{
		svc: svc, clock: clock, members: members, credentials: credentials,
		sessions: sessions, policies: policies, audit: audit,
	}
}

func passwordSignIn(email, password string) app.SignInInput {
	return app.SignInInput{Method: "password", Email: email, Password: password, ClientIP: "10.1.2.3"}
}

func TestSignIn(t *testing.T) {
	ctx := context.Background()

	t.Run("good password", func(t *testing.T) {
		f := newAuthFixture(t)
		token, session, member, err := f.svc.SignIn(ctx, passwordSignIn("alex@example.com", infra.DemoPassword))
		if err != nil {
			t.Fatalf("SignIn: %v", err)
		}
		if token != "token-1" || session.MemberID != "m-1" || member.ID != "m-1" {
			t.Fatalf("token/session/member = %q %+v %+v", token, session, member)
		}
		if session.Method != domain.AuthMethodPassword {
			t.Errorf("Method = %q, want password", session.Method)
		}
		if want := f.clock.now.Add(domain.DefaultSessionTTLMinutes * time.Minute); !session.ExpiresAt.Equal(want) {
			t.Errorf("ExpiresAt = %v, want %v", session.ExpiresAt, want)
		}
		if got := f.audit.Entries[len(f.audit.Entries)-1]; got.Action != domain.AuditSignedIn || got.ActorID != "m-1" {
			t.Errorf("audit entry = %+v, want auth.signed_in by m-1", got)
		}
	})

	t.Run("bad password", func(t *testing.T) {
		f := newAuthFixture(t)
		if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("alex@example.com", "wrong")); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("got %v, want ErrSignInFailed", err)
		}
		if got := f.audit.Entries[len(f.audit.Entries)-1]; got.Action != domain.AuditSignInFailed {
			t.Errorf("audit action = %q, want auth.sign_in_failed", got.Action)
		}
	})

	t.Run("unknown email", func(t *testing.T) {
		f := newAuthFixture(t)
		if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("nobody@example.com", infra.DemoPassword)); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("got %v, want ErrSignInFailed", err)
		}
	})

	t.Run("deactivated member", func(t *testing.T) {
		f := newAuthFixture(t)
		if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("taylor@example.com", infra.DemoPassword)); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("got %v, want ErrSignInFailed", err)
		}
	})

	t.Run("pending member", func(t *testing.T) {
		f := newAuthFixture(t)
		if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("casey@example.com", infra.DemoPassword)); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("got %v, want ErrSignInFailed", err)
		}
	})

	t.Run("method disabled for role", func(t *testing.T) {
		f := newAuthFixture(t)
		policy, err := f.policies.Get(ctx, infra.DemoOrg)
		if err != nil {
			t.Fatal(err)
		}
		policy.Methods[domain.RoleEmployee] = nil
		if err := f.policies.Put(ctx, infra.DemoOrg, policy); err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("sam@example.com", infra.DemoPassword)); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("got %v, want ErrSignInFailed", err)
		}
	})

	t.Run("outside trusted network", func(t *testing.T) {
		f := newAuthFixture(t)
		policy, err := f.policies.Get(ctx, infra.DemoOrg)
		if err != nil {
			t.Fatal(err)
		}
		policy.SiteChecks[domain.RoleOwner] = []domain.SiteCheck{domain.SiteCheckNetwork}
		policy.TrustedCIDRs = []string{"192.168.0.0/16"}
		if err := f.policies.Put(ctx, infra.DemoOrg, policy); err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("alex@example.com", infra.DemoPassword)); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("got %v, want ErrSignInFailed", err)
		}
	})

	t.Run("inside trusted network", func(t *testing.T) {
		f := newAuthFixture(t)
		policy, err := f.policies.Get(ctx, infra.DemoOrg)
		if err != nil {
			t.Fatal(err)
		}
		policy.SiteChecks[domain.RoleOwner] = []domain.SiteCheck{domain.SiteCheckNetwork}
		policy.TrustedCIDRs = []string{"10.0.0.0/8"}
		if err := f.policies.Put(ctx, infra.DemoOrg, policy); err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("alex@example.com", infra.DemoPassword)); err != nil {
			t.Fatalf("SignIn inside the network: %v", err)
		}
	})
}

func TestSessionAuthenticatorWithService(t *testing.T) {
	ctx := context.Background()
	f := newAuthFixture(t)
	auth := infra.NewSessionAuthenticator(f.sessions, f.members, infra.DemoOrg, f.clock)

	token, session, _, err := f.svc.SignIn(ctx, passwordSignIn("alex@example.com", infra.DemoPassword))
	if err != nil {
		t.Fatal(err)
	}
	p, err := auth.Authenticate(ctx, token)
	if err != nil || p.MemberID != "m-1" {
		t.Fatalf("Authenticate = %+v, %v; want m-1", p, err)
	}

	// The session ends when its TTL passes.
	f.clock.now = session.ExpiresAt
	if _, err := auth.Authenticate(ctx, token); !errors.Is(err, app.ErrUnauthenticated) {
		t.Fatalf("expired session: got %v, want ErrUnauthenticated", err)
	}
}

func TestSignOut(t *testing.T) {
	ctx := context.Background()
	f := newAuthFixture(t)
	auth := infra.NewSessionAuthenticator(f.sessions, f.members, infra.DemoOrg, f.clock)

	token, _, _, err := f.svc.SignIn(ctx, passwordSignIn("alex@example.com", infra.DemoPassword))
	if err != nil {
		t.Fatal(err)
	}
	if err := f.svc.SignOut(ctx, token); err != nil {
		t.Fatalf("SignOut: %v", err)
	}
	if _, err := auth.Authenticate(ctx, token); !errors.Is(err, app.ErrUnauthenticated) {
		t.Fatalf("after sign-out: got %v, want ErrUnauthenticated", err)
	}
	if err := f.svc.SignOut(ctx, "unknown-token"); err != nil {
		t.Fatalf("signing out an unknown token: %v", err)
	}
	if err := f.svc.SignOut(ctx, ""); err != nil {
		t.Fatalf("signing out with no token: %v", err)
	}
}

func TestMethodsForDoesNotRevealMembers(t *testing.T) {
	ctx := context.Background()
	f := newAuthFixture(t)

	for _, email := range []string{"alex@example.com", "nobody@example.com", ""} {
		methods, err := f.svc.MethodsFor(ctx, email)
		if err != nil {
			t.Fatalf("MethodsFor(%q): %v", email, err)
		}
		if len(methods) != 1 || methods[0] != domain.AuthMethodPassword {
			t.Fatalf("MethodsFor(%q) = %v, want [password]", email, methods)
		}
	}
}

func TestAuthPolicyUseCase(t *testing.T) {
	ctx := context.Background()
	f := newAuthFixture(t)
	owner := principalFor(t, f.members, "m-1")
	employee := principalFor(t, f.members, "m-3")

	if _, err := f.svc.GetPolicy(ctx, employee); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("employee reads policy: got %v, want ErrForbidden", err)
	}
	policy, err := f.svc.GetPolicy(ctx, owner)
	if err != nil || !policy.Allowed(domain.RoleOwner, domain.AuthMethodPassword) {
		t.Fatalf("GetPolicy = %+v, %v", policy, err)
	}

	policy.Methods[domain.RoleEmployee] = append(policy.Methods[domain.RoleEmployee], domain.AuthMethodBadgeQR)
	if _, err := f.svc.UpdatePolicy(ctx, employee, policy); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("employee updates policy: got %v, want ErrForbidden", err)
	}
	updated, err := f.svc.UpdatePolicy(ctx, owner, policy)
	if err != nil || !updated.Allowed(domain.RoleEmployee, domain.AuthMethodBadgeQR) {
		t.Fatalf("UpdatePolicy = %+v, %v", updated, err)
	}
	if got := f.audit.Entries[len(f.audit.Entries)-1]; got.Action != domain.AuditAuthPolicyUpdated || got.ActorID != "m-1" {
		t.Fatalf("audit entry = %+v, want auth.policy_updated by m-1", got)
	}

	broken := domain.DefaultAuthPolicy()
	broken.TrustedCIDRs = []string{"not-a-network"}
	var ve domain.ValidationError
	if _, err := f.svc.UpdatePolicy(ctx, owner, broken); !errors.As(err, &ve) {
		t.Fatalf("invalid policy: got %v, want ValidationError", err)
	}
}

// SetPassword backs invite acceptance: the new password signs in, the old one
// stops working, and a short password is refused without touching the store.
func TestSetPassword(t *testing.T) {
	ctx := context.Background()
	f := newAuthFixture(t)

	if err := f.svc.SetPassword(ctx, "m-1", "short"); err == nil {
		t.Fatal("SetPassword accepted a 5-character password")
	}
	if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("alex@example.com", infra.DemoPassword)); err != nil {
		t.Fatalf("old password stopped working after a refused change: %v", err)
	}

	if err := f.svc.SetPassword(ctx, "m-1", "correct-horse-battery"); err != nil {
		t.Fatalf("SetPassword: %v", err)
	}
	if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("alex@example.com", "correct-horse-battery")); err != nil {
		t.Fatalf("sign in with the new password: %v", err)
	}
	if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("alex@example.com", infra.DemoPassword)); err == nil {
		t.Fatal("old password still signs in")
	}
}
