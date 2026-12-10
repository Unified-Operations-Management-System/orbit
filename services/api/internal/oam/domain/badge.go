package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"time"
	"unicode"
)

// BadgeID identifies a member's badge.
type BadgeID string

// Badge is the physical credential a floor worker carries: a printed QR code
// (secret) and, optionally, an NFC tag, both paired with a PIN. One badge per
// member; issuing a new one rotates the secret and clears the old NFC tag.
type Badge struct {
	ID       BadgeID
	MemberID MemberID
	// SecretHash and NFCUIDHash are SHA-256 hex digests; the plain values only
	// exist in the printed card and on the tag.
	SecretHash     string
	NFCUIDHash     string
	PINHash        string
	FailedAttempts int
	LockedUntil    time.Time
	RevokedAt      time.Time
	CreatedAt      time.Time
}

// Active reports whether the badge may still be used.
func (b Badge) Active() bool { return b.RevokedAt.IsZero() }

// Locked reports whether the PIN is temporarily locked out at now.
func (b Badge) Locked(now time.Time) bool {
	return now.Before(b.LockedUntil)
}

// NextFailure applies one wrong PIN to a failure counter. The maxFailures-th
// consecutive failure clears the counter and locks the badge until now+lockFor,
// so after a lock ends the member gets maxFailures fresh tries. A lock that has
// already expired is cleared first.
func NextFailure(failedAttempts int, lockedUntil, now time.Time, maxFailures int, lockFor time.Duration) (int, time.Time) {
	if !lockedUntil.IsZero() && !now.Before(lockedUntil) {
		failedAttempts = 0
	}
	failedAttempts++
	if failedAttempts >= maxFailures {
		return 0, now.Add(lockFor)
	}
	return failedAttempts, time.Time{}
}

// RecordFailure counts one wrong PIN. The fifth wrong PIN locks the badge for
// PinLockDuration. A lock that has already expired is cleared first, so it never
// needs more than MaxPinFailures new tries after it ends.
func (b *Badge) RecordFailure(now time.Time) {
	b.FailedAttempts, b.LockedUntil = NextFailure(b.FailedAttempts, b.LockedUntil, now, MaxPinFailures, PinLockDuration)
}

// ResetFailures clears the failure counter after a good PIN.
func (b *Badge) ResetFailures() {
	b.FailedAttempts = 0
	b.LockedUntil = time.Time{}
}

// Revoke ends the badge's life. Revoking twice keeps the first time.
func (b *Badge) Revoke(now time.Time) {
	if b.RevokedAt.IsZero() {
		b.RevokedAt = now
	}
}

// SetNFCUIDHash maps the tag with the given normalised UID hash. An empty hash
// clears the tag.
func (b *Badge) SetNFCUIDHash(hash string) {
	b.NFCUIDHash = hash
}

// The PIN rules and lockout (UC-OAM-12): 4 to 6 digits, five wrong tries lock
// the badge for 15 minutes.
const (
	MinPINLength    = 4
	MaxPINLength    = 6
	MaxPinFailures  = 5
	PinLockDuration = 15 * time.Minute
)

// ParsePIN checks that s is 4 to 6 ASCII digits and returns it unchanged.
func ParsePIN(s string) (string, error) {
	invalid := ValidationError{Field: "pin", Message: "must be 4 to 6 digits"}
	if len(s) < MinPINLength || len(s) > MaxPINLength {
		return "", invalid
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return "", invalid
		}
	}
	return s, nil
}

// NormalizeNFCUID accepts a tag UID with or without separators and returns its
// canonical form: uppercase hex with no colons, spaces or hyphens. Readers differ
// (some print 04:A1:B2:C3:D4, some 04a1b2c3d4), so both forms must hash the same.
func NormalizeNFCUID(s string) (string, error) {
	compact := strings.Map(func(r rune) rune {
		if r == ':' || r == '-' || unicode.IsSpace(r) {
			return -1
		}
		return r
	}, s)
	invalid := ValidationError{Field: "uid", Message: "must be a hex NFC UID"}
	if compact == "" || len(compact)%2 != 0 {
		return "", invalid
	}
	if _, err := hex.DecodeString(compact); err != nil {
		return "", invalid
	}
	return strings.ToUpper(compact), nil
}

// HashSecret returns the SHA-256 hex digest of a badge secret or device token.
// Only this form is ever stored.
func HashSecret(secret string) string {
	sum := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(sum[:])
}
