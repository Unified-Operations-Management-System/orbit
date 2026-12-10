package infra_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/db"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/infra"
)

// Both repositories must behave the same; this suite runs against each, starting
// from the demo company (Go seed for memory, the SQL dev seed for SQLite).
func TestMemberRepositories(t *testing.T) {
	repos := map[string]func(t *testing.T) domain.MemberRepository{
		"memory": func(t *testing.T) domain.MemberRepository {
			return infra.NewMemoryMemberRepository(infra.DemoMembers(time.Now().UTC())...)
		},
		"sqlite": func(t *testing.T) domain.MemberRepository {
			ctx := context.Background()
			conn, err := db.Open(ctx, ":memory:")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { conn.Close() })
			if err := db.Setup(ctx, conn, db.Dev, oam.Schema); err != nil {
				t.Fatal(err)
			}
			return infra.NewSQLiteMemberRepository(conn)
		},
	}
	for name, newRepo := range repos {
		t.Run(name, func(t *testing.T) { repositoryContract(t, newRepo) })
	}
}

func repositoryContract(t *testing.T, newRepo func(t *testing.T) domain.MemberRepository) {
	ctx := context.Background()

	t.Run("lists the demo company oldest first", func(t *testing.T) {
		repo := newRepo(t)
		ms, err := repo.ListByOrg(ctx, infra.DemoOrg)
		if err != nil {
			t.Fatal(err)
		}
		want := []domain.MemberID{"m-1", "m-2", "m-3", "m-4", "m-5", "m-6"}
		if len(ms) != len(want) {
			t.Fatalf("got %d members", len(ms))
		}
		for i, m := range ms {
			if m.ID != want[i] {
				t.Fatalf("position %d: got %s, want %s", i, m.ID, want[i])
			}
		}
		if ms[1].TeamID != infra.DemoTeamLine1 || ms[0].TeamID != "" {
			t.Fatalf("teams not loaded: %q %q", ms[0].TeamID, ms[1].TeamID)
		}
		if ms[4].Status != domain.StatusPending || !ms[4].ExpiresAt.After(time.Now()) {
			t.Fatalf("Casey should be a pending, unexpired invite: %+v", ms[4])
		}
	})

	t.Run("gets by id and email, scoped to the org", func(t *testing.T) {
		repo := newRepo(t)
		m, err := repo.GetByID(ctx, infra.DemoOrg, "m-2")
		if err != nil || m.Name != "Jordan Lee" {
			t.Fatalf("by id: %+v %v", m, err)
		}
		if _, err := repo.GetByID(ctx, "other-org", "m-2"); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("other org: want ErrNotFound, got %v", err)
		}
		m, err = repo.GetByEmail(ctx, infra.DemoOrg, "riley@example.com")
		if err != nil || m.ID != "m-4" {
			t.Fatalf("by email: %+v %v", m, err)
		}
		if _, err := repo.GetByEmail(ctx, infra.DemoOrg, "nobody@example.com"); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("unknown email: want ErrNotFound, got %v", err)
		}
	})

	t.Run("saves new members and updates existing ones", func(t *testing.T) {
		repo := newRepo(t)
		now := time.Now().UTC().Truncate(time.Second)
		dana, err := domain.NewInvitedMember("m-new", infra.DemoOrg, "Dana Fox", "dana@example.com", domain.RoleEmployee, now)
		if err != nil {
			t.Fatal(err)
		}
		if err := repo.Save(ctx, dana); err != nil {
			t.Fatal(err)
		}
		if err := dana.Approve(now); err != nil {
			t.Fatal(err)
		}
		if err := repo.Save(ctx, dana); err != nil {
			t.Fatal(err)
		}
		got, err := repo.GetByID(ctx, infra.DemoOrg, "m-new")
		if err != nil || got.Status != domain.StatusActive || !got.InvitedAt.Equal(now) {
			t.Fatalf("saved member: %+v %v", got, err)
		}
		ms, _ := repo.ListByOrg(ctx, infra.DemoOrg)
		if len(ms) != 7 {
			t.Fatalf("want 7 members after insert, got %d", len(ms))
		}
	})
}

// Both invite repositories must behave the same; the suite runs against each,
// starting from the demo company (Go map for memory, the SQL dev seed for SQLite).
func TestInviteRepositories(t *testing.T) {
	repos := map[string]func(t *testing.T) domain.InviteRepository{
		"memory": func(t *testing.T) domain.InviteRepository {
			return infra.NewMemoryInviteRepository(map[domain.OrgID]string{infra.DemoOrg: "INVEX Foods (demo)"})
		},
		"sqlite": func(t *testing.T) domain.InviteRepository {
			ctx := context.Background()
			conn, err := db.Open(ctx, ":memory:")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { conn.Close() })
			if err := db.Setup(ctx, conn, db.Dev, oam.Schema); err != nil {
				t.Fatal(err)
			}
			return infra.NewSQLiteInviteRepository(conn)
		},
	}
	for name, newRepo := range repos {
		t.Run(name, func(t *testing.T) { inviteRepositoryContract(t, newRepo) })
	}
}

