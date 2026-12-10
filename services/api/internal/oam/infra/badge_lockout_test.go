package infra_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/db"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/infra"
)

func lockoutStores() map[string]func(t *testing.T) domain.BadgeStore {
	return map[string]func(t *testing.T) domain.BadgeStore{
		"memory": func(t *testing.T) domain.BadgeStore {
			return infra.NewMemoryBadgeStore(infra.DemoOrg)
		},
		"sqlite": func(t *testing.T) domain.BadgeStore {
			ctx := context.Background()
			conn, err := db.Open(ctx, ":memory:")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { conn.Close() })
			if err := db.Setup(ctx, conn, db.Dev, oam.Schema); err != nil {
				t.Fatal(err)
			}
			return infra.NewSQLiteBadgeStore(conn)
		},
	}
}

// Parallel wrong PINs must not lose increments: exactly one attempt trips the
// lock, the counter stays capped and nobody panics.
func TestBadgeRecordFailureConcurrency(t *testing.T) {
	for name, newStore := range lockoutStores() {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
			store := newStore(t)
			badge := domain.Badge{
				ID: "b-lock", MemberID: "m-3", SecretHash: domain.HashSecret("lock-secret"),
				PINHash: "pin", CreatedAt: now,
			}
			if err := store.Save(ctx, badge); err != nil {
				t.Fatal(err)
			}

			const parallel = 16
			var (
				wg        sync.WaitGroup
				mu        sync.Mutex
				lockedNow int
			)
			errs := make(chan error, parallel)
			for i := 0; i < parallel; i++ {
				wg.Add(1)
				go func() {
					defer wg.Done()
					failure, err := store.RecordFailure(ctx, infra.DemoOrg, badge.ID,
						domain.MaxPinFailures, now, domain.PinLockDuration)
					if err != nil {
						errs <- err
						return
					}
					if failure.LockedNow {
						mu.Lock()
						lockedNow++
						mu.Unlock()
					}
				}()
			}
			wg.Wait()
			close(errs)
			for err := range errs {
				t.Errorf("RecordFailure: %v", err)
			}
			if lockedNow != 1 {
				t.Fatalf("%d attempts reported tripping the lock, want exactly 1", lockedNow)
			}

			got, err := store.GetByMember(ctx, infra.DemoOrg, badge.MemberID)
			if err != nil {
				t.Fatal(err)
			}
			if !got.Locked(now) {
				t.Fatal("badge is not locked after more than MaxPinFailures wrong PINs")
			}
			if want := now.Add(domain.PinLockDuration); !got.LockedUntil.Equal(want) {
				t.Errorf("LockedUntil = %v, want %v", got.LockedUntil, want)
			}
			if got.FailedAttempts > domain.MaxPinFailures {
				t.Errorf("FailedAttempts = %d, want at most %d", got.FailedAttempts, domain.MaxPinFailures)
			}
		})
	}
}

// A lock must survive racing attempts, then give a full set of fresh tries once
// it expires, and a good PIN must clear everything.
func TestBadgeRecordFailureLifecycle(t *testing.T) {
	for name, newStore := range lockoutStores() {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
			store := newStore(t)
			badge := domain.Badge{
				ID: "b-life", MemberID: "m-4", SecretHash: domain.HashSecret("life-secret"),
				PINHash: "pin", CreatedAt: now,
			}
			if err := store.Save(ctx, badge); err != nil {
				t.Fatal(err)
			}

			fail := func(at time.Time) domain.BadgeFailure {
				t.Helper()
				failure, err := store.RecordFailure(ctx, infra.DemoOrg, badge.ID,
					domain.MaxPinFailures, at, domain.PinLockDuration)
				if err != nil {
					t.Fatalf("RecordFailure: %v", err)
				}
				return failure
			}

			for i := 1; i < domain.MaxPinFailures; i++ {
				if failure := fail(now); failure.LockedNow {
					t.Fatalf("attempt %d locked early", i)
				}
			}
			if failure := fail(now); !failure.LockedNow {
				t.Fatal("the MaxPinFailures-th attempt did not lock the badge")
			}
			// Further wrong PINs while locked change nothing and are not audited.
			if failure := fail(now); failure.LockedNow {
				t.Fatal("a locked badge reported a second lock")
			}
			got, err := store.GetByMember(ctx, infra.DemoOrg, badge.MemberID)
			if err != nil || !got.LockedUntil.Equal(now.Add(domain.PinLockDuration)) {
				t.Fatalf("lock moved: %+v, %v", got, err)
			}

			// After the lock expires the member gets MaxPinFailures fresh tries.
			after := now.Add(domain.PinLockDuration)
			for i := 1; i < domain.MaxPinFailures; i++ {
				failure := fail(after)
				if failure.LockedNow || failure.FailedAttempts != i {
					t.Fatalf("after the lock, attempt %d = %+v", i, failure)
				}
			}

			if err := store.ResetFailures(ctx, infra.DemoOrg, badge.ID); err != nil {
				t.Fatal(err)
			}
			got, err = store.GetByMember(ctx, infra.DemoOrg, badge.MemberID)
			if err != nil || got.FailedAttempts != 0 || !got.LockedUntil.IsZero() {
				t.Fatalf("ResetFailures left %+v, %v", got, err)
			}
			if err := store.ResetFailures(ctx, infra.DemoOrg, "b-missing"); !errors.Is(err, domain.ErrNotFound) {
				t.Fatalf("resetting an unknown badge: got %v, want ErrNotFound", err)
			}
		})
	}
}
