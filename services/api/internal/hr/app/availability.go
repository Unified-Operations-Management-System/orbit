package app

import (
	"context"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// ---------- SCRUM-12 Employee submits availability ----------
//
// Employees set which days and hours they can work. Supervisors see it on the schedule and
// can't put a shift outside it; days nobody set are open all day.

// Availability returns a member's week: the caller's own when member is empty, else anyone
// the caller may see (their team for a supervisor, everyone for the owner and HR).
func (s *Service) Availability(ctx context.Context, p Principal, member oam.MemberID) (domain.Availability, error) {
	if member == "" || member == p.MemberID {
		return s.d.Availability.Get(ctx, p.OrgID, p.MemberID)
	}
	if _, err := s.person(ctx, p, member); err != nil {
		return domain.Availability{}, err
	}
	return s.d.Availability.Get(ctx, p.OrgID, member)
}

// SetAvailability replaces the caller's own week. Shifts already on the schedule stay;
// the supervisor sees the new limits next time they plan.
func (s *Service) SetAvailability(ctx context.Context, p Principal, days []domain.DayAvailability) (domain.Availability, error) {
	if err := domain.ValidateDays(days); err != nil {
		return domain.Availability{}, err
	}
	now := s.d.Clock.Now()
	a := domain.FullAvailability(p.OrgID, p.MemberID, p.Name)
	a.UpdatedAt = &now
	for _, d := range days {
		if !d.Available {
			d.From, d.To = 0, 0
		}
		a.Days[domain.IsoDay(d.Weekday)-1] = d
	}
	err := s.d.Tx.WithinTx(ctx, func(ctx context.Context) error { return s.d.Availability.Save(ctx, a) })
	return a, err
}

// checkAvailability refuses a shift outside the employee's availability.
func (s *Service) checkAvailability(ctx context.Context, sh domain.Shift, settings domain.Settings) error {
	a, err := s.d.Availability.Get(ctx, sh.OrgID, sh.MemberID)
	if err != nil {
		return err
	}
	if day, ok := a.Fits(sh.StartsAt, sh.EndsAt, settings.Timezone); !ok {
		return domain.UnavailableError{Name: a.MemberName, Day: day}
	}
	return nil
}
