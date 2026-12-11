package app_test

import (
	"context"
	"errors"
	"fmt"
	"sync"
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

// spyHasher behaves like plainHasher but records every Verify call, so a test
// can prove the dummy hash was verified even when the member is unknown.
type spyHasher struct {
	plainHasher
	verified []string
}

func (h *spyHasher) Verify(hash, password string) bool {
	h.verified = append(h.verified, hash)
	return h.plainHasher.Verify(hash, password)
}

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
	badges      *infra.MemoryBadgeStore
	devices     *infra.MemoryKioskDeviceStore
	audit       *infra.MemoryAuditLog
}

func newAuthFixture(t *testing.T) *authFixture {
	return newAuthFixtureOpts(t, plainHasher{}, nil)
}

func newAuthFixtureOpts(t *testing.T, hasher app.PasswordHasher, limiter *app.SignInLimiter) *authFixture {
	t.Helper()
	ctx := context.Background()
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	members := infra.NewMemoryMemberRepository(infra.DemoMembers(now)...)
	credentials := infra.NewMemoryCredentialStore()
	for _, m := range infra.DemoMembers(now) {
		hash, err := hasher.Hash(infra.DemoPassword)
		if err != nil {
			t.Fatal(err)
		}
		if err := credentials.SetPasswordHash(ctx, m.ID, hash); err != nil {
			t.Fatal(err)
		}
	}
	sessions := infra.NewMemorySessionStore()
	policies := infra.NewMemoryPolicyStore()
	badges := infra.NewMemoryBadgeStore(infra.DemoOrg)
	devices := infra.NewMemoryKioskDeviceStore()
	audit := &infra.MemoryAuditLog{}
	clock := &fakeClock{now: now}
	svc := app.NewAuthService(app.AuthDeps{
		Members: members, Credentials: credentials, Sessions: sessions, Policies: policies,
		Badges: badges, Devices: devices,
		Audit: audit, Tx: app.NoTx{}, Hasher: hasher, Tokens: &fixedTokens{},
		Clock: clock, NewID: func() domain.MemberID { return "m-audit" }, Org: infra.DemoOrg,
		Limiter: limiter,
	})
	return &authFixture{
		svc: svc, clock: clock, members: members, credentials: credentials,
		sessions: sessions, policies: policies, badges: badges, devices: devices, audit: audit,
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
		if len(methods) != 3 || methods[0] != domain.AuthMethodPassword {
			t.Fatalf("MethodsFor(%q) = %v, want password and both badge readers", email, methods)
		}
	}
}

