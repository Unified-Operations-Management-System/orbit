package infra

import (
	"bytes"
	"context"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// MemoryCredentialStore keeps password hashes in memory, for unit tests.
type MemoryCredentialStore struct {
	mu     sync.Mutex
	hashes map[domain.MemberID]string
}

var _ domain.CredentialStore = (*MemoryCredentialStore)(nil)

// NewMemoryCredentialStore returns an empty credential store.
func NewMemoryCredentialStore() *MemoryCredentialStore {
	return &MemoryCredentialStore{hashes: map[domain.MemberID]string{}}
}

func (s *MemoryCredentialStore) GetPasswordHash(_ context.Context, member domain.MemberID) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	hash, ok := s.hashes[member]
	if !ok {
		return "", domain.ErrNotFound
	}
	return hash, nil
}

func (s *MemoryCredentialStore) SetPasswordHash(_ context.Context, member domain.MemberID, hash string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.hashes[member] = hash
	return nil
}

// MemorySessionStore keeps sessions in memory, for unit tests.
type MemorySessionStore struct {
	mu       sync.Mutex
	sessions map[domain.SessionID]domain.Session
}

var _ domain.SessionStore = (*MemorySessionStore)(nil)

// NewMemorySessionStore returns an empty session store.
func NewMemorySessionStore() *MemorySessionStore {
	return &MemorySessionStore{sessions: map[domain.SessionID]domain.Session{}}
}

func (s *MemorySessionStore) Create(_ context.Context, session domain.Session) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	session.TokenHash = slices.Clone(session.TokenHash)
	s.sessions[session.ID] = session
	return nil
}

func (s *MemorySessionStore) GetByTokenHash(_ context.Context, hash []byte) (domain.Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, session := range s.sessions {
		if bytes.Equal(session.TokenHash, hash) {
			session.TokenHash = slices.Clone(session.TokenHash)
			return session, nil
		}
	}
	return domain.Session{}, domain.ErrNotFound
}

func (s *MemorySessionStore) Revoke(_ context.Context, id domain.SessionID, at time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if session, ok := s.sessions[id]; ok {
		session.Revoke(at)
		s.sessions[id] = session
	}
	return nil
}

func (s *MemorySessionStore) RevokeByMember(_ context.Context, member domain.MemberID, at time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, session := range s.sessions {
		if session.MemberID == member {
			session.Revoke(at)
			s.sessions[id] = session
		}
	}
	return nil
}

// MemoryPolicyStore keeps sign-in policies in memory, for unit tests.
type MemoryPolicyStore struct {
	mu       sync.Mutex
	policies map[domain.OrgID]domain.AuthPolicy
}

var _ domain.PolicyStore = (*MemoryPolicyStore)(nil)

// NewMemoryPolicyStore returns a store where every organization has the default
// policy.
func NewMemoryPolicyStore() *MemoryPolicyStore {
	return &MemoryPolicyStore{policies: map[domain.OrgID]domain.AuthPolicy{}}
}

func (s *MemoryPolicyStore) Get(_ context.Context, org domain.OrgID) (domain.AuthPolicy, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if policy, ok := s.policies[org]; ok {
		return cloneAuthPolicy(policy), nil
	}
	return domain.DefaultAuthPolicy(), nil
}

func (s *MemoryPolicyStore) Put(_ context.Context, org domain.OrgID, policy domain.AuthPolicy) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.policies[org] = cloneAuthPolicy(policy)
	return nil
}

func cloneAuthPolicy(p domain.AuthPolicy) domain.AuthPolicy {
	out := domain.AuthPolicy{
		Methods:           make(map[domain.Role][]domain.AuthMethod, len(p.Methods)),
		SiteChecks:        make(map[domain.Role][]domain.SiteCheck, len(p.SiteChecks)),
		TrustedCIDRs:      slices.Clone(p.TrustedCIDRs),
		SessionTTLMinutes: maps.Clone(p.SessionTTLMinutes),
	}
	for role, methods := range p.Methods {
		out.Methods[role] = slices.Clone(methods)
	}
	for role, checks := range p.SiteChecks {
		out.SiteChecks[role] = slices.Clone(checks)
	}
	if p.Geofence != nil {
		fence := *p.Geofence
		out.Geofence = &fence
	}
	return out
}
