package infra

import (
	"crypto/rand"
	"encoding/base64"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
)

// inviteTokenBytes is the entropy of one invite token: 32 random bytes,
// base64url-encoded without padding (43 characters).
const inviteTokenBytes = 32

// NewInviteTokenGenerator returns an app.InviteTokenGenerator producing one-time invite
// tokens. It panics if the system entropy source fails, which is unrecoverable.
func NewInviteTokenGenerator() app.InviteTokenGenerator {
	return func() string {
		b := make([]byte, inviteTokenBytes)
		if _, err := rand.Read(b); err != nil {
			panic("infra: reading random bytes: " + err.Error())
		}
		return base64.RawURLEncoding.EncodeToString(b)
	}
}