func TestBadgeAndKioskUseCases(t *testing.T) {
	ctx := context.Background()

	issue := func(t *testing.T, f *authFixture, member domain.MemberID) (string, string) {
		t.Helper()
		owner := principalFor(t, f.members, "m-1")
		badge, err := f.svc.IssueBadge(ctx, owner, member, "1234")
		if err != nil {
			t.Fatalf("IssueBadge: %v", err)
		}
		device, err := f.svc.RegisterKioskDevice(ctx, owner, "Line 1 tablet")
		if err != nil {
			t.Fatalf("RegisterKioskDevice: %v", err)
		}
		return badge.Code, device.Token
	}
	badgeIn := func(method, code, pin, kiosk string) app.SignInInput {
		return app.SignInInput{Method: method, BadgeCode: code, PIN: pin, KioskDevice: kiosk}
	}

	t.Run("qr badge and PIN", func(t *testing.T) {
		f := newAuthFixture(t)
		code, kiosk := issue(t, f, "m-3")
		token, session, member, err := f.svc.SignIn(ctx, badgeIn("badge_qr", code, "1234", kiosk))
		if err != nil || token == "" || member.ID != "m-3" || session.Method != domain.AuthMethodBadgeQR {
			t.Fatalf("badge sign-in = %q %+v %+v %v", token, session, member, err)
		}
		if !session.ExpiresAt.Equal(f.clock.now.Add(domain.DefaultSessionTTLMinutes * time.Minute)) {
			t.Fatalf("badge session expires at %v", session.ExpiresAt)
		}
	})

	t.Run("wrong PIN", func(t *testing.T) {
		f := newAuthFixture(t)
		code, kiosk := issue(t, f, "m-3")
		if _, _, _, err := f.svc.SignIn(ctx, badgeIn("badge_qr", code, "9999", kiosk)); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("got %v, want ErrSignInFailed", err)
		}
	})

	t.Run("lockout after five and unlock after 15 minutes", func(t *testing.T) {
		f := newAuthFixture(t)
		code, kiosk := issue(t, f, "m-3")
		for i := 0; i < domain.MaxPinFailures; i++ {
			if _, _, _, err := f.svc.SignIn(ctx, badgeIn("badge_qr", code, "9999", kiosk)); !errors.Is(err, app.ErrSignInFailed) {
				t.Fatalf("failure %d: got %v", i+1, err)
			}
		}
		// Even the right PIN is refused while locked.
		if _, _, _, err := f.svc.SignIn(ctx, badgeIn("badge_qr", code, "1234", kiosk)); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("while locked: got %v, want ErrSignInFailed", err)
		}
		f.clock.now = f.clock.now.Add(domain.PinLockDuration)
		if _, _, _, err := f.svc.SignIn(ctx, badgeIn("badge_qr", code, "1234", kiosk)); err != nil {
			t.Fatalf("after the lock: %v", err)
		}
	})

	t.Run("concurrent wrong PINs lock once", func(t *testing.T) {
		f := newAuthFixture(t)
		code, kiosk := issue(t, f, "m-3")

		const parallel = 16
		var wg sync.WaitGroup
		for i := 0; i < parallel; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, _, _, err := f.svc.SignIn(ctx, badgeIn("badge_qr", code, "9999", kiosk)); !errors.Is(err, app.ErrSignInFailed) {
					t.Errorf("racing wrong PIN: got %v, want ErrSignInFailed", err)
				}
			}()
		}
		wg.Wait()

		badge, err := f.badges.GetByMember(ctx, infra.DemoOrg, "m-3")
		if err != nil {
			t.Fatal(err)
		}
		if !badge.Locked(f.clock.now) {
			t.Fatal("parallel wrong PINs did not lock the badge")
		}
		if badge.FailedAttempts > domain.MaxPinFailures {
			t.Errorf("FailedAttempts = %d, want at most %d", badge.FailedAttempts, domain.MaxPinFailures)
		}
		if _, _, _, err := f.svc.SignIn(ctx, badgeIn("badge_qr", code, "1234", kiosk)); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("correct PIN while locked: got %v, want ErrSignInFailed", err)
		}

		locked := 0
		for _, entry := range f.audit.Entries {
			if entry.Action == domain.AuditBadgeLocked {
				locked++
			}
		}
		if locked != 1 {
			t.Fatalf("lockout audited %d times, want once", locked)
		}
	})

	t.Run("NFC normalisation", func(t *testing.T) {
		f := newAuthFixture(t)
		_, kiosk := issue(t, f, "m-3")
		owner := principalFor(t, f.members, "m-1")
		if _, err := f.svc.SetBadgeNFC(ctx, owner, "m-3", "04:A1:B2:C3:D4"); err != nil {
			t.Fatalf("SetBadgeNFC: %v", err)
		}
		in := app.SignInInput{Method: "badge_nfc", NFCUID: "04:a1:b2:c3:d4", PIN: "1234", KioskDevice: kiosk}
		if _, _, member, err := f.svc.SignIn(ctx, in); err != nil || member.ID != "m-3" {
			t.Fatalf("NFC sign-in = %+v, %v", member, err)
		}
		if _, err := f.svc.IssueBadge(ctx, owner, "m-4", "1234"); err != nil {
			t.Fatal(err)
		}
		var ve domain.ValidationError
		if _, err := f.svc.SetBadgeNFC(ctx, owner, "m-4", "04A1B2C3D4"); !errors.As(err, &ve) || ve.Field != "uid" {
			t.Fatalf("reusing a tag: got %v, want ValidationError{uid}", err)
		}
	})

	t.Run("missing kiosk", func(t *testing.T) {
		f := newAuthFixture(t)
		code, _ := issue(t, f, "m-3")
		if _, _, _, err := f.svc.SignIn(ctx, badgeIn("badge_qr", code, "1234", "")); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("got %v, want ErrSignInFailed", err)
		}
	})

	t.Run("invalid kiosk", func(t *testing.T) {
		f := newAuthFixture(t)
		code, _ := issue(t, f, "m-3")
		if _, _, _, err := f.svc.SignIn(ctx, badgeIn("badge_qr", code, "1234", "not-a-token")); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("got %v, want ErrSignInFailed", err)
		}
	})

	t.Run("revoked kiosk", func(t *testing.T) {
		f := newAuthFixture(t)
		code, kiosk := issue(t, f, "m-3")
		owner := principalFor(t, f.members, "m-1")
		devices, err := f.svc.ListKioskDevices(ctx, owner)
		if err != nil || len(devices) != 1 {
			t.Fatalf("ListKioskDevices = %+v, %v", devices, err)
		}
		if _, err := f.svc.RevokeKioskDevice(ctx, owner, devices[0].ID); err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := f.svc.SignIn(ctx, badgeIn("badge_qr", code, "1234", kiosk)); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("got %v, want ErrSignInFailed", err)
		}
	})

	t.Run("revoked badge", func(t *testing.T) {
		f := newAuthFixture(t)
		code, kiosk := issue(t, f, "m-3")
		owner := principalFor(t, f.members, "m-1")
		if _, err := f.svc.RevokeBadge(ctx, owner, "m-3"); err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := f.svc.SignIn(ctx, badgeIn("badge_qr", code, "1234", kiosk)); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("got %v, want ErrSignInFailed", err)
		}
	})

	t.Run("method disabled for role", func(t *testing.T) {
		f := newAuthFixture(t)
		code, kiosk := issue(t, f, "m-3")
		owner := principalFor(t, f.members, "m-1")
		policy, err := f.svc.GetPolicy(ctx, owner)
		if err != nil {
			t.Fatal(err)
		}
		policy.Methods[domain.RoleEmployee] = []domain.AuthMethod{domain.AuthMethodPassword}
		if _, err := f.svc.UpdatePolicy(ctx, owner, policy); err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := f.svc.SignIn(ctx, badgeIn("badge_qr", code, "1234", kiosk)); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("got %v, want ErrSignInFailed", err)
		}
	})

	t.Run("rotation invalidates the old code", func(t *testing.T) {
		f := newAuthFixture(t)
		oldCode, kiosk := issue(t, f, "m-3")
		owner := principalFor(t, f.members, "m-1")
		rotated, err := f.svc.IssueBadge(ctx, owner, "m-3", "4321")
		if err != nil {
			t.Fatal(err)
		}
		if rotated.Code == oldCode {
			t.Fatal("rotation reused the old code")
		}
		if _, _, _, err := f.svc.SignIn(ctx, badgeIn("badge_qr", oldCode, "1234", kiosk)); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("old code: got %v, want ErrSignInFailed", err)
		}
		if _, _, member, err := f.svc.SignIn(ctx, badgeIn("badge_qr", rotated.Code, "4321", kiosk)); err != nil || member.ID != "m-3" {
			t.Fatalf("new code = %+v, %v", member, err)
		}
	})

	t.Run("badge management permissions", func(t *testing.T) {
		f := newAuthFixture(t)
		supervisor := principalFor(t, f.members, "m-2")
		if _, err := f.svc.IssueBadge(ctx, supervisor, "m-3", "1234"); !errors.Is(err, domain.ErrForbidden) {
			t.Fatalf("supervisor issues badge: got %v", err)
		}
		owner := principalFor(t, f.members, "m-1")
		var ve domain.ValidationError
		if _, err := f.svc.IssueBadge(ctx, owner, "m-3", "12"); !errors.As(err, &ve) {
			t.Fatalf("short PIN: got %v", err)
		}
		if _, err := f.svc.RegisterKioskDevice(ctx, supervisor, "Tablet"); !errors.Is(err, domain.ErrForbidden) {
			t.Fatalf("supervisor registers kiosk: got %v", err)
		}
		if _, err := f.svc.RevokeBadge(ctx, owner, "m-3"); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("revoking a badge that was never issued: got %v", err)
		}
	})

	t.Run("only the owner manages the owner's badge", func(t *testing.T) {
		f := newAuthFixture(t)
		owner := principalFor(t, f.members, "m-1")
		hr := principalFor(t, f.members, "m-4")

		// An HR admin must not mint (or rotate) the owner's badge, whatever PIN
		// they would choose: that would let them sign in as the owner.
		if _, err := f.svc.IssueBadge(ctx, hr, "m-1", "1234"); !errors.Is(err, domain.ErrForbidden) {
			t.Fatalf("HR admin issues the owner's badge: got %v", err)
		}
		if _, err := f.svc.IssueBadge(ctx, owner, "m-1", "1234"); err != nil {
			t.Fatalf("owner issues their own badge: %v", err)
		}
		if _, err := f.svc.SetBadgeNFC(ctx, hr, "m-1", "04:A1:B2:C3:D4"); !errors.Is(err, domain.ErrForbidden) {
			t.Fatalf("HR admin sets the owner's NFC tag: got %v", err)
		}
		// Owners can still manage their own tag.
		if _, err := f.svc.SetBadgeNFC(ctx, owner, "m-1", "04:A1:B2:C3:D4"); err != nil {
			t.Fatalf("owner sets their own NFC tag: %v", err)
		}
		if _, err := f.svc.RevokeBadge(ctx, hr, "m-1"); !errors.Is(err, domain.ErrForbidden) {
			t.Fatalf("HR admin revokes the owner's badge: got %v", err)
		}
		if _, err := f.svc.RevokeBadge(ctx, owner, "m-1"); err != nil {
			t.Fatalf("owner revokes their own badge: %v", err)
		}

		// Non-owner badges stay within an HR admin's remit.
		if _, err := f.svc.IssueBadge(ctx, hr, "m-3", "1234"); err != nil {
			t.Fatalf("HR admin issues an employee badge: %v", err)
		}
		if _, err := f.svc.SetBadgeNFC(ctx, hr, "m-3", "04:11:22:33:44"); err != nil {
			t.Fatalf("HR admin sets an employee NFC tag: %v", err)
		}
		if _, err := f.svc.RevokeBadge(ctx, hr, "m-3"); err != nil {
			t.Fatalf("HR admin revokes an employee badge: %v", err)
		}
	})
}

