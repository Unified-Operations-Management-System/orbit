package app_test

import (
	"context"
	"encoding/base64"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/db"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/infra"
)

type fakeClock struct {
	now time.Time
}

func (c *fakeClock) Now() time.Time { return c.now }

// sentInvite is one invitation email: the member and the plain one-time token.
type sentInvite struct {
	member domain.Member
	token  string
}

type recordingMailer struct {
	sent []sentInvite
}

func (m *recordingMailer) SendInvite(_ context.Context, member domain.Member, token string) error {
	m.sent = append(m.sent, sentInvite{member: member, token: token})
	return nil
}

type failingMailer struct {
	err error
}

func (m failingMailer) SendInvite(context.Context, domain.Member, string) error { return m.err }

// sqliteMailer stands in for the email provider over SQLite: it records that the
// invited member is already committed when the message goes out.
type sqliteMailer struct {
	repo         domain.MemberRepository
	err          error
	sawCommitted bool
}

func (m *sqliteMailer) SendInvite(ctx context.Context, member domain.Member, _ string) error {
	_, err := m.repo.GetByEmail(ctx, member.OrgID, member.Email)
	m.sawCommitted = err == nil
	return m.err
}

func fixture(t *testing.T) (*app.MemberService, *infra.MemoryMemberRepository, *recordingMailer, *fakeClock, *infra.MemoryInviteRepository) {
	t.Helper()
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	repo := infra.NewMemoryMemberRepository(infra.DemoMembers(now)...)
	clock := &fakeClock{now: now}
	mailer := &recordingMailer{}
	invites := infra.NewMemoryInviteRepository(map[domain.OrgID]string{infra.DemoOrg: "INVEX Foods (demo)"})
	n := 0
	svc := app.NewMemberService(app.Deps{
		Members: repo, Permissions: infra.NewMemoryPermissionRepository(), Audit: &infra.MemoryAuditLog{},
		Tx: app.NoTx{}, Mailer: mailer, Clock: clock,
		NewID: func() domain.MemberID {
			n++
			if n == 1 {
				return "m-new"
			}
			return domain.MemberID("m-new-" + strconv.Itoa(n))
		},
		Invites: invites, NewToken: infra.NewInviteTokenGenerator(), Sessions: infra.NewMemorySessionStore(),
	})
	return svc, repo, mailer, clock, invites
}

// fixtureWithSessions is fixture plus the session store the service was wired
// with, so revocation tests can seed pre-existing sessions and authenticate
// against the same store.
func fixtureWithSessions(t *testing.T) (*app.MemberService, *infra.MemoryMemberRepository, *fakeClock, *infra.MemorySessionStore) {
	t.Helper()
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	repo := infra.NewMemoryMemberRepository(infra.DemoMembers(now)...)
	clock := &fakeClock{now: now}
	sessions := infra.NewMemorySessionStore()
	svc := app.NewMemberService(app.Deps{
		Members: repo, Permissions: infra.NewMemoryPermissionRepository(), Audit: &infra.MemoryAuditLog{},
		Tx: app.NoTx{}, Mailer: &recordingMailer{}, Clock: clock,
		NewID:    func() domain.MemberID { return "m-new" },
		Invites:  infra.NewMemoryInviteRepository(map[domain.OrgID]string{infra.DemoOrg: "INVEX Foods (demo)"}),
		NewToken: infra.NewInviteTokenGenerator(),
		Sessions: sessions,
	})
	return svc, repo, clock, sessions
}

// seedSession stores a live session for member behind token, as a sign-in would.
func seedSession(t *testing.T, sessions *infra.MemorySessionStore, clock *fakeClock, member domain.MemberID, token string) {
	t.Helper()
	session := domain.Session{
		ID: domain.SessionID("s-" + token), TokenHash: domain.HashToken(token), MemberID: member,
		Method: domain.AuthMethodPassword, CreatedAt: clock.now, ExpiresAt: clock.now.Add(time.Hour),
	}
	if err := sessions.Create(context.Background(), session); err != nil {
		t.Fatalf("seeding session for %s: %v", member, err)
	}
}

func principalFor(t *testing.T, repo domain.MemberRepository, id domain.MemberID) app.Principal {
	t.Helper()
	m, err := repo.GetByID(context.Background(), infra.DemoOrg, id)
	if err != nil {
		t.Fatalf("loading %s: %v", id, err)
	}
	return app.Principal{MemberID: m.ID, OrgID: m.OrgID, Role: m.Role, Email: m.Email, Name: m.Name, TeamID: m.TeamID}
}

func countMembers(t *testing.T, repo domain.MemberRepository) int {
	t.Helper()
	members, err := repo.ListByOrg(context.Background(), infra.DemoOrg)
	if err != nil {
		t.Fatalf("ListByOrg: %v", err)
	}
	return len(members)
}

