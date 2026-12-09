package app

import (
	"testing"
	"time"
)

type rateLimitClock struct{ now time.Time }

func (c *rateLimitClock) Now() time.Time { return c.now }

func TestSignInLimiterBudgetAndExpiry(t *testing.T) {
	clock := &rateLimitClock{now: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	l := NewSignInLimiter(clock, 3, time.Minute)

	for i := 0; i < 3; i++ {
		if allowed, _ := l.Allow("1.2.3.4", "a@b.c"); !allowed {
			t.Fatalf("attempt %d should be allowed", i+1)
		}
		l.RecordFailure("1.2.3.4", "a@b.c")
	}
	if allowed, retryAfter := l.Allow("1.2.3.4", "a@b.c"); allowed {
		t.Fatal("fourth attempt should be denied")
	} else if retryAfter <= 0 || retryAfter > time.Minute {
		t.Fatalf("retryAfter = %v, want within (0, 1m]", retryAfter)
	}

	// The key is per IP+email: another email is unaffected.
	if allowed, _ := l.Allow("1.2.3.4", "other@b.c"); !allowed {
		t.Fatal("a different email should not be limited")
	}

	// Once the window passes, the key is forgotten and allowed again.
	clock.now = clock.now.Add(time.Minute + time.Second)
	if allowed, _ := l.Allow("1.2.3.4", "a@b.c"); !allowed {
		t.Fatal("after the window, the key should be allowed again")
	}
}

func TestFailureAuditBudgetCaps(t *testing.T) {
	clock := &rateLimitClock{now: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	b := &failureAuditBudget{clock: clock, max: 3, window: time.Minute}

	for i := 0; i < 3; i++ {
		if !b.allow() {
			t.Fatalf("write %d should be allowed", i+1)
		}
	}
	if b.allow() {
		t.Fatal("fourth write should be denied")
	}

	clock.now = clock.now.Add(time.Minute + time.Second)
	if !b.allow() {
		t.Fatal("after the window, writes should be allowed again")
	}
}
