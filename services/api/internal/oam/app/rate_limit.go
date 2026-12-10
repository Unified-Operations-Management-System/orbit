package app

import (
	"sync"
	"time"
)

// Sign-in rate limiting is deliberately small and in-process: it only has to
// slow a brute-force guess, not serve as a general-purpose limiter.

const (
	// signInMaxAttempts is the failed sign-ins one IP+email may make before it
	// is refused for signInWindow.
	signInMaxAttempts = 10
	signInWindow      = 5 * time.Minute

	// failureAuditMax caps how many failed sign-in audit rows are written per
	// failureAuditWindow, across every caller, so a flood of attempts cannot
	// drown the SQLite writer. Failures are still refused past the cap; only
	// the audit row is skipped.
	failureAuditMax    = 100
	failureAuditWindow = 5 * time.Minute
)

// RateLimitedError reports that a caller has exceeded the sign-in attempt
// budget. RetryAfter is how long they must wait before trying again.
type RateLimitedError struct {
	RetryAfter time.Duration
}

// Error renders the failure.
func (e RateLimitedError) Error() string { return "too many sign-in attempts" }

// SignInLimiter counts failed sign-ins per "ip + email" key and refuses once a
// key exceeds max within window. It is safe for concurrent use and forgets a key
// once its window is clean.
type SignInLimiter struct {
	clock  Clock
	max    int
	window time.Duration

	mu   sync.Mutex
	hits map[string][]time.Time
}

// NewSignInLimiter returns a limiter allowing at most max failures per window.
func NewSignInLimiter(clock Clock, max int, window time.Duration) *SignInLimiter {
	return &SignInLimiter{clock: clock, max: max, window: window, hits: make(map[string][]time.Time)}
}

// DefaultSignInLimiter returns the production limiter.
func DefaultSignInLimiter(clock Clock) *SignInLimiter {
	return NewSignInLimiter(clock, signInMaxAttempts, signInWindow)
}

// Allow reports whether ip+email may attempt another sign-in and, when not, how
// long to wait. It prunes expired failures first.
func (l *SignInLimiter) Allow(ip, email string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	hits := l.pruneLocked(limiterKey(ip, email))
	if len(hits) < l.max {
		return true, 0
	}
	// The oldest failure ages out first; wait until it does.
	return false, l.window - l.clock.Now().Sub(hits[0])
}

// RecordFailure counts a failed attempt for ip+email.
func (l *SignInLimiter) RecordFailure(ip, email string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	key := limiterKey(ip, email)
	l.hits[key] = append(l.pruneLocked(key), l.clock.Now())
}

// pruneLocked drops failures older than the window and returns the survivors.
func (l *SignInLimiter) pruneLocked(key string) []time.Time {
	cutoff := l.clock.Now().Add(-l.window)
	hits := l.hits[key]
	keep := hits[:0]
	for _, t := range hits {
		if t.After(cutoff) {
			keep = append(keep, t)
		}
	}
	if len(keep) == 0 {
		delete(l.hits, key)
		return nil
	}
	l.hits[key] = keep
	return keep
}

func limiterKey(ip, email string) string { return ip + "\x00" + email }

// failureAuditBudget caps how many failed sign-in audit rows are written per
// window, whatever the caller. When the budget is spent the failure is still
// refused but no audit row is written.
type failureAuditBudget struct {
	clock  Clock
	max    int
	window time.Duration

	mu     sync.Mutex
	writes []time.Time
}

// allow reports whether another audit row may be written, recording it.
func (b *failureAuditBudget) allow() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	cutoff := b.clock.Now().Add(-b.window)
	keep := b.writes[:0]
	for _, t := range b.writes {
		if t.After(cutoff) {
			keep = append(keep, t)
		}
	}
	b.writes = keep
	if len(b.writes) >= b.max {
		return false
	}
	b.writes = append(b.writes, b.clock.Now())
	return true
}