func TestInviteMember(t *testing.T) {
	ctx := context.Background()

	t.Run("ok", func(t *testing.T) {
		svc, repo, mailer, clock, invites := fixture(t)
		owner := principalFor(t, repo, "m-1")

		m, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name:  "  New Hire  ",
			Email: " New.Hire@Example.COM ",
			Role:  "Employee",
		})
		if err != nil {
			t.Fatalf("InviteMember: %v", err)
		}
		if m.ID != "m-new" || m.OrgID != infra.DemoOrg {
			t.Errorf("ID/OrgID = %q/%q, want m-new/%q", m.ID, m.OrgID, infra.DemoOrg)
		}
		if m.Name != "New Hire" {
			t.Errorf("Name = %q, want %q", m.Name, "New Hire")
		}
		if m.Email != "new.hire@example.com" {
			t.Errorf("Email = %q, want normalised", m.Email)
		}
		if m.Role != domain.RoleEmployee || m.Status != domain.StatusPending {
			t.Errorf("Role/Status = %q/%q, want Employee/Pending", m.Role, m.Status)
		}
		if len(mailer.sent) != 1 || mailer.sent[0].member.ID != "m-new" {
			t.Fatalf("mailer sent = %v, want the invited member", mailer.sent)
		}
		token := mailer.sent[0].token
		raw, err := base64.RawURLEncoding.DecodeString(token)
		if err != nil || len(raw) != 32 {
			t.Errorf("invite token = %q, want 32 random bytes base64url", token)
		}
		invite, err := invites.GetByTokenHash(ctx, domain.HashInviteToken(token))
		if err != nil {
			t.Fatalf("stored invite: %v", err)
		}
		if invite.MemberID != m.ID || invite.UsedAt != nil || invite.RevokedAt != nil {
			t.Errorf("stored invite = %+v, want an unused one for the invited member", invite)
		}
		if want := clock.now.Add(domain.InviteTTL); !invite.ExpiresAt.Equal(want) {
			t.Errorf("invite ExpiresAt = %v, want %v", invite.ExpiresAt, want)
		}
		stored, err := repo.GetByID(ctx, infra.DemoOrg, "m-new")
		if err != nil {
			t.Fatalf("stored member: %v", err)
		}
		if stored.Status != domain.StatusPending {
			t.Errorf("stored Status = %q, want Pending", stored.Status)
		}
		if got := countMembers(t, repo); got != 7 {
			t.Errorf("member count = %d, want 7", got)
		}
	})

	for _, id := range []domain.MemberID{"m-2", "m-3"} {
		t.Run("forbidden for "+string(id), func(t *testing.T) {
			svc, repo, mailer, _, _ := fixture(t)
			caller := principalFor(t, repo, id)

			_, err := svc.InviteMember(ctx, caller, app.InviteInput{
				Name: "New Hire", Email: "new.hire@example.com", Role: "Employee",
			})
			if !errors.Is(err, domain.ErrForbidden) {
				t.Fatalf("got %v, want ErrForbidden", err)
			}
			if len(mailer.sent) != 0 {
				t.Errorf("mailer sent %d invitations, want 0", len(mailer.sent))
			}
			if got := countMembers(t, repo); got != 6 {
				t.Errorf("member count = %d, want 6 (nothing saved)", got)
			}
		})
	}

	t.Run("duplicate email", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		_, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Jordan Again", Email: "Jordan@Example.com", Role: "Employee",
		})
		if !errors.Is(err, domain.ErrDuplicateEmail) {
			t.Fatalf("got %v, want ErrDuplicateEmail", err)
		}
	})

	t.Run("invalid email", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		_, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "New Hire", Email: "not-an-email", Role: "Employee",
		})
		var ve domain.ValidationError
		if !errors.As(err, &ve) || ve.Field != "email" {
			t.Fatalf("got %v, want ValidationError{Field: email}", err)
		}
	})

	// A mail failure must not fail the invite: the email goes out after the
	// transaction commits, so the invitation stays and a resend can retry. Needs
	// a TxRunner that really commits, so SQLite.
	t.Run("mail failure keeps the invite; the email goes out after the commit", func(t *testing.T) {
		ctx := context.Background()
		conn, err := db.Open(ctx, ":memory:")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { conn.Close() })
		if err := db.Setup(ctx, conn, db.Dev, oam.Schema); err != nil {
			t.Fatal(err)
		}
		repo := infra.NewSQLiteMemberRepository(conn)
		audit := infra.NewSQLiteAuditLog(conn)
		sendErr := errors.New("smtp down")
		mailer := &sqliteMailer{repo: repo, err: sendErr}
		svc := app.NewMemberService(app.Deps{
			Members: repo, Permissions: infra.NewSQLitePermissionRepository(conn), Audit: audit,
			Tx: infra.SQLiteTx{DB: conn}, Mailer: mailer,
			Clock:   &fakeClock{now: time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)},
			NewID:   func() domain.MemberID { return "m-new" },
			Invites: infra.NewSQLiteInviteRepository(conn), NewToken: infra.NewInviteTokenGenerator(),
			Sessions: infra.NewSQLiteSessionStore(conn),
		})
		owner := app.Principal{MemberID: "m-1", OrgID: infra.DemoOrg, Role: domain.RoleOwner, Email: "riley@example.com", Name: "Riley Chen"}

		m, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "New Hire", Email: "new.hire@example.com", Role: "Employee",
		})
		var mailErr *app.MailError
		if !errors.As(err, &mailErr) || !errors.Is(err, sendErr) {
			t.Fatalf("got %v, want a *MailError wrapping the send error", err)
		}
		if !mailer.sawCommitted {
			t.Fatal("the invitation email was sent before the transaction committed")
		}
		stored, err := repo.GetByEmail(ctx, infra.DemoOrg, "new.hire@example.com")
		if err != nil || stored.ID != m.ID || stored.Status != domain.StatusPending {
			t.Fatalf("invite kept after mail failure: %+v, %v", stored, err)
		}
		entries, err := audit.List(ctx, infra.DemoOrg, 10)
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != 1 || entries[0].Action != domain.AuditMemberInvited {
			t.Errorf("audit entries = %+v, want the invited entry", entries)
		}
	})
}

