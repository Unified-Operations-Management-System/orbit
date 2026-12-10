package infra

import (
	"context"
	"maps"
	"sort"
	"sync"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// MemoryInviteRepository keeps invite tokens in memory, for unit tests. It also
// knows the display names of the seeded organizations.
type MemoryInviteRepository struct {
	mu       sync.Mutex
	invites  map[string]domain.Invite
	orgNames map[domain.OrgID]string
}

var _ domain.InviteRepository = (*MemoryInviteRepository)(nil)

// NewMemoryInviteRepository returns a repository knowing orgNames' display names.
func NewMemoryInviteRepository(orgNames map[domain.OrgID]string) *MemoryInviteRepository {
	return &MemoryInviteRepository{
		invites:  make(map[string]domain.Invite),
		orgNames: maps.Clone(orgNames),
	}
}

// Save inserts or updates i by ID.
func (r *MemoryInviteRepository) Save(_ context.Context, i domain.Invite) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.invites[i.ID] = i
	return nil
}

// ListByMember returns the member's invites, newest first.
func (r *MemoryInviteRepository) ListByMember(_ context.Context, org domain.OrgID, member domain.MemberID) ([]domain.Invite, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []domain.Invite
	for _, i := range r.invites {
		if i.OrgID == org && i.MemberID == member {
			out = append(out, i)
		}
	}
	sort.Slice(out, func(a, b int) bool { return out[a].CreatedAt.After(out[b].CreatedAt) })
	return out, nil
}

// MarkUsed atomically marks the invite used at at, but only while it is still
// unused and unrevoked; it reports whether the claim succeeded, so two racing
// acceptances cannot both take the same token.
func (r *MemoryInviteRepository) MarkUsed(_ context.Context, id string, at time.Time) (bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	i, ok := r.invites[id]
	if !ok || i.UsedAt != nil || i.RevokedAt != nil {
		return false, nil
	}
	i.UsedAt = &at
	r.invites[id] = i
	return true, nil
}

// GetByTokenHash returns the invite with hash h, or ErrNotFound.
func (r *MemoryInviteRepository) GetByTokenHash(_ context.Context, h domain.TokenHash) (domain.Invite, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, i := range r.invites {
		if i.TokenHash == h {
			return i, nil
		}
	}
	return domain.Invite{}, domain.ErrNotFound
}

// OrgName returns the organization's display name, or ErrNotFound.
func (r *MemoryInviteRepository) OrgName(_ context.Context, org domain.OrgID) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	name, ok := r.orgNames[org]
	if !ok {
		return "", domain.ErrNotFound
	}
	return name, nil
}
