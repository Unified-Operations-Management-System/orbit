package app

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"sync"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// ErrSignInFailed is the single answer to every rejected sign-in. It never says
// which factor failed, so it can't be used to probe accounts.
var ErrSignInFailed = errors.New("sign-in failed")

// SignInInput is a sign-in attempt as submitted by a caller.
type SignInInput struct {
	Method    string
	Email     string
	Password  string
	BadgeCode string
	NFCUID    string
	PIN       string
	// KioskDevice is the raw X-Orbit-Kiosk token; only its hash is looked up.
	KioskDevice string
	ClientIP    string
	Location    *domain.Location
}

// AuthService implements sign-in with the organization's policy, the sessions
// those sign-ins create, badges, kiosk tablets and the policy itself.
type AuthService struct {
	members      domain.MemberRepository
	credentials  domain.CredentialStore
	sessions     domain.SessionStore
	policies     domain.PolicyStore
	badges       domain.BadgeStore
	devices      domain.KioskDeviceStore
	audit        domain.AuditLog
	tx           TxRunner
	hasher       PasswordHasher
	tokens       TokenGenerator
	clock        Clock
	newID        IDGenerator
	org          domain.OrgID
	limiter      *SignInLimiter
	failureAudit *failureAuditBudget
	dummyOnce    sync.Once
	dummyHash    string
}

// AuthDeps are AuthService's collaborators.
type AuthDeps struct {
	Members     domain.MemberRepository
	Credentials domain.CredentialStore
	Sessions    domain.SessionStore
	Policies    domain.PolicyStore
	Badges      domain.BadgeStore
	Devices     domain.KioskDeviceStore
	Audit       domain.AuditLog
	Tx          TxRunner
	Hasher      PasswordHasher
	Tokens      TokenGenerator
	Clock       Clock
	NewID       IDGenerator
	Org         domain.OrgID
	// Limiter is the sign-in rate limiter. Nil falls back to the default
	// production budget (see DefaultSignInLimiter).
	Limiter *SignInLimiter
}

// NewAuthService wires an AuthService from its collaborators.
func NewAuthService(d AuthDeps) *AuthService {
	limiter := d.Limiter
	if limiter == nil {
		limiter = DefaultSignInLimiter(d.Clock)
	}
	return &AuthService{
		members: d.Members, credentials: d.Credentials, sessions: d.Sessions, policies: d.Policies,
		badges: d.Badges, devices: d.Devices,
		audit: d.Audit, tx: d.Tx, hasher: d.Hasher, tokens: d.Tokens, clock: d.Clock, newID: d.NewID, org: d.Org,
		limiter:      limiter,
		failureAudit: &failureAuditBudget{clock: d.Clock, max: failureAuditMax, window: failureAuditWindow},
	}
}

// SignIn verifies a sign-in attempt against the organization's policy and, on
// success, records a session. Every rejection returns ErrSignInFailed; the
// attempt is audited either way. Badge methods also require a live kiosk device.
func (s *AuthService) SignIn(ctx context.Context, in SignInInput) (string, domain.Session, domain.Member, error) {
	method, err := domain.ParseAuthMethod(in.Method)
	if err != nil {
		return s.reject(ctx, nil, "unknown", in.Email)
	}
	device, err := s.kioskDevice(ctx, in.KioskDevice)
	if err != nil {
		return "", domain.Session{}, domain.Member{}, err
	}
	if method == domain.AuthMethodBadgeQR || method == domain.AuthMethodBadgeNFC {
		return s.signInBadge(ctx, in, method, device)
	}
	return s.signInPassword(ctx, in, method, device)
}

// signInPassword verifies email + password, then starts a session. It also
// enforces the per-IP+email attempt budget, refusing with a RateLimitedError
// before any lookup or bcrypt work happens.
func (s *AuthService) signInPassword(ctx context.Context, in SignInInput, method domain.AuthMethod, device *domain.KioskDevice) (string, domain.Session, domain.Member, error) {
	email, err := domain.ParseEmail(in.Email)
	if err != nil {
		return s.reject(ctx, nil, method, in.Email)
	}
	if allowed, retryAfter := s.limiter.Allow(in.ClientIP, string(email)); !allowed {
		return "", domain.Session{}, domain.Member{}, RateLimitedError{RetryAfter: retryAfter}
	}
	token, session, member, err := s.signInPasswordChecked(ctx, in, method, device, email)
	if err != nil && errors.Is(err, ErrSignInFailed) {
		s.limiter.RecordFailure(in.ClientIP, string(email))
	}
	return token, session, member, err
}

