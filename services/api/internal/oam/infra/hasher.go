package infra

import (
	"crypto/rand"
	"encoding/base64"

	"golang.org/x/crypto/bcrypt"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
)

// BcryptHasher hashes passwords with bcrypt at a fixed cost.
type BcryptHasher struct{ cost int }

var _ app.PasswordHasher = (*BcryptHasher)(nil)

// NewBcryptHasher returns a hasher with the given bcrypt cost. Production uses
// BcryptCost.
func NewBcryptHasher(cost int) *BcryptHasher {
	return &BcryptHasher{cost: cost}
}

// BcryptCost is the production cost: expensive enough to slow guessing, cheap
// enough for a plant's sign-in volume.
const BcryptCost = 12

// Hash returns a bcrypt hash of password.
func (h *BcryptHasher) Hash(password string) (string, error) {
	out, err := bcrypt.GenerateFromPassword([]byte(password), h.cost)
	if err != nil {
		return "", err
	}
	return string(out), nil
}

// Verify reports whether password matches hash.
func (h *BcryptHasher) Verify(hash, password string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

// RandomTokenGenerator makes opaque session tokens: 32 random bytes, base64url.
type RandomTokenGenerator struct{}

var _ app.TokenGenerator = RandomTokenGenerator{}

// NewTokenGenerator returns the production token generator.
func NewTokenGenerator() RandomTokenGenerator { return RandomTokenGenerator{} }

// NewToken returns a fresh 32-byte token in base64url without padding.
func (RandomTokenGenerator) NewToken() (string, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b[:]), nil
}