func TestRevokeInvite(t *testing.T) {
	ctx := context.Background()

	t.Run("ok", func(t *testing.T) {
		svc, repo, mailer, clock, invites := fixture(t)
		owner := principalFor(t, repo, "m-1")

		invited, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		})
		if err != nil {
			t.Fatalf("InviteMember: %v", err)
		}
		clock.now = clock.now.Add(time.Hour)

		m, err := svc.RevokeInvite(ctx, owner, invited.ID)
		if err != nil {
			t.Fatalf("RevokeInvite: %v", err)
		}
		if m.Status != domain.StatusRevoked {
			t.Fatalf("Status = %q, want Revoked", m.Status)
		}
		stored, err := repo.GetByID(ctx, infra.DemoOrg, invited.ID)
		if err != nil || stored.Status != domain.StatusRevoked {
			t.Fatalf("stored = %+v, %v; want Revoked", stored.Status, err)
		}
		// The invite link stops working and the mailer saw the token before that.
		token := mailer.sent[0].token
		invite, err := invites.GetByTokenHash(ctx, domain.HashInviteToken(token))
		if err != nil || invite.RevokedAt == nil {
			t.Fatalf("stored invite = %+v, %v; want revoked", invite, err)
		}
	})

	t.Run("ok without a stored token", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		m, err := svc.RevokeInvite(ctx, owner, "m-5")
		if err != nil || m.Status != domain.StatusRevoked {
			t.Fatalf("RevokeInvite: %+v, %v", m, err)
		}
	})

	t.Run("accepted invitation", func(t *testing.T) {
		svc, repo, mailer, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		invited, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := svc.AcceptInvite(ctx, mailer.sent[0].token, app.AcceptInput{Name: "Dana Fox"}); err != nil {
			t.Fatal(err)
		}

		if _, err := svc.RevokeInvite(ctx, owner, invited.ID); !errors.Is(err, domain.ErrInvalidTransition) {
			t.Fatalf("got %v, want ErrInvalidTransition (the invitation was accepted)", err)
		}
	})

	t.Run("not pending", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		for _, id := range []domain.MemberID{"m-3", "m-6"} { // Active, Deactivated
			if _, err := svc.RevokeInvite(ctx, owner, id); !errors.Is(err, domain.ErrInvalidTransition) {
				t.Fatalf("RevokeInvite(%s): got %v, want ErrInvalidTransition", id, err)
			}
		}
	})

	t.Run("unknown member", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		if _, err := svc.RevokeInvite(ctx, owner, "m-nope"); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("got %v, want ErrNotFound", err)
		}
	})

	t.Run("forbidden", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		supervisor := principalFor(t, repo, "m-2")

		if _, err := svc.RevokeInvite(ctx, supervisor, "m-5"); !errors.Is(err, domain.ErrForbidden) {
			t.Fatalf("got %v, want ErrForbidden", err)
		}
	})
}