// signInPasswordChecked verifies a password for a known, parseable email.
func (s *AuthService) signInPasswordChecked(ctx context.Context, in SignInInput, method domain.AuthMethod, device *domain.KioskDevice, email domain.Email) (string, domain.Session, domain.Member, error) {
	member, err := s.members.GetByEmail(ctx, s.org, email)
	if err != nil {
		if errors.Is(err, domain.ErrNotFound) {
			// Unknown member: still pay the bcrypt cost against a dummy hash so
			// the response time cannot reveal whether the email exists.
			s.hasher.Verify(s.dummyPasswordHash(), in.Password)
			return s.reject(ctx, nil, method, string(email))
		}
		return "", domain.Session{}, domain.Member{}, err
	}
	if member.Status != domain.StatusActive {
		return s.reject(ctx, &member, method, string(member.Email))
	}
	policy, err := s.policies.Get(ctx, s.org)
	if err != nil {
		return "", domain.Session{}, domain.Member{}, err
	}
	if !policy.Allowed(member.Role, method) {
		return s.reject(ctx, &member, method, string(member.Email))
	}
	if !policy.SatisfiesSite(member.Role, domain.SiteInput{IP: parseIP(in.ClientIP), Location: in.Location, KioskDevice: device != nil}) {
		return s.reject(ctx, &member, method, string(member.Email))
	}
	hash, err := s.credentials.GetPasswordHash(ctx, member.ID)
	if err != nil {
		if errors.Is(err, domain.ErrNotFound) {
			// Member with no stored credential: pay the bcrypt cost too.
			s.hasher.Verify(s.dummyPasswordHash(), in.Password)
			return s.reject(ctx, &member, method, string(member.Email))
		}
		return "", domain.Session{}, domain.Member{}, err
	}
	if !s.hasher.Verify(hash, in.Password) {
		return s.reject(ctx, &member, method, string(member.Email))
	}
	return s.startSession(ctx, member, method, policy)
}

// signInBadge verifies a QR secret or NFC UID plus the member's PIN. A live kiosk
// device is required: the shared tablet is what makes badge sign-in trustworthy.
func (s *AuthService) signInBadge(ctx context.Context, in SignInInput, method domain.AuthMethod, device *domain.KioskDevice) (string, domain.Session, domain.Member, error) {
	if device == nil {
		return s.reject(ctx, nil, method, "")
	}
	var (
		badge domain.Badge
		err   error
	)
	switch method {
	case domain.AuthMethodBadgeQR:
		if in.BadgeCode == "" {
			return s.reject(ctx, nil, method, "")
		}
		badge, err = s.badges.GetBySecretHash(ctx, s.org, domain.HashSecret(in.BadgeCode))
	case domain.AuthMethodBadgeNFC:
		uid, nerr := domain.NormalizeNFCUID(in.NFCUID)
		if nerr != nil {
			return s.reject(ctx, nil, method, "")
		}
		badge, err = s.badges.GetByNFCUIDHash(ctx, s.org, domain.HashSecret(uid))
	}
	if err != nil {
		if errors.Is(err, domain.ErrNotFound) {
			return s.reject(ctx, nil, method, "")
		}
		return "", domain.Session{}, domain.Member{}, err
	}
	if !badge.Active() {
		return s.reject(ctx, nil, method, "")
	}
	member, err := s.members.GetByID(ctx, s.org, badge.MemberID)
	if err != nil {
		if errors.Is(err, domain.ErrNotFound) {
			return s.reject(ctx, nil, method, "")
		}
		return "", domain.Session{}, domain.Member{}, err
	}
	if member.Status != domain.StatusActive {
		return s.reject(ctx, &member, method, string(member.Email))
	}
	policy, err := s.policies.Get(ctx, s.org)
	if err != nil {
		return "", domain.Session{}, domain.Member{}, err
	}
	if !policy.Allowed(member.Role, method) {
		return s.reject(ctx, &member, method, string(member.Email))
	}
	if !policy.SatisfiesSite(member.Role, domain.SiteInput{IP: parseIP(in.ClientIP), Location: in.Location, KioskDevice: true}) {
		return s.reject(ctx, &member, method, string(member.Email))
	}
	now := s.clock.Now()
	if badge.Locked(now) {
		return s.reject(ctx, &member, method, string(member.Email))
	}
	if _, err := domain.ParsePIN(in.PIN); err != nil || !s.hasher.Verify(badge.PINHash, in.PIN) {
		failure, err := s.badges.RecordFailure(ctx, s.org, badge.ID, domain.MaxPinFailures, now, domain.PinLockDuration)
		if err != nil {
			return "", domain.Session{}, domain.Member{}, err
		}
		if failure.LockedNow {
			_ = s.record(ctx, member.ID, domain.AuditBadgeLocked,
				fmt.Sprintf("Locked the badge for %s after %d wrong PINs", member.Email, domain.MaxPinFailures))
		}
		return s.reject(ctx, &member, method, string(member.Email))
	}
	if err := s.badges.ResetFailures(ctx, s.org, badge.ID); err != nil {
		return "", domain.Session{}, domain.Member{}, err
	}
	return s.startSession(ctx, member, method, policy)
}