func inviteRepositoryContract(t *testing.T, newRepo func(t *testing.T) domain.InviteRepository) {
	ctx := context.Background()

	t.Run("saves, finds by token hash and lists newest first", func(t *testing.T) {
		repo := newRepo(t)
		now := time.Now().UTC().Truncate(time.Second)
		first := domain.NewInvite("i-1", infra.DemoOrg, "m-5", "first-token", now)
		second := domain.NewInvite("i-2", infra.DemoOrg, "m-5", "second-token", now.Add(time.Hour))
		for _, i := range []domain.Invite{first, second} {
			if err := repo.Save(ctx, i); err != nil {
				t.Fatal(err)
			}
		}
		got, err := repo.GetByTokenHash(ctx, domain.HashInviteToken("first-token"))
		if err != nil || got.ID != "i-1" || got.MemberID != "m-5" {
			t.Fatalf("by hash: %+v %v", got, err)
		}
		if _, err := repo.GetByTokenHash(ctx, domain.HashInviteToken("nope")); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("unknown hash: want ErrNotFound, got %v", err)
		}
		list, err := repo.ListByMember(ctx, infra.DemoOrg, "m-5")
		if err != nil || len(list) != 2 || list[0].ID != "i-2" {
			t.Fatalf("newest first: %+v %v", list, err)
		}
		if err := first.Use(now); err != nil {
			t.Fatal(err)
		}
		if err := repo.Save(ctx, first); err != nil {
			t.Fatal(err)
		}
		got, err = repo.GetByTokenHash(ctx, domain.HashInviteToken("first-token"))
		if err != nil || got.UsedAt == nil {
			t.Fatalf("updated invite: %+v %v", got, err)
		}
	})

	// MarkUsed is the atomic claim behind AcceptInvite: exactly one racing
	// acceptance wins, and a used or revoked invite is never claimable again.
	t.Run("claims the token exactly once", func(t *testing.T) {
		repo := newRepo(t)
		now := time.Now().UTC().Truncate(time.Second)
		invite := domain.NewInvite("i-1", infra.DemoOrg, "m-5", "once-token", now)
		if err := repo.Save(ctx, invite); err != nil {
			t.Fatal(err)
		}
		won, err := repo.MarkUsed(ctx, "i-1", now)
		if err != nil || !won {
			t.Fatalf("first claim: won = %v, %v; want true", won, err)
		}
		if won, err := repo.MarkUsed(ctx, "i-1", now.Add(time.Minute)); err != nil || won {
			t.Fatalf("second claim: won = %v, %v; want false", won, err)
		}
		got, err := repo.GetByTokenHash(ctx, domain.HashInviteToken("once-token"))
		if err != nil || got.UsedAt == nil {
			t.Fatalf("claimed invite: %+v, %v; want used", got, err)
		}

		revoked := domain.NewInvite("i-2", infra.DemoOrg, "m-5", "revoked-token", now)
		if err := revoked.Revoke(now); err != nil {
			t.Fatal(err)
		}
		if err := repo.Save(ctx, revoked); err != nil {
			t.Fatal(err)
		}
		if won, err := repo.MarkUsed(ctx, "i-2", now); err != nil || won {
			t.Fatalf("revoked claim: won = %v, %v; want false", won, err)
		}
	})

	t.Run("answers the organization's display name", func(t *testing.T) {
		repo := newRepo(t)
		name, err := repo.OrgName(ctx, infra.DemoOrg)
		if err != nil || name == "" {
			t.Fatalf("OrgName: %q %v", name, err)
		}
		if _, err := repo.OrgName(ctx, "other-org"); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("other org: want ErrNotFound, got %v", err)
		}
	})
}

// Both team repositories must behave the same; the suite runs against each,
// starting from the demo teams (Go seed for memory, the SQL dev seed for SQLite).
func TestTeamRepositories(t *testing.T) {
	repos := map[string]func(t *testing.T) domain.TeamRepository{
		"memory": func(t *testing.T) domain.TeamRepository {
			return infra.NewMemoryTeamRepository(infra.DemoTeams()...)
		},
		"sqlite": func(t *testing.T) domain.TeamRepository {
			ctx := context.Background()
			conn, err := db.Open(ctx, ":memory:")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { conn.Close() })
			if err := db.Setup(ctx, conn, db.Dev, oam.Schema); err != nil {
				t.Fatal(err)
			}
			return infra.NewSQLiteTeamRepository(conn)
		},
	}
	for name, newRepo := range repos {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			repo := newRepo(t)
			teams, err := repo.ListByOrg(ctx, infra.DemoOrg)
			if err != nil || len(teams) != 2 {
				t.Fatalf("demo teams: %+v %v", teams, err)
			}
			if teams[0].ID != infra.DemoTeamLine1 || teams[0].Name != "Production line 1" || teams[0].SupervisorID != "m-2" {
				t.Fatalf("line 1: %+v", teams[0])
			}
			if teams[1].ID != infra.DemoTeamLine2 || teams[1].Name != "Production line 2" || teams[1].SupervisorID != "" {
				t.Fatalf("line 2: %+v", teams[1])
			}
			if other, err := repo.ListByOrg(ctx, "other-org"); err != nil || len(other) != 0 {
				t.Fatalf("other org: %+v %v", other, err)
			}
		})
	}
}

func TestSQLiteEnforcesBusinessRules(t *testing.T) {
	ctx := context.Background()
	conn, _ := db.Open(ctx, ":memory:")
	defer conn.Close()
	if err := db.Setup(ctx, conn, db.Dev, oam.Schema); err != nil {
		t.Fatal(err)
	}
	repo := infra.NewSQLiteMemberRepository(conn)
	now := time.Now().UTC()

	twin, _ := domain.NewInvitedMember("m-twin", infra.DemoOrg, "Sam Again", "sam@example.com", domain.RoleEmployee, now)
	if err := repo.Save(ctx, twin); !errors.Is(err, domain.ErrDuplicateEmail) {
		t.Fatalf("BR-OAM-R05 one membership per email: got %v", err)
	}

	second := domain.Member{ID: "m-owner2", OrgID: infra.DemoOrg, Name: "Second Owner", Email: "owner2@example.com",
		Role: domain.RoleOwner, Status: domain.StatusActive, InvitedAt: now, ExpiresAt: now}
	if err := repo.Save(ctx, second); err == nil {
		t.Fatal("BR-OAM-R01 one owner: a second owner was saved")
	}
}