func TestResendInvite(t *testing.T) {
	ctx := context.Background()

	t.Run("ok", func(t *testing.T) {
		svc, repo, mailer, clock, invites := fixture(t)
		owner := principalFor(t, repo, "m-1")

		invited, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		})
		if err != nil {
			t.Fatal(err)
		}
		first := mailer.sent[0].token
		clock.now = clock.now.Add(24 * time.Hour)

		m, err := svc.ResendInvite(ctx, owner, invited.ID)
		if err != nil {
			t.Fatalf("ResendInvite: %v", err)
		}
		if m.Status != domain.StatusPending {
			t.Fatalf("Status = %q, want Pending", m.Status)
		}
		if got := len(mailer.sent); got != 2 {
			t.Fatalf("emails sent = %d, want 2", got)
		}
		second := mailer.sent[1].token
		if second == first {
			t.Fatal("resend issued the same token again")
		}
		// The old token is revoked, the new one is the only live one.
		firstInvite, err := invites.GetByTokenHash(ctx, domain.HashInviteToken(first))
		if err != nil || firstInvite.RevokedAt == nil {
			t.Fatalf("old invite = %+v, %v; want revoked", firstInvite, err)
		}
		secondInvite, err := invites.GetByTokenHash(ctx, domain.HashInviteToken(second))
		if err != nil || secondInvite.RevokedAt != nil || secondInvite.UsedAt != nil {
			t.Fatalf("new invite = %+v, %v; want live", secondInvite, err)
		}
		if !secondInvite.ExpiresAt.Equal(clock.now.Add(domain.InviteTTL)) {
			t.Errorf("new invite ExpiresAt = %v, want %v", secondInvite.ExpiresAt, clock.now.Add(domain.InviteTTL))
		}
		stored, _ := repo.GetByID(ctx, infra.DemoOrg, invited.ID)
		if !stored.ExpiresAt.Equal(clock.now.Add(domain.InviteTTL)) {
			t.Errorf("member ExpiresAt = %v, want %v (approval window restarted)", stored.ExpiresAt, clock.now.Add(domain.InviteTTL))
		}
	})

	t.Run("mail failure keeps the fresh invitation", func(t *testing.T) {
		now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
		repo := infra.NewMemoryMemberRepository(infra.DemoMembers(now)...)
		invites := infra.NewMemoryInviteRepository(map[domain.OrgID]string{infra.DemoOrg: "INVEX Foods (demo)"})
		svc := app.NewMemberService(app.Deps{
			Members: repo, Permissions: infra.NewMemoryPermissionRepository(), Audit: &infra.MemoryAuditLog{},
			Tx: app.NoTx{}, Mailer: failingMailer{err: errors.New("smtp down")}, Clock: &fakeClock{now: now},
			NewID:   func() domain.MemberID { return "m-new" },
			Invites: invites, NewToken: infra.NewInviteTokenGenerator(), Credentials: app.NoopCredentialSetter{},
			Sessions: infra.NewMemorySessionStore(),
		})
		owner := app.Principal{MemberID: "m-1", OrgID: infra.DemoOrg, Role: domain.RoleOwner, Email: "alex@example.com", Name: "Alex Morgan"}

		invited, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		})
		var inviteMailErr *app.MailError
		if !errors.As(err, &inviteMailErr) {
			t.Fatalf("InviteMember: got %v, want a *MailError (the invite itself saved)", err)
		}

		m, err := svc.ResendInvite(ctx, owner, invited.ID)
		var mailErr *app.MailError
		if !errors.As(err, &mailErr) {
			t.Fatalf("got %v, want a *MailError", err)
		}
		if m.Status != domain.StatusPending {
			t.Fatalf("Status = %q, want Pending (the invitation stays)", m.Status)
		}
		live, err := invites.ListByMember(ctx, infra.DemoOrg, invited.ID)
		if err != nil || len(live) != 1 {
			t.Fatalf("invites = %+v, %v; want the single fresh one", live, err)
		}
		if live[0].RevokedAt != nil {
			t.Errorf("fresh invite revoked: %+v", live[0])
		}
	})

	t.Run("not pending", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		if _, err := svc.ResendInvite(ctx, owner, "m-3"); !errors.Is(err, domain.ErrInvalidTransition) {
			t.Fatalf("got %v, want ErrInvalidTransition", err)
		}
	})

	t.Run("unknown member", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		if _, err := svc.ResendInvite(ctx, owner, "m-nope"); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("got %v, want ErrNotFound", err)
		}
	})

	t.Run("forbidden", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		employee := principalFor(t, repo, "m-3")

		if _, err := svc.ResendInvite(ctx, employee, "m-5"); !errors.Is(err, domain.ErrForbidden) {
			t.Fatalf("got %v, want ErrForbidden", err)
		}
	})
}

func TestApproveMember(t *testing.T) {
	ctx := context.Background()

	t.Run("ok", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		m, err := svc.ApproveMember(ctx, owner, "m-5")
		if err != nil {
			t.Fatalf("ApproveMember: %v", err)
		}
		if m.Status != domain.StatusActive {
			t.Fatalf("Status = %q, want Active", m.Status)
		}
		stored, err := repo.GetByID(ctx, infra.DemoOrg, "m-5")
		if err != nil || stored.Status != domain.StatusActive {
			t.Fatalf("stored = %v, %v; want Active", stored.Status, err)
		}
	})

	t.Run("expired", func(t *testing.T) {
		svc, repo, _, clock, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")
		clock.now = clock.now.Add(8 * 24 * time.Hour)

		if _, err := svc.ApproveMember(ctx, owner, "m-5"); !errors.Is(err, domain.ErrInviteExpired) {
			t.Fatalf("got %v, want ErrInviteExpired", err)
		}
		stored, _ := repo.GetByID(ctx, infra.DemoOrg, "m-5")
		if stored.Status != domain.StatusPending {
			t.Fatalf("stored Status = %q, want Pending", stored.Status)
		}
	})

	t.Run("forbidden", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		supervisor := principalFor(t, repo, "m-2")

		if _, err := svc.ApproveMember(ctx, supervisor, "m-5"); !errors.Is(err, domain.ErrForbidden) {
			t.Fatalf("got %v, want ErrForbidden", err)
		}
	})
}

