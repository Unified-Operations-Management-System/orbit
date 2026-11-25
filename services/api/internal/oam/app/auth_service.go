package app

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"net/netip"
	"strings"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// ErrSignInFailed is the single answer to every rejected sign-in. It never says
// which factor failed, so it can't be used to probe accounts.
var ErrSignInFailed = errors.New("sign-in failed")

// SignInInput is a sign-in attempt as submitted by a caller.
type SignInInput struct {
	Method   string
	Email    string
	Password string
	ClientIP string
	Location *domain.Location
}

// AuthService implements sign-in with the organization's policy, the sessions
// those sign-ins create, and the policy itself.
type AuthService struct {
	members     domain.MemberRepository
	credentials domain.CredentialStore
	sessions    domain.SessionStore
	policies    domain.PolicyStore
	audit       domain.AuditLog
	tx          TxRunner
	hasher      PasswordHasher
	tokens      TokenGenerator
	clock       Clock
	newID       IDGenerator
	org         domain.OrgID
}

// AuthDeps are AuthService's collaborators.
type AuthDeps struct {
	Members     domain.MemberRepository
	Credentials domain.CredentialStore
	Sessions    domain.SessionStore
	Policies    domain.PolicyStore
	Audit       domain.AuditLog
	Tx          TxRunner
	Hasher      PasswordHasher
	Tokens      TokenGenerator
	Clock       Clock
	NewID       IDGenerator
	Org         domain.OrgID
}

// NewAuthService wires an AuthService from its collaborators.
func NewAuthService(d AuthDeps) *AuthService {
	return &AuthService{
		members: d.Members, credentials: d.Credentials, sessions: d.Sessions, policies: d.Policies,
		audit: d.Audit, tx: d.Tx, hasher: d.Hasher, tokens: d.Tokens, clock: d.Clock, newID: d.NewID, org: d.Org,
	}
}

// SignIn verifies a sign-in attempt against the organization's policy and, on
// success, records a session. Every rejection returns ErrSignInFailed; the
// attempt is audited either way.
func (s *AuthService) SignIn(ctx context.Context, in SignInInput) (string, domain.Session, domain.Member, error) {
	var zero domain.Session
	fail := func(member *domain.Member) (string, domain.Session, domain.Member, error) {
		actor := domain.MemberID("")
		email := strings.ToLower(strings.TrimSpace(in.Email))
		if member != nil {
			actor, email = member.ID, string(member.Email)
		}
		_ = s.record(ctx, actor, domain.AuditSignInFailed,
			fmt.Sprintf("Failed %s sign-in for %s", in.Method, email))
		return "", zero, domain.Member{}, ErrSignInFailed
	}

	method, err := domain.ParseAuthMethod(in.Method)
	if err != nil {
		return fail(nil)
	}
	email, err := domain.ParseEmail(in.Email)
	if err != nil {
		return fail(nil)
	}
	member, err := s.members.GetByEmail(ctx, s.org, email)
	if err != nil {
		if errors.Is(err, domain.ErrNotFound) {
			return fail(nil)
		}
		return "", zero, domain.Member{}, err
	}
	if member.Status != domain.StatusActive {
		return fail(&member)
	}
	policy, err := s.policies.Get(ctx, s.org)
	if err != nil {
		return "", zero, domain.Member{}, err
	}
	if !policy.Allowed(member.Role, method) {
		return fail(&member)
	}
	if !policy.SatisfiesSite(member.Role, domain.SiteInput{IP: parseIP(in.ClientIP), Location: in.Location}) {
		return fail(&member)
	}
	// Badge sign-in needs the badge readers, which land in a later phase.
	if method != domain.AuthMethodPassword {
		return fail(&member)
	}
	hash, err := s.credentials.GetPasswordHash(ctx, member.ID)
	if err != nil {
		if errors.Is(err, domain.ErrNotFound) {
			return fail(&member)
		}
		return "", zero, domain.Member{}, err
	}
	if !s.hasher.Verify(hash, in.Password) {
		return fail(&member)
	}

	token, err := s.tokens.NewToken()
	if err != nil {
		return "", zero, domain.Member{}, fmt.Errorf("generate session token: %w", err)
	}
	now := s.clock.Now()
	session := domain.Session{
		ID:        sessionID(token),
		TokenHash: domain.HashToken(token),
		MemberID:  member.ID,
		Method:    method,
		CreatedAt: now,
		ExpiresAt: now.Add(policy.SessionTTLOf(method)),
	}
	err = s.tx.WithinTx(ctx, func(ctx context.Context) error {
		if err := s.sessions.Create(ctx, session); err != nil {
			return err
		}
		return s.record(ctx, member.ID, domain.AuditSignedIn,
			fmt.Sprintf("Signed in as %s with %s", member.Email, method))
	})
	if err != nil {
		return "", zero, domain.Member{}, err
	}
	return token, session, member, nil
}

