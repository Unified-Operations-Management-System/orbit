package infra

import (
	"context"
	"errors"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// SessionAuthenticator verifies an opaque session token: it hashes the token,
// looks the session up, and returns the member if the session is live and the
// membership is Active.
type SessionAuthenticator struct {
	sessions domain.SessionStore
	members  domain.MemberRepository
	org      domain.OrgID
	clock    app.Clock
}

var _ app.Authenticator = (*SessionAuthenticator)(nil)

// NewSessionAuthenticator returns an authenticator for one organization.
func NewSessionAuthenticator(sessions domain.SessionStore, members domain.MemberRepository, org domain.OrgID, clock app.Clock) *SessionAuthenticator {
	return &SessionAuthenticator{sessions: sessions, members: members, org: org, clock: clock}
}

// Authenticate returns the session's member, or app.ErrUnauthenticated.
func (a *SessionAuthenticator) Authenticate(ctx context.Context, token string) (app.Principal, error) {
	if token == "" {
		return app.Principal{}, app.ErrUnauthenticated
	}
	session, err := a.sessions.GetByTokenHash(ctx, domain.HashToken(token))
	if err != nil {
		if errors.Is(err, domain.ErrNotFound) {
			return app.Principal{}, app.ErrUnauthenticated
		}
		return app.Principal{}, err
	}
	if !session.Active(a.clock.Now()) {
		return app.Principal{}, app.ErrUnauthenticated
	}
	member, err := a.members.GetByID(ctx, a.org, session.MemberID)
	if err != nil {
		if errors.Is(err, domain.ErrNotFound) {
			return app.Principal{}, app.ErrUnauthenticated
		}
		return app.Principal{}, err
	}
	if member.Status != domain.StatusActive {
		return app.Principal{}, app.ErrUnauthenticated
	}
	return app.Principal{
		MemberID: member.ID,
		OrgID:    member.OrgID,
		Role:     member.Role,
		Email:    member.Email,
		Name:     member.Name,
		TeamID:   member.TeamID,
	}, nil
}

// ChainAuthenticator tries each authenticator in order and returns the first
// that accepts the token. Development chains sessions with dev:<role> tokens;
// production uses sessions alone.
type ChainAuthenticator struct {
	auths []app.Authenticator
}

var _ app.Authenticator = ChainAuthenticator{}

// NewChainAuthenticator returns an authenticator that tries auths in order.
func NewChainAuthenticator(auths ...app.Authenticator) ChainAuthenticator {
	return ChainAuthenticator{auths: auths}
}

// Authenticate returns the first principal any authenticator accepts.
func (c ChainAuthenticator) Authenticate(ctx context.Context, token string) (app.Principal, error) {
	for _, auth := range c.auths {
		if p, err := auth.Authenticate(ctx, token); err == nil {
			return p, nil
		}
	}
	return app.Principal{}, app.ErrUnauthenticated
}