func TestDeactivateMember(t *testing.T) {
	ctx := context.Background()

	t.Run("ok", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		hr := principalFor(t, repo, "m-4")

		m, err := svc.DeactivateMember(ctx, hr, "m-3", "")
		if err != nil {
			t.Fatalf("DeactivateMember: %v", err)
		}
		if m.Status != domain.StatusDeactivated {
			t.Fatalf("Status = %q, want Deactivated", m.Status)
		}
	})

	// The reason the dialog collects must survive into the audit history.
	t.Run("records the reason", func(t *testing.T) {
		svc, repo, audit := serviceWithAudit(t)
		hr := principalFor(t, repo, "m-4")

		if _, err := svc.DeactivateMember(ctx, hr, "m-3", "Left the company"); err != nil {
			t.Fatalf("DeactivateMember: %v", err)
		}
		if got := audit.Entries[len(audit.Entries)-1].Summary; got != "Deactivated Sam Patel — Left the company" {
			t.Errorf("summary = %q, want the reason spelled out", got)
		}
	})

	t.Run("rejects a reason that is too long", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		hr := principalFor(t, repo, "m-4")

		_, err := svc.DeactivateMember(ctx, hr, "m-3", strings.Repeat("x", 501))
		var ve domain.ValidationError
		if !errors.As(err, &ve) || ve.Field != "reason" {
			t.Fatalf("got %v, want ValidationError{Field: reason}", err)
		}
	})

	t.Run("owner protected", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		if _, err := svc.DeactivateMember(ctx, owner, "m-1", ""); !errors.Is(err, domain.ErrOwnerProtected) {
			t.Fatalf("got %v, want ErrOwnerProtected", err)
		}
	})

	t.Run("forbidden", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		supervisor := principalFor(t, repo, "m-2")

		if _, err := svc.DeactivateMember(ctx, supervisor, "m-3", ""); !errors.Is(err, domain.ErrForbidden) {
			t.Fatalf("got %v, want ErrForbidden", err)
		}
	})
}

// Deactivating a member must end every session they already hold, however the
// session was issued. Other members' sessions are unaffected. Authenticate
// alone would also reject a deactivated member, so the stored session's
// RevokedAt is checked too: it proves the revocation ran.
func TestDeactivateMemberRevokesExistingSessions(t *testing.T) {
	ctx := context.Background()
	svc, repo, clock, sessions := fixtureWithSessions(t)
	auth := infra.NewSessionAuthenticator(sessions, repo, infra.DemoOrg, clock)

	seedSession(t, sessions, clock, "m-3", "sam-token")
	seedSession(t, sessions, clock, "m-2", "other-token")
	if _, err := auth.Authenticate(ctx, "sam-token"); err != nil {
		t.Fatalf("pre-existing session does not authenticate: %v", err)
	}
	hr := principalFor(t, repo, "m-4")
	if _, err := svc.DeactivateMember(ctx, hr, "m-3", ""); err != nil {
		t.Fatalf("DeactivateMember: %v", err)
	}
	if _, err := auth.Authenticate(ctx, "sam-token"); !errors.Is(err, app.ErrUnauthenticated) {
		t.Fatalf("session after DeactivateMember: got %v, want ErrUnauthenticated", err)
	}
	stored, err := sessions.GetByTokenHash(ctx, domain.HashToken("sam-token"))
	if err != nil {
		t.Fatalf("stored session: %v", err)
	}
	if stored.RevokedAt.IsZero() {
		t.Fatal("stored session was not revoked by DeactivateMember")
	}
	other, err := sessions.GetByTokenHash(ctx, domain.HashToken("other-token"))
	if err != nil {
		t.Fatalf("other member's stored session: %v", err)
	}
	if !other.RevokedAt.IsZero() {
		t.Fatal("other member's session was revoked")
	}
	if p, err := auth.Authenticate(ctx, "other-token"); err != nil || p.MemberID != "m-2" {
		t.Fatalf("other member's session: got %+v, %v; want m-2", p, err)
	}
}