func TestKioskDeviceByToken(t *testing.T) {
	ctx := context.Background()
	f := newAuthFixture(t)
	owner := principalFor(t, f.members, "m-1")

	issued, err := f.svc.RegisterKioskDevice(ctx, owner, "Line 1 tablet")
	if err != nil {
		t.Fatalf("RegisterKioskDevice: %v", err)
	}
	device, err := f.svc.KioskDeviceByToken(ctx, issued.Token)
	if err != nil || device.ID != issued.Device.ID || device.Name != "Line 1 tablet" {
		t.Fatalf("KioskDeviceByToken = %+v, %v", device, err)
	}
	if _, err := f.svc.KioskDeviceByToken(ctx, "not-a-token"); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("unknown token: got %v", err)
	}
	if _, err := f.svc.RevokeKioskDevice(ctx, owner, issued.Device.ID); err != nil {
		t.Fatalf("RevokeKioskDevice: %v", err)
	}
	if _, err := f.svc.KioskDeviceByToken(ctx, issued.Token); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("revoked token: got %v", err)
	}
}

func TestBadgeAndKioskAreAudited(t *testing.T) {
	ctx := context.Background()
	f := newAuthFixture(t)
	owner := principalFor(t, f.members, "m-1")

	if _, err := f.svc.IssueBadge(ctx, owner, "m-3", "1234"); err != nil {
		t.Fatal(err)
	}
	device, err := f.svc.RegisterKioskDevice(ctx, owner, "Line 1 tablet")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.RevokeBadge(ctx, owner, "m-3"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.RevokeKioskDevice(ctx, owner, device.Device.ID); err != nil {
		t.Fatal(err)
	}

	seen := map[domain.AuditAction]bool{}
	for _, e := range f.audit.Entries {
		seen[e.Action] = true
	}
	for _, want := range []domain.AuditAction{
		domain.AuditBadgeIssued, domain.AuditBadgeRevoked,
		domain.AuditKioskDeviceRegistered, domain.AuditKioskDeviceRevoked,
	} {
		if !seen[want] {
			t.Errorf("audit missing %s: %+v", want, f.audit.Entries)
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

	policy.Methods[domain.RoleSupervisor] = append(policy.Methods[domain.RoleSupervisor], domain.AuthMethodBadgeQR)
	if _, err := f.svc.UpdatePolicy(ctx, employee, policy); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("employee updates policy: got %v, want ErrForbidden", err)
	}
	updated, err := f.svc.UpdatePolicy(ctx, owner, policy)
	if err != nil || !updated.Allowed(domain.RoleSupervisor, domain.AuthMethodBadgeQR) {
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

// A credential change must end every session the member already holds: a token
// issued under the old password must not keep authenticating. Other members'
// sessions are unaffected, and a refused change revokes nothing.
func TestSetPasswordRevokesExistingSessions(t *testing.T) {
	ctx := context.Background()
	f := newAuthFixture(t)
	auth := infra.NewSessionAuthenticator(f.sessions, f.members, infra.DemoOrg, f.clock)

	signIn := func(email, password string) string {
		t.Helper()
		token, _, _, err := f.svc.SignIn(ctx, passwordSignIn(email, password))
		if err != nil {
			t.Fatalf("SignIn %s: %v", email, err)
		}
		return token
	}
	mustAuth := func(token string, want domain.MemberID) {
		t.Helper()
		p, err := auth.Authenticate(ctx, token)
		if err != nil || p.MemberID != want {
			t.Fatalf("Authenticate = %+v, %v; want %s", p, err, want)
		}
	}
	mustReject := func(token string) {
		t.Helper()
		if _, err := auth.Authenticate(ctx, token); !errors.Is(err, app.ErrUnauthenticated) {
			t.Fatalf("Authenticate: got %v, want ErrUnauthenticated", err)
		}
	}

	alexToken1 := signIn("alex@example.com", infra.DemoPassword)
	alexToken2 := signIn("alex@example.com", infra.DemoPassword)
	samToken := signIn("sam@example.com", infra.DemoPassword)

	// A refused change revokes nothing.
	if err := f.svc.SetPassword(ctx, "m-1", "short"); err == nil {
		t.Fatal("SetPassword accepted a 5-character password")
	}
	mustAuth(alexToken1, "m-1")

	if err := f.svc.SetPassword(ctx, "m-1", "correct-horse-battery"); err != nil {
		t.Fatalf("SetPassword: %v", err)
	}
	mustReject(alexToken1)
	mustReject(alexToken2)
	mustAuth(samToken, "m-3")

	// A session started with the new password authenticates.
	mustAuth(signIn("alex@example.com", "correct-horse-battery"), "m-1")
}

// Revoking a badge must end every session the member already holds, however
// they signed in. Other members' sessions are unaffected.
func TestRevokeBadgeRevokesExistingSessions(t *testing.T) {
	ctx := context.Background()
	f := newAuthFixture(t)
	auth := infra.NewSessionAuthenticator(f.sessions, f.members, infra.DemoOrg, f.clock)
	owner := principalFor(t, f.members, "m-1")

	badge, err := f.svc.IssueBadge(ctx, owner, "m-3", "1234")
	if err != nil {
		t.Fatalf("IssueBadge: %v", err)
	}
	device, err := f.svc.RegisterKioskDevice(ctx, owner, "Line 1 tablet")
	if err != nil {
		t.Fatalf("RegisterKioskDevice: %v", err)
	}
	badgeToken, _, member, err := f.svc.SignIn(ctx, app.SignInInput{
		Method: "badge_qr", BadgeCode: badge.Code, PIN: "1234", KioskDevice: device.Token,
	})
	if err != nil || member.ID != "m-3" {
		t.Fatalf("badge SignIn = %+v, %v; want m-3", member, err)
	}
	passwordToken, _, _, err := f.svc.SignIn(ctx, passwordSignIn("sam@example.com", infra.DemoPassword))
	if err != nil {
		t.Fatalf("password SignIn: %v", err)
	}
	alexToken, _, _, err := f.svc.SignIn(ctx, passwordSignIn("alex@example.com", infra.DemoPassword))
	if err != nil {
		t.Fatalf("SignIn alex@example.com: %v", err)
	}
	for _, token := range []string{badgeToken, passwordToken, alexToken} {
		if _, err := auth.Authenticate(ctx, token); err != nil {
			t.Fatalf("pre-existing session does not authenticate: %v", err)
		}
	}

	if _, err := f.svc.RevokeBadge(ctx, owner, "m-3"); err != nil {
		t.Fatalf("RevokeBadge: %v", err)
	}
	for _, token := range []string{badgeToken, passwordToken} {
		if _, err := auth.Authenticate(ctx, token); !errors.Is(err, app.ErrUnauthenticated) {
			t.Fatalf("session after RevokeBadge: got %v, want ErrUnauthenticated", err)
		}
	}
	if p, err := auth.Authenticate(ctx, alexToken); err != nil || p.MemberID != "m-1" {
		t.Fatalf("other member's session: got %+v, %v; want m-1", p, err)
	}
}

// An unknown email must pay the same bcrypt cost as a known one with a wrong
// password, so the response time cannot reveal whether the email exists. The
// spy hasher proves Verify ran against the dummy hash.
func TestSignInUnknownEmailVerifiesDummyHash(t *testing.T) {
	ctx := context.Background()
	hasher := &spyHasher{}
	f := newAuthFixtureOpts(t, hasher, nil)

	if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("nobody@example.com", infra.DemoPassword)); !errors.Is(err, app.ErrSignInFailed) {
		t.Fatalf("got %v, want ErrSignInFailed", err)
	}
	// The unknown email has no stored hash to verify, so the only Verify call is
	// the dummy hash that keeps the timing indistinguishable.
	if len(hasher.verified) != 1 {
		t.Fatalf("Verify called %d times, want 1 (the dummy hash)", len(hasher.verified))
	}
}

// A member with no stored credential must also verify the dummy hash, so a
// missing hash is indistinguishable from a wrong one.
func TestSignInMissingCredentialVerifiesDummyHash(t *testing.T) {
	ctx := context.Background()
	hasher := &spyHasher{}
	f := newAuthFixtureOpts(t, hasher, nil)
	if err := f.members.Save(ctx, domain.Member{
		ID: "m-nopass", OrgID: infra.DemoOrg, Name: "No Password",
		Email: "nopass@example.com", Role: domain.RoleOwner, Status: domain.StatusActive,
	}); err != nil {
		t.Fatal(err)
	}

	if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("nopass@example.com", "whatever")); !errors.Is(err, app.ErrSignInFailed) {
		t.Fatalf("got %v, want ErrSignInFailed", err)
	}
	if len(hasher.verified) != 1 {
		t.Fatalf("Verify called %d times, want 1 (the dummy hash)", len(hasher.verified))
	}
}

// Ten failed attempts from one IP+email exhaust the budget; the eleventh is
// refused with a RateLimitedError before any lookup, while a different email is
// unaffected.
func TestSignInRateLimitsPerIPAndEmail(t *testing.T) {
	ctx := context.Background()
	clock := &fakeClock{now: time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)}
	limiter := app.NewSignInLimiter(clock, 10, 5*time.Minute)
	f := newAuthFixtureOpts(t, plainHasher{}, limiter)

	for i := 0; i < 10; i++ {
		if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("alex@example.com", "wrong")); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("attempt %d: got %v, want ErrSignInFailed", i+1, err)
		}
	}

	_, _, _, err := f.svc.SignIn(ctx, passwordSignIn("alex@example.com", infra.DemoPassword))
	var rl app.RateLimitedError
	if !errors.As(err, &rl) {
		t.Fatalf("11th attempt: got %v, want RateLimitedError", err)
	}
	if rl.RetryAfter <= 0 || rl.RetryAfter > 5*time.Minute {
		t.Fatalf("RetryAfter = %v, want within (0, 5m]", rl.RetryAfter)
	}

	if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn("sam@example.com", infra.DemoPassword)); err != nil {
		t.Fatalf("a different email should not be limited: %v", err)
	}
}

// The failure audit write is capped per window: past the cap the refusal still
// happens but no further auth.sign_in_failed rows are written.
func TestSignInFailureAuditIsCapped(t *testing.T) {
	ctx := context.Background()
	f := newAuthFixture(t)

	// 200 distinct emails → 200 distinct IP+email keys, so the per-key limiter
	// never trips; only the global audit budget caps the writes.
	for i := 0; i < 200; i++ {
		email := fmt.Sprintf("nobody-%d@example.com", i)
		if _, _, _, err := f.svc.SignIn(ctx, passwordSignIn(email, "wrong")); !errors.Is(err, app.ErrSignInFailed) {
			t.Fatalf("attempt %d: got %v, want ErrSignInFailed", i, err)
		}
	}

	failed := 0
	for _, e := range f.audit.Entries {
		if e.Action == domain.AuditSignInFailed {
			failed++
		}
	}
	// failureAuditMax in rate_limit.go is 100.
	if failed != 100 {
		t.Fatalf("wrote %d failure audit rows, want the cap 100", failed)
	}
}
