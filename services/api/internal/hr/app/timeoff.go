package app

import (
	"context"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// ---------- SCRUM-16 Time off: request, withdraw, approve or reject ----------
//
// Anyone asks for their own time off. Their supervisor (or the owner / an HR administrator)
// approves or rejects it, never their own. Pending and approved requests show on the
// schedule; approved ones keep the employee from being scheduled.

// TimeOffInput is a new request for the caller.
type TimeOffInput struct {
	StartsAt, EndsAt time.Time
	Kind             domain.TimeOffKind
	Note             string
}

// TimeOffQuery lists requests the caller may see, optionally by status and date range.
type TimeOffQuery struct {
	Statuses []domain.TimeOffStatus
	From, To time.Time
	MemberID oam.MemberID
}

// ListTimeOff returns requests in the caller's scope. Reviewers also get how many of the
// employee's shifts each request covers, so they know what approving it means.
func (s *Service) ListTimeOff(ctx context.Context, p Principal, q TimeOffQuery) ([]domain.TimeOff, error) {
	out, err := s.d.TimeOff.List(ctx, domain.TimeOffFilter{Scope: scopeOf(p), MemberID: q.MemberID, From: q.From, To: q.To, Statuses: q.Statuses})
	if err != nil || !domain.CanSchedule(p.Role) {
		return out, err
	}
	for i, t := range out {
		shifts, err := s.d.Shifts.List(ctx, domain.ShiftFilter{
			Scope: domain.Scope{OrgID: p.OrgID, Kind: oam.ScopeCompany}, MemberID: t.MemberID, From: t.StartsAt, To: t.EndsAt,
		})
		if err != nil {
			return nil, err
		}
		out[i].ShiftsAffected = len(shifts)
	}
	return out, nil
}

// RequestTimeOff asks for time off for the caller.
func (s *Service) RequestTimeOff(ctx context.Context, p Principal, in TimeOffInput) (domain.TimeOff, error) {
	now := s.d.Clock.Now()
	t := domain.TimeOff{
		ID: domain.TimeOffID(s.d.NewID("to")), OrgID: p.OrgID, MemberID: p.MemberID, MemberName: p.Name,
		StartsAt: in.StartsAt.UTC(), EndsAt: in.EndsAt.UTC(), Kind: in.Kind, Status: domain.TimeOffPending,
		Note: in.Note, SubmittedAt: now,
	}
	if err := domain.ValidateTimeOff(t.StartsAt, t.EndsAt, t.Kind, t.Note, now); err != nil {
		return t, err
	}
	err := s.d.Tx.WithinTx(ctx, func(ctx context.Context) error {
		settings, err := s.d.Settings.Get(ctx, p.OrgID)
		if err != nil {
			return err
		}
		mine, err := s.d.TimeOff.List(ctx, domain.TimeOffFilter{
			Scope: domain.Scope{OrgID: p.OrgID, Kind: oam.ScopeCompany}, MemberID: p.MemberID, From: t.StartsAt, To: t.EndsAt,
			Statuses: []domain.TimeOffStatus{domain.TimeOffPending, domain.TimeOffApproved},
		})
		if err != nil {
			return err
		}
		if len(mine) > 0 {
			return domain.TimeOffOverlapError{With: mine[0], Loc: settings.Timezone}
		}
		if err := s.checkBalance(ctx, t, settings); err != nil {
			return err
		}
		return s.d.TimeOff.Save(ctx, t)
	})
	return t, err
}

// WithdrawTimeOff cancels the caller's own pending request.
func (s *Service) WithdrawTimeOff(ctx context.Context, p Principal, id domain.TimeOffID) (domain.TimeOff, error) {
	var t domain.TimeOff
	err := s.d.Tx.WithinTx(ctx, func(ctx context.Context) error {
		var err error
		if t, err = s.d.TimeOff.Get(ctx, p.OrgID, id); err != nil {
			return err
		}
		if t.MemberID != p.MemberID {
			return domain.ErrNotFound // someone else's request
		}
		if t.Status != domain.TimeOffPending {
			return domain.ErrNotPending
		}
		t.Status = domain.TimeOffWithdrawn
		return s.d.TimeOff.Save(ctx, t)
	})
	return t, err
}

// ReviewTimeOff approves or rejects a pending request of someone the caller schedules.
func (s *Service) ReviewTimeOff(ctx context.Context, p Principal, id domain.TimeOffID, approve bool) (domain.TimeOff, error) {
	if !domain.CanSchedule(p.Role) {
		return domain.TimeOff{}, domain.ErrForbidden
	}
	var t domain.TimeOff
	err := s.d.Tx.WithinTx(ctx, func(ctx context.Context) error {
		var err error
		if t, err = s.d.TimeOff.Get(ctx, p.OrgID, id); err != nil {
			return err
		}
		if _, err := s.person(ctx, p, t.MemberID); err != nil {
			return err // 404 outside the caller's team
		}
		if t.MemberID == p.MemberID {
			return domain.ErrSelfApproval
		}
		if t.Status != domain.TimeOffPending {
			return domain.ErrNotPending
		}
		now := s.d.Clock.Now()
		t.Status, t.ReviewerID, t.ReviewedAt = domain.TimeOffRejected, p.MemberID, &now
		if approve {
			t.Status = domain.TimeOffApproved
		}
		return s.d.TimeOff.Save(ctx, t)
	})
	return t, err
}

// checkTimeOff refuses a shift that falls in the employee's approved time off.
func (s *Service) checkTimeOff(ctx context.Context, sh domain.Shift, loc *time.Location) error {
	off, err := s.d.TimeOff.List(ctx, domain.TimeOffFilter{
		Scope: domain.Scope{OrgID: sh.OrgID, Kind: oam.ScopeCompany}, MemberID: sh.MemberID, From: sh.StartsAt, To: sh.EndsAt,
		Statuses: []domain.TimeOffStatus{domain.TimeOffApproved},
	})
	if err != nil {
		return err
	}
	if len(off) > 0 {
		return domain.OnTimeOffError{TimeOff: off[0], Loc: loc}
	}
	return nil
}

// ---------- SCRUM-20 Employee views leave balance ----------

// LeaveBalances is a member's balance of each kind of time off for one year.
type LeaveBalances struct {
	MemberID oam.MemberID
	Year     int
	Balances []domain.LeaveBalance
}

// LeaveBalance returns the caller's balance (member empty) or that of someone they may see,
// for year (0 = this year in the company's time zone).
func (s *Service) LeaveBalance(ctx context.Context, p Principal, member oam.MemberID, year int) (LeaveBalances, error) {
	if member == "" {
		member = p.MemberID
	} else if _, err := s.person(ctx, p, member); err != nil {
		return LeaveBalances{}, err
	}
	settings, err := s.d.Settings.Get(ctx, p.OrgID)
	if err != nil {
		return LeaveBalances{}, err
	}
	if year == 0 {
		year = s.d.Clock.Now().In(settings.Timezone).Year()
	}
	mine, err := s.yearOfTimeOff(ctx, p.OrgID, member, year, settings)
	if err != nil {
		return LeaveBalances{}, err
	}
	return LeaveBalances{MemberID: member, Year: year, Balances: domain.Balances(year, settings, mine)}, nil
}

func (s *Service) yearOfTimeOff(ctx context.Context, org oam.OrgID, member oam.MemberID, year int, settings domain.Settings) ([]domain.TimeOff, error) {
	from, to := domain.YearBounds(year, settings.Timezone)
	return s.d.TimeOff.List(ctx, domain.TimeOffFilter{
		Scope: domain.Scope{OrgID: org, Kind: oam.ScopeCompany}, MemberID: member, From: from, To: to,
		Statuses: []domain.TimeOffStatus{domain.TimeOffPending, domain.TimeOffApproved},
	})
}

// checkBalance refuses a request that asks for more days than are left, checking each
// year it touches (a request over New Year counts against both).
func (s *Service) checkBalance(ctx context.Context, t domain.TimeOff, settings domain.Settings) error {
	first := t.StartsAt.In(settings.Timezone).Year()
	last := t.EndsAt.Add(-time.Nanosecond).In(settings.Timezone).Year()
	for year := first; year <= last; year++ {
		mine, err := s.yearOfTimeOff(ctx, t.OrgID, t.MemberID, year, settings)
		if err != nil {
			return err
		}
		from, to := domain.YearBounds(year, settings.Timezone)
		b := domain.Balance(year, settings, mine, t.Kind)
		if asked := domain.DaysIn(t, from, to); asked > b.Remaining {
			return domain.NotEnoughLeaveError{Balance: b, Asked: asked, Year: year}
		}
	}
	return nil
}
