package infra

import (
	"context"
	"sort"
	"sync"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// MemoryTeamRepository is an in-memory domain.TeamRepository for unit tests.
type MemoryTeamRepository struct {
	mu    sync.RWMutex
	teams map[domain.TeamID]domain.Team
}

var _ domain.TeamRepository = (*MemoryTeamRepository)(nil)

// NewMemoryTeamRepository returns a repository seeded with teams.
func NewMemoryTeamRepository(seed ...domain.Team) *MemoryTeamRepository {
	r := &MemoryTeamRepository{teams: make(map[domain.TeamID]domain.Team, len(seed))}
	for _, t := range seed {
		r.teams[t.ID] = t
	}
	return r
}

// ListByOrg returns copies of org's teams sorted by name.
func (r *MemoryTeamRepository) ListByOrg(_ context.Context, org domain.OrgID) ([]domain.Team, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]domain.Team, 0, len(r.teams))
	for _, t := range r.teams {
		if t.OrgID == org {
			out = append(out, t)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}
