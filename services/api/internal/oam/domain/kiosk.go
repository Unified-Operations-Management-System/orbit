package domain

import (
	"strings"
	"time"
	"unicode/utf8"
)

// KioskDeviceID identifies a registered tablet.
type KioskDeviceID string

// KioskDevice is a shared tablet allowed to sign floor staff in. Only the hash of
// its token is stored; the token is shown once when the device is registered.
type KioskDevice struct {
	ID        KioskDeviceID
	OrgID     OrgID
	Name      string
	TokenHash string
	CreatedAt time.Time
	RevokedAt time.Time
}

// NewKioskDevice validates a device name (trimmed, 1..100 characters).
func NewKioskDevice(id KioskDeviceID, org OrgID, name, tokenHash string, now time.Time) (KioskDevice, error) {
	name = strings.TrimSpace(name)
	if n := utf8.RuneCountInString(name); n < 1 || n > 100 {
		return KioskDevice{}, ValidationError{Field: "name", Message: "must be between 1 and 100 characters"}
	}
	return KioskDevice{ID: id, OrgID: org, Name: name, TokenHash: tokenHash, CreatedAt: now}, nil
}

// Active reports whether the device may still be used.
func (d KioskDevice) Active() bool { return d.RevokedAt.IsZero() }

// Revoke ends the device's life. Revoking twice keeps the first time.
func (d *KioskDevice) Revoke(now time.Time) {
	if d.RevokedAt.IsZero() {
		d.RevokedAt = now
	}
}