// KioskDeviceByToken resolves a device token so a tablet can check its
// registration before storing it. An absent, unknown or revoked token yields
// ErrNotFound.
func (s *AuthService) KioskDeviceByToken(ctx context.Context, token string) (domain.KioskDevice, error) {
	device, err := s.kioskDevice(ctx, token)
	if err != nil {
		return domain.KioskDevice{}, err
	}
	if device == nil {
		return domain.KioskDevice{}, domain.ErrNotFound
	}
	return *device, nil
}

// kioskDevice resolves the X-Orbit-Kiosk token, returning nil when it is absent,
// unknown or revoked. Callers treat nil as "no trusted kiosk".
func (s *AuthService) kioskDevice(ctx context.Context, token string) (*domain.KioskDevice, error) {
	if token == "" {
		return nil, nil
	}
	device, err := s.devices.GetByTokenHash(ctx, s.org, domain.HashSecret(token))
	if err != nil {
		if errors.Is(err, domain.ErrNotFound) {
			return nil, nil
		}
		return nil, err
	}
	if !device.Active() {
		return nil, nil
	}
	return &device, nil
}

// startSession creates the session and records the successful sign-in.
func (s *AuthService) startSession(ctx context.Context, member domain.Member, method domain.AuthMethod, policy domain.AuthPolicy) (string, domain.Session, domain.Member, error) {
	token, err := s.tokens.NewToken()
	if err != nil {
		return "", domain.Session{}, domain.Member{}, fmt.Errorf("generate session token: %w", err)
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
		return "", domain.Session{}, domain.Member{}, err
	}
	return token, session, member, nil
}

// reject audits a refused sign-in and returns the single generic error. The
// audit write is capped per window so a flood of failures cannot drown the
// writer; the refusal itself is never skipped.
func (s *AuthService) reject(ctx context.Context, member *domain.Member, method domain.AuthMethod, subject string) (string, domain.Session, domain.Member, error) {
	actor := domain.MemberID("")
	if member != nil {
		actor, subject = member.ID, string(member.Email)
	}
	if subject = strings.TrimSpace(subject); subject == "" {
		subject = "an unknown caller"
	}
	if s.failureAudit.allow() {
		_ = s.record(ctx, actor, domain.AuditSignInFailed,
			fmt.Sprintf("Failed %s sign-in for %s", method, subject))
	}
	return "", domain.Session{}, domain.Member{}, ErrSignInFailed
}

// dummyPassword is the password nobody uses; only its hash is ever verified, to
// keep the unknown-member path's timing indistinguishable from a wrong password.
const dummyPassword = "orbit-dummy-password-3f9a1c"

// dummyPasswordHash returns a hash of a password nobody uses, computing it once.
func (s *AuthService) dummyPasswordHash() string {
	s.dummyOnce.Do(func() {
		if h, err := s.hasher.Hash(dummyPassword); err == nil {
			s.dummyHash = h
		}
	})
	return s.dummyHash
}

