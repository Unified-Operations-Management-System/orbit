package infra_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/db"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/infra"
)

func sessionFor(member domain.MemberID, token string, now time.Time) domain.Session {
	return domain.Session{
		ID: domain.SessionID("s-" + token), TokenHash: domain.HashToken(token), MemberID: member,
		Method: domain.AuthMethodPassword, CreatedAt: now, ExpiresAt: now.Add(time.Hour),
	}
}

func TestSessionAuthenticator(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	members := infra.NewMemoryMemberRepository(infra.DemoMembers(now)...)
	sessions := infra.NewMemorySessionStore()
	clock := &clockStub{now: now}
	auth := infra.NewSessionAuthenticator(sessions, members, infra.DemoOrg, clock)

	if err := sessions.Create(ctx, sessionFor("m-1", "live-token", now)); err != nil {
		t.Fatal(err)
	}
	p, err := auth.Authenticate(ctx, "live-token")
	if err != nil || p.MemberID != "m-1" || p.Role != domain.RoleOwner {
		t.Fatalf("Authenticate = %+v, %v; want the owner", p, err)
	}

	for _, token := range []string{"", "unknown-token"} {
		if _, err := auth.Authenticate(ctx, token); !errors.Is(err, app.ErrUnauthenticated) {
			t.Errorf("token %q: got %v, want ErrUnauthenticated", token, err)
		}
	}

	revoked := sessionFor("m-2", "revoked-token", now)
	revoked.Revoke(now)
	if err := sessions.Create(ctx, revoked); err != nil {
		t.Fatal(err)
	}
	if _, err := auth.Authenticate(ctx, "revoked-token"); !errors.Is(err, app.ErrUnauthenticated) {
		t.Fatalf("revoked session: got %v, want ErrUnauthenticated", err)
	}

	expired := sessionFor("m-2", "expired-token", now)
	expired.ExpiresAt = now
	if err := sessions.Create(ctx, expired); err != nil {
		t.Fatal(err)
	}
	if _, err := auth.Authenticate(ctx, "expired-token"); !errors.Is(err, app.ErrUnauthenticated) {
		t.Fatalf("expired session: got %v, want ErrUnauthenticated", err)
	}

	// Taylor is seeded Deactivated; a session for them must not authenticate.
	if err := sessions.Create(ctx, sessionFor("m-6", "inactive-token", now)); err != nil {
		t.Fatal(err)
	}
	if _, err := auth.Authenticate(ctx, "inactive-token"); !errors.Is(err, app.ErrUnauthenticated) {
		t.Fatalf("deactivated member: got %v, want ErrUnauthenticated", err)
	}
}

func TestChainAuthenticator(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	members := infra.NewMemoryMemberRepository(infra.DemoMembers(now)...)
	sessions := infra.NewMemorySessionStore()
	if err := sessions.Create(ctx, sessionFor("m-3", "session-token", now)); err != nil {
		t.Fatal(err)
	}
	sessionAuth := infra.NewSessionAuthenticator(sessions, members, infra.DemoOrg, &clockStub{now: now})
	devAuth := infra.NewDevAuthenticator(members, infra.DemoOrg)
	chain := infra.NewChainAuthenticator(sessionAuth, devAuth)

	cases := []struct {
		token  string
		wantID domain.MemberID
	}{
		{"session-token", "m-3"},
		{"dev:owner", "m-1"},
	}
	for _, tc := range cases {
		p, err := chain.Authenticate(ctx, tc.token)
		if err != nil || p.MemberID != tc.wantID {
			t.Errorf("%q: got %+v, %v; want %s", tc.token, p, err, tc.wantID)
		}
	}
	if _, err := chain.Authenticate(ctx, "nonsense"); !errors.Is(err, app.ErrUnauthenticated) {
		t.Fatalf("unknown token: got %v, want ErrUnauthenticated", err)
	}
}