// Changing a member's role must end every session they already hold, so a
// token issued under the old role stops authenticating. The member stays
// active, other members' sessions are unaffected, and a session started after
// the change authenticates with the new role.
func TestChangeRoleRevokesExistingSessions(t *testing.T) {
	ctx := context.Background()
	svc, repo, clock, sessions := fixtureWithSessions(t)
	auth := infra.NewSessionAuthenticator(sessions, repo, infra.DemoOrg, clock)

	seedSession(t, sessions, clock, "m-3", "sam-token-1")
	seedSession(t, sessions, clock, "m-3", "sam-token-2")
	seedSession(t, sessions, clock, "m-2", "other-token")
	for _, token := range []string{"sam-token-1", "sam-token-2"} {
		if _, err := auth.Authenticate(ctx, token); err != nil {
			t.Fatalf("pre-existing session %q does not authenticate: %v", token, err)
		}
	}
	owner := principalFor(t, repo, "m-1")
	m, err := svc.ChangeRole(ctx, owner, "m-3", "Supervisor")
	if err != nil {
		t.Fatalf("ChangeRole: %v", err)
	}
	if m.Role != domain.RoleSupervisor || m.Status != domain.StatusActive {
		t.Fatalf("member = %+v, want an active Supervisor", m)
	}
	for _, token := range []string{"sam-token-1", "sam-token-2"} {
		if _, err := auth.Authenticate(ctx, token); !errors.Is(err, app.ErrUnauthenticated) {
			t.Fatalf("session %q after ChangeRole: got %v, want ErrUnauthenticated", token, err)
		}
		stored, err := sessions.GetByTokenHash(ctx, domain.HashToken(token))
		if err != nil {
			t.Fatalf("stored session %q: %v", token, err)
		}
		if stored.RevokedAt.IsZero() {
			t.Fatalf("stored session %q was not revoked by ChangeRole", token)
		}
	}
	if p, err := auth.Authenticate(ctx, "other-token"); err != nil || p.MemberID != "m-2" {
		t.Fatalf("other member's session: got %+v, %v; want m-2", p, err)
	}
	// A session started after the change authenticates with the new role.
	seedSession(t, sessions, clock, "m-3", "sam-new-token")
	if p, err := auth.Authenticate(ctx, "sam-new-token"); err != nil || p.MemberID != "m-3" || p.Role != domain.RoleSupervisor {
		t.Fatalf("new session: got %+v, %v; want m-3 as Supervisor", p, err)
	}
}

func TestSession(t *testing.T) {
	ctx := context.Background()

	t.Run("active", func(t *testing.T) {
		svc, repo, _, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		m, err := svc.Session(ctx, owner)
		if err != nil {
			t.Fatalf("Session: %v", err)
		}
		if m.ID != "m-1" {
			t.Fatalf("ID = %q, want m-1", m.ID)
		}
	})

	for _, id := range []domain.MemberID{"m-5", "m-6"} {
		t.Run("not active "+string(id), func(t *testing.T) {
			svc, repo, _, _, _ := fixture(t)
			p := principalFor(t, repo, id)

			if _, err := svc.Session(ctx, p); !errors.Is(err, app.ErrUnauthenticated) {
				t.Fatalf("got %v, want ErrUnauthenticated", err)
			}
		})
	}
}

func TestListMembers(t *testing.T) {
	ctx := context.Background()
	svc, repo, _, _, _ := fixture(t)
	owner := principalFor(t, repo, "m-1") // company scope; see TestListMembersScope

	members, err := svc.ListMembers(ctx, owner)
	if err != nil {
		t.Fatalf("ListMembers: %v", err)
	}
	if len(members) != 6 {
		t.Fatalf("len = %d, want 6", len(members))
	}
	for i, want := range []domain.MemberID{"m-1", "m-2", "m-3", "m-4", "m-5", "m-6"} {
		if members[i].ID != want {
			t.Errorf("members[%d].ID = %q, want %q", i, members[i].ID, want)
		}
	}
}

// BR-OAM-R09: owner and HR admin see the company, a supervisor their own team,
// an employee only themselves.
func TestListMembersScope(t *testing.T) {
	svc, repo, _, _, _ := fixture(t)
	noTeamSupervisor := principalFor(t, repo, "m-2")
	noTeamSupervisor.TeamID = ""

	cases := []struct {
		name   string
		caller app.Principal
		want   []domain.MemberID
	}{
		{"owner", principalFor(t, repo, "m-1"), []domain.MemberID{"m-1", "m-2", "m-3", "m-4", "m-5", "m-6"}},
		{"hr admin", principalFor(t, repo, "m-4"), []domain.MemberID{"m-1", "m-2", "m-3", "m-4", "m-5", "m-6"}},
		{"supervisor", principalFor(t, repo, "m-2"), []domain.MemberID{"m-2", "m-3", "m-5"}},
		{"supervisor without team", noTeamSupervisor, []domain.MemberID{"m-2"}},
		{"employee", principalFor(t, repo, "m-3"), []domain.MemberID{"m-3"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := svc.ListMembers(context.Background(), tc.caller)
			if err != nil {
				t.Fatalf("ListMembers: %v", err)
			}
			ids := make([]domain.MemberID, len(got))
			for i, m := range got {
				ids[i] = m.ID
			}
			if len(ids) != len(tc.want) {
				t.Fatalf("got %v, want %v", ids, tc.want)
			}
			for i := range ids {
				if ids[i] != tc.want[i] {
					t.Fatalf("got %v, want %v", ids, tc.want)
				}
			}
		})
	}
}