// SetPassword hashes plain and stores it as the member's password. It backs
// the CredentialSetter port, so accepting an invite with a password lets the
// member sign in once approved. A successful change ends the member's existing
// sessions, so a token issued under the old password stops authenticating.
func (s *AuthService) SetPassword(ctx context.Context, member domain.MemberID, plain string) error {
	if len(plain) < MinPasswordLength {
		return domain.ValidationError{Field: "password", Message: "must be at least 8 characters"}
	}
	hash, err := s.hasher.Hash(plain)
	if err != nil {
		return err
	}
	if err := s.credentials.SetPasswordHash(ctx, member, hash); err != nil {
		return err
	}
	return s.sessions.RevokeByMember(ctx, member, s.clock.Now())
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

// BadgeIssue is a freshly issued badge with its one-time QR secret. The plain
// secret is never stored and cannot be shown again.
type BadgeIssue struct {
	Code  string
	Badge domain.Badge
}

// IssueBadge creates or rotates a member's badge. The QR secret is generated
// here and returned once; the old secret and any old NFC tag stop working.
func (s *AuthService) IssueBadge(ctx context.Context, p Principal, memberID domain.MemberID, pin string) (BadgeIssue, error) {
	if err := canManageBadges(p); err != nil {
		return BadgeIssue{}, err
	}
	pin, err := domain.ParsePIN(pin)
	if err != nil {
		return BadgeIssue{}, err
	}
	member, err := s.members.GetByID(ctx, p.OrgID, memberID)
	if err != nil {
		return BadgeIssue{}, err
	}
	if err := canManageOwnersBadge(p, member); err != nil {
		return BadgeIssue{}, err
	}
	code, err := s.tokens.NewToken()
	if err != nil {
		return BadgeIssue{}, fmt.Errorf("generate badge code: %w", err)
	}
	pinHash, err := s.hasher.Hash(pin)
	if err != nil {
		return BadgeIssue{}, err
	}
	now := s.clock.Now()
	badge := domain.Badge{
		ID:         domain.BadgeID("b-" + domain.HashSecret(code)[:12]),
		MemberID:   member.ID,
		SecretHash: domain.HashSecret(code),
		PINHash:    pinHash,
		CreatedAt:  now,
	}
	err = s.tx.WithinTx(ctx, func(ctx context.Context) error {
		if err := s.badges.Save(ctx, badge); err != nil {
			return err
		}
		return s.record(ctx, p.MemberID, domain.AuditBadgeIssued,
			fmt.Sprintf("Issued a badge for %s", member.Email))
	})
	if err != nil {
		return BadgeIssue{}, err
	}
	return BadgeIssue{Code: code, Badge: badge}, nil
}

// RevokeBadge ends a member's badge. Its QR secret and NFC tag stop working,
// and the member's existing sessions end with it.
func (s *AuthService) RevokeBadge(ctx context.Context, p Principal, memberID domain.MemberID) (domain.Badge, error) {
	if err := canManageBadges(p); err != nil {
		return domain.Badge{}, err
	}
	member, err := s.members.GetByID(ctx, p.OrgID, memberID)
	if err != nil {
		return domain.Badge{}, err
	}
	if err := canManageOwnersBadge(p, member); err != nil {
		return domain.Badge{}, err
	}
	badge, err := s.badges.GetByMember(ctx, p.OrgID, memberID)
	if err != nil {
		return domain.Badge{}, err
	}
	now := s.clock.Now()
	badge.Revoke(now)
	err = s.tx.WithinTx(ctx, func(ctx context.Context) error {
		if err := s.badges.Save(ctx, badge); err != nil {
			return err
		}
		if err := s.sessions.RevokeByMember(ctx, memberID, now); err != nil {
			return err
		}
		return s.record(ctx, p.MemberID, domain.AuditBadgeRevoked,
			fmt.Sprintf("Revoked the badge for %s", memberID))
	})
	if err != nil {
		return domain.Badge{}, err
	}
	return badge, nil
}

// SetBadgeNFC maps an NFC tag to a member's existing badge. The UID is
// normalised, so lower-case and colon-separated readings are the same tag.
func (s *AuthService) SetBadgeNFC(ctx context.Context, p Principal, memberID domain.MemberID, uid string) (domain.Badge, error) {
	if err := canManageBadges(p); err != nil {
		return domain.Badge{}, err
	}
	member, err := s.members.GetByID(ctx, p.OrgID, memberID)
	if err != nil {
		return domain.Badge{}, err
	}
	if err := canManageOwnersBadge(p, member); err != nil {
		return domain.Badge{}, err
	}
	normalised, err := domain.NormalizeNFCUID(uid)
	if err != nil {
		return domain.Badge{}, err
	}
	hash := domain.HashSecret(normalised)
	// The same physical tag cannot belong to two badges.
	if other, err := s.badges.GetByNFCUIDHash(ctx, p.OrgID, hash); err == nil {
		if other.MemberID != memberID {
			return domain.Badge{}, domain.ValidationError{Field: "uid", Message: "is already assigned to another badge"}
		}
	} else if !errors.Is(err, domain.ErrNotFound) {
		return domain.Badge{}, err
	}
	badge, err := s.badges.GetByMember(ctx, p.OrgID, memberID)
	if err != nil {
		return domain.Badge{}, err
	}
	badge.SetNFCUIDHash(hash)
	err = s.tx.WithinTx(ctx, func(ctx context.Context) error {
		if err := s.badges.Save(ctx, badge); err != nil {
			return err
		}
		return s.record(ctx, p.MemberID, domain.AuditBadgeNFCUpdated,
			fmt.Sprintf("Updated the NFC tag for %s", memberID))
	})
	if err != nil {
		return domain.Badge{}, err
	}
	return badge, nil
}

// KioskDeviceIssue is a newly registered tablet with the one-time device token.
type KioskDeviceIssue struct {
	Device domain.KioskDevice
	Token  string
}

// RegisterKioskDevice registers a shared tablet. The token is shown once; only
// its hash is stored, and requests send it as X-Orbit-Kiosk.
func (s *AuthService) RegisterKioskDevice(ctx context.Context, p Principal, name string) (KioskDeviceIssue, error) {
	if err := canManageKiosk(p); err != nil {
		return KioskDeviceIssue{}, err
	}
	token, err := s.tokens.NewToken()
	if err != nil {
		return KioskDeviceIssue{}, fmt.Errorf("generate kiosk token: %w", err)
	}
	now := s.clock.Now()
	device, err := domain.NewKioskDevice(
		domain.KioskDeviceID("k-"+domain.HashSecret(token)[:12]), p.OrgID, name, domain.HashSecret(token), now)
	if err != nil {
		return KioskDeviceIssue{}, err
	}
	err = s.tx.WithinTx(ctx, func(ctx context.Context) error {
		if err := s.devices.Save(ctx, device); err != nil {
			return err
		}
		return s.record(ctx, p.MemberID, domain.AuditKioskDeviceRegistered,
			fmt.Sprintf("Registered kiosk device %s", device.Name))
	})
	if err != nil {
		return KioskDeviceIssue{}, err
	}
	return KioskDeviceIssue{Device: device, Token: token}, nil
}

// ListKioskDevices returns the organization's active tablets, oldest first.
func (s *AuthService) ListKioskDevices(ctx context.Context, p Principal) ([]domain.KioskDevice, error) {
	if err := canManageKiosk(p); err != nil {
		return nil, err
	}
	return s.devices.ListByOrg(ctx, p.OrgID)
}

// RevokeKioskDevice unregisters a tablet; its token stops working immediately.
func (s *AuthService) RevokeKioskDevice(ctx context.Context, p Principal, id domain.KioskDeviceID) (domain.KioskDevice, error) {
	if err := canManageKiosk(p); err != nil {
		return domain.KioskDevice{}, err
	}
	device, err := s.devices.GetByID(ctx, p.OrgID, id)
	if err != nil {
		return domain.KioskDevice{}, err
	}
	device.Revoke(s.clock.Now())
	err = s.tx.WithinTx(ctx, func(ctx context.Context) error {
		if err := s.devices.Save(ctx, device); err != nil {
			return err
		}
		return s.record(ctx, p.MemberID, domain.AuditKioskDeviceRevoked,
			fmt.Sprintf("Revoked kiosk device %s", device.Name))
	})
	if err != nil {
		return domain.KioskDevice{}, err
	}
	return device, nil
}

func canManageBadges(p Principal) error {
	if p.Role != domain.RoleOwner && p.Role != domain.RoleHRAdmin {
		return domain.ErrForbidden
	}
	return nil
}

// canManageOwnersBadge narrows badge management to the owner for the owner's own
// badge, on top of canManageBadges. Otherwise an HR admin could mint the owner a
// badge with a PIN of their choosing and sign in as the owner.
func canManageOwnersBadge(p Principal, member domain.Member) error {
	if member.Role == domain.RoleOwner && p.Role != domain.RoleOwner {
		return domain.ErrForbidden
	}
	return nil
}

func canManageKiosk(p Principal) error {
	if p.Role != domain.RoleOwner {
		return domain.ErrForbidden
	}
	return nil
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