// Both stores must behave the same; this suite runs against memory and SQLite.
func TestAuthStores(t *testing.T) {
	stores := map[string]func(t *testing.T) (domain.CredentialStore, domain.SessionStore, domain.PolicyStore){
		"memory": func(t *testing.T) (domain.CredentialStore, domain.SessionStore, domain.PolicyStore) {
			return infra.NewMemoryCredentialStore(), infra.NewMemorySessionStore(), infra.NewMemoryPolicyStore()
		},
		"sqlite": func(t *testing.T) (domain.CredentialStore, domain.SessionStore, domain.PolicyStore) {
			conn, err := db.Open(context.Background(), ":memory:")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { conn.Close() })
			if err := db.Setup(context.Background(), conn, db.Dev, oam.Schema); err != nil {
				t.Fatal(err)
			}
			return infra.NewSQLiteCredentialStore(conn), infra.NewSQLiteSessionStore(conn), infra.NewSQLitePolicyStore(conn)
		},
	}
	for name, newStores := range stores {
		t.Run(name, func(t *testing.T) { authStoreContract(t, newStores) })
	}
}

func authStoreContract(t *testing.T, newStores func(*testing.T) (domain.CredentialStore, domain.SessionStore, domain.PolicyStore)) {
	ctx := context.Background()
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	credentials, sessions, policies := newStores(t)

	if _, err := credentials.GetPasswordHash(ctx, "m-missing"); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("missing credential: got %v, want ErrNotFound", err)
	}
	if err := credentials.SetPasswordHash(ctx, "m-2", "hash-1"); err != nil {
		t.Fatal(err)
	}
	if err := credentials.SetPasswordHash(ctx, "m-2", "hash-2"); err != nil {
		t.Fatal(err)
	}
	if hash, err := credentials.GetPasswordHash(ctx, "m-2"); err != nil || hash != "hash-2" {
		t.Fatalf("GetPasswordHash = %q, %v; want hash-2", hash, err)
	}

	session := sessionFor("m-2", "token", now)
	if err := sessions.Create(ctx, session); err != nil {
		t.Fatal(err)
	}
	got, err := sessions.GetByTokenHash(ctx, domain.HashToken("token"))
	if err != nil || got.ID != session.ID || !got.CreatedAt.Equal(now) {
		t.Fatalf("GetByTokenHash = %+v, %v", got, err)
	}
	if _, err := sessions.GetByTokenHash(ctx, domain.HashToken("other")); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("unknown token hash: got %v, want ErrNotFound", err)
	}
	if err := sessions.Revoke(ctx, session.ID, now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	got, err = sessions.GetByTokenHash(ctx, domain.HashToken("token"))
	if err != nil || !got.RevokedAt.Equal(now.Add(time.Minute)) {
		t.Fatalf("revoked session = %+v, %v", got, err)
	}

	// RevokeByMember ends every live session of one member, keeps the first
	// revocation time of sessions already ended, leaves other members alone,
	// and is a no-op for an unknown member.
	for _, s := range []domain.Session{
		sessionFor("m-2", "member-token-a", now),
		sessionFor("m-2", "member-token-b", now),
		sessionFor("m-3", "other-token", now),
	} {
		if err := sessions.Create(ctx, s); err != nil {
			t.Fatal(err)
		}
	}
	if err := sessions.RevokeByMember(ctx, "m-missing", now.Add(2*time.Minute)); err != nil {
		t.Fatalf("RevokeByMember for unknown member: %v", err)
	}
	if err := sessions.RevokeByMember(ctx, "m-2", now.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	revokedAt := func(token string) time.Time {
		t.Helper()
		got, err := sessions.GetByTokenHash(ctx, domain.HashToken(token))
		if err != nil {
			t.Fatalf("GetByTokenHash %s: %v", token, err)
		}
		return got.RevokedAt
	}
	for _, token := range []string{"member-token-a", "member-token-b"} {
		if got := revokedAt(token); !got.Equal(now.Add(2 * time.Minute)) {
			t.Fatalf("%s revoked at %v, want %v", token, got, now.Add(2*time.Minute))
		}
	}
	if got := revokedAt("token"); !got.Equal(now.Add(time.Minute)) {
		t.Fatalf("already-revoked session changed to %v, want first revocation %v", got, now.Add(time.Minute))
	}
	if got := revokedAt("other-token"); !got.IsZero() {
		t.Fatalf("other member's session revoked at %v, want live", got)
	}

	if policy, err := policies.Get(ctx, infra.DemoOrg); err != nil || !policy.Allowed(domain.RoleOwner, domain.AuthMethodPassword) {
		t.Fatalf("default policy = %+v, %v", policy, err)
	}
	edited := domain.DefaultAuthPolicy()
	edited.Methods[domain.RoleEmployee] = []domain.AuthMethod{domain.AuthMethodBadgeQR}
	edited.TrustedCIDRs = []string{"10.0.0.0/8"}
	edited.Geofence = &domain.Geofence{Lat: 43.2557, Lng: -79.8711, RadiusM: 250}
	if err := policies.Put(ctx, infra.DemoOrg, edited); err != nil {
		t.Fatal(err)
	}
	policy, err := policies.Get(ctx, infra.DemoOrg)
	if err != nil {
		t.Fatal(err)
	}
	if policy.Allowed(domain.RoleEmployee, domain.AuthMethodPassword) || !policy.Allowed(domain.RoleEmployee, domain.AuthMethodBadgeQR) {
		t.Fatalf("edited policy not stored: %+v", policy.Methods)
	}
	if policy.Geofence == nil || policy.Geofence.RadiusM != 250 || len(policy.TrustedCIDRs) != 1 {
		t.Fatalf("site settings not stored: %+v", policy)
	}
}

// The dev seed must let every demo member sign in with the documented password.
func TestDevSeedCredentials(t *testing.T) {
	ctx := context.Background()
	conn, err := db.Open(ctx, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := db.Setup(ctx, conn, db.Dev, oam.Schema); err != nil {
		t.Fatal(err)
	}
	credentials := infra.NewSQLiteCredentialStore(conn)
	hasher := infra.NewBcryptHasher(infra.BcryptCost)
	for _, id := range []domain.MemberID{"m-1", "m-2", "m-3", "m-4", "m-5", "m-6"} {
		hash, err := credentials.GetPasswordHash(ctx, id)
		if err != nil {
			t.Fatalf("%s: %v", id, err)
		}
		if !hasher.Verify(hash, infra.DemoPassword) {
			t.Fatalf("%s cannot sign in with the demo password", id)
		}
	}
}

type clockStub struct{ now time.Time }

func (c *clockStub) Now() time.Time { return c.now }

// Both stores must behave the same; this suite runs against memory and SQLite.
func TestBadgeAndKioskStores(t *testing.T) {
	stores := map[string]func(t *testing.T) (domain.BadgeStore, domain.KioskDeviceStore){
		"memory": func(t *testing.T) (domain.BadgeStore, domain.KioskDeviceStore) {
			return infra.NewMemoryBadgeStore(infra.DemoOrg), infra.NewMemoryKioskDeviceStore()
		},
		"sqlite": func(t *testing.T) (domain.BadgeStore, domain.KioskDeviceStore) {
			conn, err := db.Open(context.Background(), ":memory:")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { conn.Close() })
			if err := db.Setup(context.Background(), conn, db.Dev, oam.Schema); err != nil {
				t.Fatal(err)
			}
			return infra.NewSQLiteBadgeStore(conn), infra.NewSQLiteKioskDeviceStore(conn)
		},
	}
	for name, newStores := range stores {
		t.Run(name, func(t *testing.T) { badgeStoreContract(t, newStores) })
	}
}

func badgeStoreContract(t *testing.T, newStores func(*testing.T) (domain.BadgeStore, domain.KioskDeviceStore)) {
	ctx := context.Background()
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	badges, devices := newStores(t)

	badge := domain.Badge{
		ID: "b-1", MemberID: "m-6", SecretHash: domain.HashSecret("badge-one"),
		NFCUIDHash: domain.HashSecret("04A1B2"), PINHash: "pin", CreatedAt: now,
	}
	if err := badges.Save(ctx, badge); err != nil {
		t.Fatal(err)
	}
	got, err := badges.GetByMember(ctx, infra.DemoOrg, "m-6")
	if err != nil || got.SecretHash != badge.SecretHash || !got.CreatedAt.Equal(now) {
		t.Fatalf("GetByMember = %+v, %v", got, err)
	}
	if got, err := badges.GetBySecretHash(ctx, infra.DemoOrg, badge.SecretHash); err != nil || got.ID != "b-1" {
		t.Fatalf("GetBySecretHash = %+v, %v", got, err)
	}
	if got, err := badges.GetByNFCUIDHash(ctx, infra.DemoOrg, badge.NFCUIDHash); err != nil || got.ID != "b-1" {
		t.Fatalf("GetByNFCUIDHash = %+v, %v", got, err)
	}
	if _, err := badges.GetByMember(ctx, "other-org", "m-6"); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("other org: got %v, want ErrNotFound", err)
	}

	// Rotation replaces the member's badge: the old secret stops working.
	rotated := badge
	rotated.ID, rotated.SecretHash, rotated.NFCUIDHash = "b-2", domain.HashSecret("badge-two"), ""
	rotated.FailedAttempts, rotated.LockedUntil = 2, now.Add(time.Minute)
	if err := badges.Save(ctx, rotated); err != nil {
		t.Fatal(err)
	}
	if _, err := badges.GetBySecretHash(ctx, infra.DemoOrg, badge.SecretHash); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("old secret after rotation: got %v, want ErrNotFound", err)
	}
	got, err = badges.GetByMember(ctx, infra.DemoOrg, "m-6")
	if err != nil || got.ID != "b-2" || got.NFCUIDHash != "" || got.FailedAttempts != 2 || !got.LockedUntil.Equal(now.Add(time.Minute)) {
		t.Fatalf("rotated badge = %+v, %v", got, err)
	}

	device, err := domain.NewKioskDevice("k-1", infra.DemoOrg, " Line 2 tablet ", domain.HashSecret("token"), now)
	if err != nil {
		t.Fatal(err)
	}
	if err := devices.Save(ctx, device); err != nil {
		t.Fatal(err)
	}
	list, err := devices.ListByOrg(ctx, infra.DemoOrg)
	if err != nil || !containsDevice(list, "k-1", "Line 2 tablet") {
		t.Fatalf("ListByOrg = %+v, %v", list, err)
	}
	if got, err := devices.GetByID(ctx, infra.DemoOrg, "k-1"); err != nil || got.TokenHash != device.TokenHash {
		t.Fatalf("GetByID = %+v, %v", got, err)
	}
	if got, err := devices.GetByTokenHash(ctx, infra.DemoOrg, device.TokenHash); err != nil || got.ID != "k-1" {
		t.Fatalf("GetByTokenHash = %+v, %v", got, err)
	}
	device.Revoke(now)
	if err := devices.Save(ctx, device); err != nil {
		t.Fatal(err)
	}
	if list, err := devices.ListByOrg(ctx, infra.DemoOrg); err != nil || containsDevice(list, "k-1", "Line 2 tablet") {
		t.Fatalf("revoked device still listed: %+v, %v", list, err)
	}
}