// recordingCredentials stands in for the password sign-in feature's credential
// store, recording every SetPassword call.
type recordingCredentials struct {
	memberID domain.MemberID
	password string
	calls    int
}

func (c *recordingCredentials) SetPassword(_ context.Context, id domain.MemberID, plain string) error {
	c.calls++
	c.memberID, c.password = id, plain
	return nil
}

// serviceWithCredentials is fixture with a recorded credential setter.
func serviceWithCredentials(t *testing.T, creds *recordingCredentials) (*app.MemberService, *infra.MemoryMemberRepository, *recordingMailer, *fakeClock) {
	t.Helper()
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	repo := infra.NewMemoryMemberRepository(infra.DemoMembers(now)...)
	clock := &fakeClock{now: now}
	mailer := &recordingMailer{}
	svc := app.NewMemberService(app.Deps{
		Members: repo, Permissions: infra.NewMemoryPermissionRepository(), Audit: &infra.MemoryAuditLog{},
		Tx: app.NoTx{}, Mailer: mailer, Clock: clock,
		NewID:    func() domain.MemberID { return "m-new" },
		Invites:  infra.NewMemoryInviteRepository(map[domain.OrgID]string{infra.DemoOrg: "INVEX Foods (demo)"}),
		NewToken: infra.NewInviteTokenGenerator(), Credentials: creds,
		Sessions: infra.NewMemorySessionStore(),
	})
	return svc, repo, mailer, clock
}

func TestGetInvite(t *testing.T) {
	ctx := context.Background()

	t.Run("ok", func(t *testing.T) {
		svc, repo, mailer, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		invited, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		})
		if err != nil {
			t.Fatal(err)
		}

		info, err := svc.GetInvite(ctx, mailer.sent[0].token)
		if err != nil {
			t.Fatalf("GetInvite: %v", err)
		}
		if info.Organization != "INVEX Foods (demo)" {
			t.Errorf("Organization = %q, want the demo company", info.Organization)
		}
		if info.Email != invited.Email || info.Role != invited.Role {
			t.Errorf("Email/Role = %q/%q, want the invited member's", info.Email, info.Role)
		}
		if info.Expired {
			t.Error("Expired = true, want false")
		}
	})

	t.Run("expired", func(t *testing.T) {
		svc, repo, mailer, clock, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		if _, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		}); err != nil {
			t.Fatal(err)
		}
		clock.now = clock.now.Add(8 * 24 * time.Hour)

		// An expired invitation still answers: the holder sees it is too late.
		info, err := svc.GetInvite(ctx, mailer.sent[0].token)
		if err != nil {
			t.Fatalf("GetInvite: %v", err)
		}
		if !info.Expired {
			t.Error("Expired = false, want true")
		}
	})

	t.Run("unknown, used and revoked all answer not found", func(t *testing.T) {
		svc, repo, mailer, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		if _, err := svc.GetInvite(ctx, "no-such-token"); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("unknown token: got %v, want ErrNotFound", err)
		}

		if _, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		}); err != nil {
			t.Fatal(err)
		}
		token := mailer.sent[0].token

		if _, err := svc.AcceptInvite(ctx, token, app.AcceptInput{Name: "Dana Fox"}); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.GetInvite(ctx, token); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("used token: got %v, want ErrNotFound", err)
		}

		invited2, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Rene Diaz", Email: "rene@example.com", Role: "Employee",
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := svc.RevokeInvite(ctx, owner, invited2.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.GetInvite(ctx, mailer.sent[1].token); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("revoked token: got %v, want ErrNotFound", err)
		}
	})
}

