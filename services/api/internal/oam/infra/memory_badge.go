package infra

import (
	"context"
	"sort"
	"sync"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// MemoryBadgeStore keeps one organization's badges in memory, for unit tests.
type MemoryBadgeStore struct {
	mu     sync.Mutex
	org    domain.OrgID
	badges map[domain.MemberID]domain.Badge
}

var _ domain.BadgeStore = (*MemoryBadgeStore)(nil)

// NewMemoryBadgeStore returns an empty store for one organization.
func NewMemoryBadgeStore(org domain.OrgID) *MemoryBadgeStore {
	return &MemoryBadgeStore{org: org, badges: map[domain.MemberID]domain.Badge{}}
}

func (s *MemoryBadgeStore) GetByMember(_ context.Context, org domain.OrgID, member domain.MemberID) (domain.Badge, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	badge, ok := s.badges[member]
	if org != s.org || !ok {
		return domain.Badge{}, domain.ErrNotFound
	}
	return badge, nil
}

func (s *MemoryBadgeStore) GetBySecretHash(_ context.Context, org domain.OrgID, hash string) (domain.Badge, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if org != s.org {
		return domain.Badge{}, domain.ErrNotFound
	}
	for _, badge := range s.badges {
		if badge.SecretHash == hash {
			return badge, nil
		}
	}
	return domain.Badge{}, domain.ErrNotFound
}

func (s *MemoryBadgeStore) GetByNFCUIDHash(_ context.Context, org domain.OrgID, hash string) (domain.Badge, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if org != s.org {
		return domain.Badge{}, domain.ErrNotFound
	}
	for _, badge := range s.badges {
		if hash != "" && badge.NFCUIDHash == hash {
			return badge, nil
		}
	}
	return domain.Badge{}, domain.ErrNotFound
}

func (s *MemoryBadgeStore) Save(_ context.Context, badge domain.Badge) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.badges[badge.MemberID] = badge
	return nil
}

func (s *MemoryBadgeStore) RecordFailure(_ context.Context, org domain.OrgID, id domain.BadgeID, maxFailures int, now time.Time, lockFor time.Duration) (domain.BadgeFailure, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	badge, ok := s.badgeByID(org, id)
	if !ok {
		return domain.BadgeFailure{}, domain.ErrNotFound
	}
	if badge.Locked(now) {
		return domain.BadgeFailure{FailedAttempts: badge.FailedAttempts, LockedUntil: badge.LockedUntil}, nil
	}
	badge.FailedAttempts, badge.LockedUntil = domain.NextFailure(
		badge.FailedAttempts, badge.LockedUntil, now, maxFailures, lockFor)
	s.badges[badge.MemberID] = badge
	return domain.BadgeFailure{
		FailedAttempts: badge.FailedAttempts, LockedUntil: badge.LockedUntil,
		LockedNow: badge.Locked(now),
	}, nil
}

func (s *MemoryBadgeStore) ResetFailures(_ context.Context, org domain.OrgID, id domain.BadgeID) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	badge, ok := s.badgeByID(org, id)
	if !ok {
		return domain.ErrNotFound
	}
	badge.ResetFailures()
	s.badges[badge.MemberID] = badge
	return nil
}

// badgeByID finds a badge in org. Callers hold the mutex.
func (s *MemoryBadgeStore) badgeByID(org domain.OrgID, id domain.BadgeID) (domain.Badge, bool) {
	if org != s.org {
		return domain.Badge{}, false
	}
	for _, badge := range s.badges {
		if badge.ID == id {
			return badge, true
		}
	}
	return domain.Badge{}, false
}

// MemoryKioskDeviceStore keeps devices in memory, for unit tests.
type MemoryKioskDeviceStore struct {
	mu      sync.Mutex
	devices map[domain.KioskDeviceID]domain.KioskDevice
}

var _ domain.KioskDeviceStore = (*MemoryKioskDeviceStore)(nil)

// NewMemoryKioskDeviceStore returns an empty device store.
func NewMemoryKioskDeviceStore() *MemoryKioskDeviceStore {
	return &MemoryKioskDeviceStore{devices: map[domain.KioskDeviceID]domain.KioskDevice{}}
}

func (s *MemoryKioskDeviceStore) Save(_ context.Context, device domain.KioskDevice) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.devices[device.ID] = device
	return nil
}

func (s *MemoryKioskDeviceStore) ListByOrg(_ context.Context, org domain.OrgID) ([]domain.KioskDevice, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]domain.KioskDevice, 0, len(s.devices))
	for _, device := range s.devices {
		if device.OrgID == org && device.Active() {
			out = append(out, device)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].CreatedAt.Before(out[j].CreatedAt)
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

func (s *MemoryKioskDeviceStore) GetByID(_ context.Context, org domain.OrgID, id domain.KioskDeviceID) (domain.KioskDevice, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	device, ok := s.devices[id]
	if !ok || device.OrgID != org {
		return domain.KioskDevice{}, domain.ErrNotFound
	}
	return device, nil
}

func (s *MemoryKioskDeviceStore) GetByTokenHash(_ context.Context, org domain.OrgID, hash string) (domain.KioskDevice, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, device := range s.devices {
		if device.OrgID == org && device.TokenHash == hash {
			return device, nil
		}
	}
	return domain.KioskDevice{}, domain.ErrNotFound
}