func containsDevice(devices []domain.KioskDevice, id domain.KioskDeviceID, name string) bool {
	for _, d := range devices {
		if d.ID == id && d.Name == name {
			return true
		}
	}
	return false
}

func TestDevSeedBadgeAndKiosk(t *testing.T) {
	ctx := context.Background()
	conn, err := db.Open(ctx, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := db.Setup(ctx, conn, db.Dev, oam.Schema); err != nil {
		t.Fatal(err)
	}
	badges := infra.NewSQLiteBadgeStore(conn)
	hasher := infra.NewBcryptHasher(infra.BcryptCost)

	jordan, err := badges.GetBySecretHash(ctx, infra.DemoOrg, domain.HashSecret("dev-badge-jordan"))
	if err != nil {
		t.Fatalf("Jordan's seeded badge: %v", err)
	}
	if jordan.MemberID != "m-2" || !jordan.Active() || !hasher.Verify(jordan.PINHash, "1234") {
		t.Fatalf("Jordan's badge = %+v", jordan)
	}
	uid, err := domain.NormalizeNFCUID("04:a1:b2:c3:d4")
	if err != nil {
		t.Fatal(err)
	}
	if tag, err := badges.GetByNFCUIDHash(ctx, infra.DemoOrg, domain.HashSecret(uid)); err != nil || tag.MemberID != "m-2" {
		t.Fatalf("Jordan's NFC tag = %+v, %v", tag, err)
	}

	devices := infra.NewSQLiteKioskDeviceStore(conn)
	device, err := devices.GetByTokenHash(ctx, infra.DemoOrg, domain.HashSecret("dev-kiosk-line-1"))
	if err != nil || device.Name != "Line 1 tablet" || !device.Active() {
		t.Fatalf("seeded kiosk = %+v, %v", device, err)
	}

	policy, err := infra.NewSQLitePolicyStore(conn).Get(ctx, infra.DemoOrg)
	if err != nil || !policy.Allowed(domain.RoleSupervisor, domain.AuthMethodBadgeQR) {
		t.Fatalf("seeded policy must allow Jordan's badge: %+v, %v", policy.Methods, err)
	}
}
