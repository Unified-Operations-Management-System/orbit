package domain_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

func TestParsePIN(t *testing.T) {
	for _, pin := range []string{"1234", "0000", "987654"} {
		if got, err := domain.ParsePIN(pin); err != nil || got != pin {
			t.Errorf("ParsePIN(%q) = %q, %v", pin, got, err)
		}
	}
	for _, pin := range []string{"", "123", "1234567", "12a4", "12 34", "-123"} {
		_, err := domain.ParsePIN(pin)
		var ve domain.ValidationError
		if !errors.As(err, &ve) || ve.Field != "pin" {
			t.Errorf("ParsePIN(%q): got %v, want ValidationError{pin}", pin, err)
		}
	}
}

func TestNormalizeNFCUID(t *testing.T) {
	cases := []struct{ in, want string }{
		{"04A1B2C3D4", "04A1B2C3D4"},
		{"04:a1:b2:c3:d4", "04A1B2C3D4"},
		{"04-a1-b2-c3-d4", "04A1B2C3D4"},
		{"04 a1 b2 c3 d4", "04A1B2C3D4"},
		{"04A1B2", "04A1B2"},
	}
	for _, tc := range cases {
		got, err := domain.NormalizeNFCUID(tc.in)
		if err != nil || got != tc.want {
			t.Errorf("NormalizeNFCUID(%q) = %q, %v; want %q", tc.in, got, err, tc.want)
		}
	}
	for _, in := range []string{"", "04A1B2C", "04A1B2CG", "ZZ"} {
		_, err := domain.NormalizeNFCUID(in)
		var ve domain.ValidationError
		if !errors.As(err, &ve) || ve.Field != "uid" {
			t.Errorf("NormalizeNFCUID(%q): got %v, want ValidationError{uid}", in, err)
		}
	}
	if len(domain.HashSecret("x")) != 64 {
		t.Fatal("HashSecret is not a SHA-256 hex digest")
	}
}

func TestBadgeLockout(t *testing.T) {
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	badge := domain.Badge{ID: "b-1", MemberID: "m-3"}

	for i := 1; i < domain.MaxPinFailures; i++ {
		badge.RecordFailure(now)
		if badge.Locked(now) {
			t.Fatalf("locked after %d failures, want %d", i, domain.MaxPinFailures)
		}
	}
	badge.RecordFailure(now)
	if !badge.Locked(now) {
		t.Fatalf("not locked after %d failures", domain.MaxPinFailures)
	}
	if badge.Locked(now.Add(domain.PinLockDuration)) {
		t.Fatal("still locked at the end of the lock")
	}

	// The counter restarted, so the next wrong PIN is only the first new one.
	badge.RecordFailure(now.Add(domain.PinLockDuration))
	if badge.Locked(now.Add(domain.PinLockDuration)) || badge.FailedAttempts != 1 {
		t.Fatalf("after the lock: attempts = %d, locked = %v", badge.FailedAttempts, badge.Locked(now))
	}

	badge.ResetFailures()
	if badge.FailedAttempts != 0 || !badge.LockedUntil.IsZero() {
		t.Fatalf("ResetFailures left %+v", badge)
	}
}

func TestBadgeRevoke(t *testing.T) {
	now := testNow()
	badge := domain.Badge{ID: "b-1", MemberID: "m-3"}
	if !badge.Active() {
		t.Fatal("a new badge is not active")
	}
	badge.Revoke(now)
	if badge.Active() || !badge.RevokedAt.Equal(now) {
		t.Fatalf("after revoke: %+v", badge)
	}
	badge.Revoke(now.Add(time.Hour))
	if !badge.RevokedAt.Equal(now) {
		t.Fatal("revoking twice changed the first time")
	}

	badge.SetNFCUIDHash("abc")
	if badge.NFCUIDHash != "abc" {
		t.Fatalf("NFCUIDHash = %q", badge.NFCUIDHash)
	}
}

func TestNewKioskDevice(t *testing.T) {
	now := testNow()
	d, err := domain.NewKioskDevice("k-1", "org-1", "  Line 1 tablet  ", "hash", now)
	if err != nil {
		t.Fatalf("NewKioskDevice: %v", err)
	}
	if d.Name != "Line 1 tablet" || !d.Active() || !d.CreatedAt.Equal(now) {
		t.Fatalf("device = %+v", d)
	}
	d.Revoke(now)
	if d.Active() || !d.RevokedAt.Equal(now) {
		t.Fatalf("after revoke: %+v", d)
	}
	d.Revoke(now.Add(time.Hour))
	if !d.RevokedAt.Equal(now) {
		t.Fatal("revoking twice changed the first time")
	}

	var ve domain.ValidationError
	if _, err := domain.NewKioskDevice("k-1", "org-1", "   ", "hash", now); !errors.As(err, &ve) || ve.Field != "name" {
		t.Fatalf("empty name: got %v", err)
	}
	if _, err := domain.NewKioskDevice("k-1", "org-1", strings.Repeat("x", 101), "hash", now); !errors.As(err, &ve) {
		t.Fatalf("long name: got %v", err)
	}
}