func TestAcceptInvite(t *testing.T) {
	ctx := context.Background()

	t.Run("ok", func(t *testing.T) {
		svc, repo, mailer, _, invites := fixture(t)
		owner := principalFor(t, repo, "m-1")

		invited, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		})
		if err != nil {
			t.Fatal(err)
		}

		m, err := svc.AcceptInvite(ctx, mailer.sent[0].token, app.AcceptInput{Name: "  Dana A. Fox  "})
		if err != nil {
			t.Fatalf("AcceptInvite: %v", err)
		}
		if m.ID != invited.ID || m.Name != "Dana A. Fox" || m.Status != domain.StatusPending {
			t.Fatalf("member = %+v, want the invited one, renamed, still Pending", m)
		}
		invite, err := invites.GetByTokenHash(ctx, domain.HashInviteToken(mailer.sent[0].token))
		if err != nil || invite.UsedAt == nil {
			t.Fatalf("invite = %+v, %v; want used", invite, err)
		}
	})

	t.Run("unknown token", func(t *testing.T) {
		svc, _, _, _, _ := fixture(t)

		if _, err := svc.AcceptInvite(ctx, "no-such-token", app.AcceptInput{Name: "Dana Fox"}); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("got %v, want ErrNotFound", err)
		}
	})

	t.Run("used token", func(t *testing.T) {
		svc, repo, mailer, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		if _, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.AcceptInvite(ctx, mailer.sent[0].token, app.AcceptInput{Name: "Dana Fox"}); err != nil {
			t.Fatal(err)
		}

		if _, err := svc.AcceptInvite(ctx, mailer.sent[0].token, app.AcceptInput{Name: "Dana Again"}); !errors.Is(err, domain.ErrInviteUsed) {
			t.Fatalf("got %v, want ErrInviteUsed", err)
		}
	})

	t.Run("revoked token", func(t *testing.T) {
		svc, repo, mailer, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		invited, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := svc.RevokeInvite(ctx, owner, invited.ID); err != nil {
			t.Fatal(err)
		}

		if _, err := svc.AcceptInvite(ctx, mailer.sent[0].token, app.AcceptInput{Name: "Dana Fox"}); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("got %v, want ErrNotFound", err)
		}
	})

	t.Run("expired token", func(t *testing.T) {
		svc, repo, mailer, clock, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		if _, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		}); err != nil {
			t.Fatal(err)
		}
		clock.now = clock.now.Add(8 * 24 * time.Hour)

		if _, err := svc.AcceptInvite(ctx, mailer.sent[0].token, app.AcceptInput{Name: "Dana Fox"}); !errors.Is(err, domain.ErrInviteExpired) {
			t.Fatalf("got %v, want ErrInviteExpired", err)
		}
	})

	// Two people double-clicking the same link must leave exactly one winner.
	t.Run("concurrent accepts race for the one-time token", func(t *testing.T) {
		svc, repo, mailer, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		invited, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		})
		if err != nil {
			t.Fatal(err)
		}
		token := mailer.sent[0].token

		const racers = 8
		results := make(chan error, racers)
		start := make(chan struct{})
		for i := 0; i < racers; i++ {
			go func() {
				<-start
				_, err := svc.AcceptInvite(ctx, token, app.AcceptInput{Name: "Dana Fox"})
				results <- err
			}()
		}
		close(start)
		wins, losses := 0, 0
		for i := 0; i < racers; i++ {
			err := <-results
			switch {
			case err == nil:
				wins++
			case errors.Is(err, domain.ErrInviteUsed):
				losses++
			default:
				t.Fatalf("unexpected racer error: %v", err)
			}
		}
		if wins != 1 || losses != racers-1 {
			t.Fatalf("races won = %d, lost = %d, want 1 and %d", wins, losses, racers-1)
		}
		// The membership keeps exactly one name change: nobody saved after the winner.
		stored, err := repo.GetByID(ctx, infra.DemoOrg, invited.ID)
		if err != nil || stored.Name != "Dana Fox" {
			t.Fatalf("stored = %+v, %v; want the renamed member", stored.Name, err)
		}
	})

	t.Run("invalid name", func(t *testing.T) {
		svc, repo, mailer, _, _ := fixture(t)
		owner := principalFor(t, repo, "m-1")

		if _, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		}); err != nil {
			t.Fatal(err)
		}

		_, err := svc.AcceptInvite(ctx, mailer.sent[0].token, app.AcceptInput{Name: "   "})
		var ve domain.ValidationError
		if !errors.As(err, &ve) || ve.Field != "name" {
			t.Fatalf("got %v, want ValidationError{Field: name}", err)
		}
	})

	t.Run("stores a password only when the request carries one", func(t *testing.T) {
		creds := &recordingCredentials{}
		svc, repo, mailer, _ := serviceWithCredentials(t, creds)
		owner := principalFor(t, repo, "m-1")

		if _, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Dana Fox", Email: "dana@example.com", Role: "Employee",
		}); err != nil {
			t.Fatal(err)
		}
		password := "correct-horse-battery-staple"
		if _, err := svc.AcceptInvite(ctx, mailer.sent[0].token, app.AcceptInput{Name: "Dana Fox", Password: &password}); err != nil {
			t.Fatal(err)
		}
		if creds.calls != 1 || creds.memberID != "m-new" || creds.password != password {
			t.Fatalf("SetPassword calls = %d (%s, %q), want 1 for m-new with the request's password", creds.calls, creds.memberID, creds.password)
		}

		// Without a password in the request, no credential is stored.
		if _, err := svc.InviteMember(ctx, owner, app.InviteInput{
			Name: "Rene Diaz", Email: "rene@example.com", Role: "Employee",
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.AcceptInvite(ctx, mailer.sent[1].token, app.AcceptInput{Name: "Rene Diaz"}); err != nil {
			t.Fatal(err)
		}
		if creds.calls != 1 {
			t.Fatalf("SetPassword calls = %d, want 1 (no password in the request)", creds.calls)
		}
	})
}