// SetPassword hashes plain and stores it as the member's password. It backs
// the CredentialSetter port, so accepting an invite with a password lets the
// member sign in once approved.
func (s *AuthService) SetPassword(ctx context.Context, member domain.MemberID, plain string) error {
	if len(plain) < MinPasswordLength {
		return domain.ValidationError{Field: "password", Message: "must be at least 8 characters"}
	}
	hash, err := s.hasher.Hash(plain)
	if err != nil {
		return err
	}
	return s.credentials.SetPasswordHash(ctx, member, hash)
}

// MinPasswordLength is the shortest password SetPassword accepts.
const MinPasswordLength = 8

var _ CredentialSetter = (*AuthService)(nil)

// SignOut revokes the session behind token. An absent, unknown or already ended
// session is a no-op, so signing out twice is safe.
func (s *AuthService) SignOut(ctx context.Context, token string) error {
	if token == "" {
		return nil
	}
	session, err := s.sessions.GetByTokenHash(ctx, domain.HashToken(token))
	if err != nil {
		if errors.Is(err, domain.ErrNotFound) {
			return nil
		}
		return err
	}
	return s.sessions.Revoke(ctx, session.ID, s.clock.Now())
}

// MethodsFor returns every method the sign-in screen may offer. The email is
// deliberately not used: the answer must be the same whether or not it belongs
// to a member, so it can't be used to find out who has an account.
func (s *AuthService) MethodsFor(ctx context.Context, _ string) ([]domain.AuthMethod, error) {
	policy, err := s.policies.Get(ctx, s.org)
	if err != nil {
		return nil, err
	}
	return policy.AllMethods(), nil
}

// GetPolicy returns the organization's sign-in policy. Owner only.
func (s *AuthService) GetPolicy(ctx context.Context, p Principal) (domain.AuthPolicy, error) {
	if p.Role != domain.RoleOwner {
		return domain.AuthPolicy{}, domain.ErrForbidden
	}
	return s.policies.Get(ctx, p.OrgID)
}

// UpdatePolicy replaces the organization's sign-in policy and records who did
// it. Owner only, so nobody can widen their own sign-in rules.
func (s *AuthService) UpdatePolicy(ctx context.Context, p Principal, policy domain.AuthPolicy) (domain.AuthPolicy, error) {
	if p.Role != domain.RoleOwner {
		return domain.AuthPolicy{}, domain.ErrForbidden
	}
	if err := policy.Validate(); err != nil {
		return domain.AuthPolicy{}, err
	}
	err := s.tx.WithinTx(ctx, func(ctx context.Context) error {
		if err := s.policies.Put(ctx, p.OrgID, policy); err != nil {
			return err
		}
		return s.record(ctx, p.MemberID, domain.AuditAuthPolicyUpdated, "Updated the sign-in policy")
	})
	if err != nil {
		return domain.AuthPolicy{}, err
	}
	return s.policies.Get(ctx, p.OrgID)
}

func (s *AuthService) record(ctx context.Context, actor domain.MemberID, action domain.AuditAction, summary string) error {
	return s.audit.Record(ctx, domain.AuditEntry{
		ID: "a-" + strings.TrimPrefix(string(s.newID()), "m-"), OrgID: s.org, At: s.clock.Now(),
		ActorID: actor, Action: action, Summary: summary,
	})
}

// parseIP accepts the bare address the transport reports. An invalid address
// stays invalid, which fails any network check.
func parseIP(s string) netip.Addr {
	ip, err := netip.ParseAddr(strings.TrimSpace(s))
	if err != nil {
		return netip.Addr{}
	}
	return ip
}

// sessionID derives a stable ID from the token hash. The token is already unique,
// so no separate random ID is needed.
func sessionID(token string) domain.SessionID {
	return domain.SessionID("s-" + hex.EncodeToString(domain.HashToken(token)[:6]))
}
