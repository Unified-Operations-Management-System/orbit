package app

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// ---------- SCRUM-15 Employee requests a shift swap ----------
//
// An employee asks to hand one of their published, upcoming shifts to a teammate. The
// supervisor approves or rejects it; approving moves the shift and tells the teammate.

// SwapInput is a new swap request from the shift's owner.
type SwapInput struct {
	ShiftID domain.ShiftID
	ToID    oam.MemberID
	Note    string
}

// ListSwaps returns swaps in the caller's scope: their own for an employee, their team's for
// a supervisor, everyone's for the owner and HR. Status "" means all.
func (s *Service) ListSwaps(ctx context.Context, p Principal, status domain.SwapStatus) ([]domain.Swap, error) {
	return s.d.Swaps.List(ctx, domain.SwapFilter{Scope: scopeOf(p), Status: status})
}

// SwapCandidates lists the shift owner's active teammates and whether each could take it.
func (s *Service) SwapCandidates(ctx context.Context, p Principal, id domain.ShiftID) ([]domain.SwapCandidate, error) {
	sh, err := s.Shift(ctx, p, id) // employees see only their own published shifts
	if err != nil {
		return nil, err
	}
	if sh.TeamID == "" {
		return []domain.SwapCandidate{}, nil
	}
	settings, err := s.d.Settings.Get(ctx, p.OrgID)
	if err != nil {
		return nil, err
	}
	team, err := s.d.People.Employees(ctx, domain.EmployeeFilter{
		Scope: domain.Scope{OrgID: p.OrgID, Kind: oam.ScopeCompany}, TeamID: sh.TeamID,
	})
	if err != nil {
		return nil, err
	}
	out := []domain.SwapCandidate{}
	for _, e := range team {
		if e.ID == sh.MemberID {
			continue
		}
		moved := sh
		moved.MemberID, moved.MemberName = e.ID, e.Name
		c := domain.SwapCandidate{MemberID: e.ID, Name: e.Name, Free: true}
		if err := s.fits(ctx, moved, settings); err != nil {
			if !isRule(err) {
				return nil, err
			}
			c.Free, c.Reason = false, err.Error()
		}
		out = append(out, c)
	}
	return out, nil
}

// RequestSwap asks to hand the caller's shift to a teammate who is free to take it.
func (s *Service) RequestSwap(ctx context.Context, p Principal, in SwapInput) (domain.Swap, error) {
	if len(in.Note) > domain.MaxSwapNote {
		return domain.Swap{}, domain.ValidationError{Field: "note", Message: fmt.Sprintf("must be at most %d characters", domain.MaxSwapNote)}
	}
	now := s.d.Clock.Now()
	w := domain.Swap{
		ID: domain.SwapID(s.d.NewID("sw")), OrgID: p.OrgID, FromID: p.MemberID, FromName: p.Name,
		ToID: in.ToID, Status: domain.SwapPending, Note: in.Note, SubmittedAt: now,
	}
	err := s.d.Tx.WithinTx(ctx, func(ctx context.Context) error {
		sh, err := s.d.Shifts.Get(ctx, p.OrgID, in.ShiftID)
		if err != nil {
			return err
		}
		if sh.MemberID != p.MemberID || !sh.Published() {
			return domain.ErrNotFound // only your own published shifts
		}
		to, err := s.movable(ctx, sh, in.ToID, now)
		if err != nil {
			return err
		}
		w.Shift, w.ToName = sh, to.Name
		return s.d.Swaps.Save(ctx, w)
	})
	return w, err
}

// WithdrawSwap cancels the caller's own pending swap.
func (s *Service) WithdrawSwap(ctx context.Context, p Principal, id domain.SwapID) (domain.Swap, error) {
	var w domain.Swap
	err := s.d.Tx.WithinTx(ctx, func(ctx context.Context) error {
		var err error
		if w, err = s.d.Swaps.Get(ctx, p.OrgID, id); err != nil {
			return err
		}
		if w.FromID != p.MemberID {
			return domain.ErrNotFound
		}
		if w.Status != domain.SwapPending {
			return domain.ErrNotPending
		}
		w.Status = domain.SwapWithdrawn
		return s.d.Swaps.Save(ctx, w)
	})
	return w, err
}

// ReviewSwap approves or rejects a pending swap. Approving moves the shift to the teammate,
// after checking it still fits them.
func (s *Service) ReviewSwap(ctx context.Context, p Principal, id domain.SwapID, approve bool) (domain.Swap, error) {
	if !domain.CanSchedule(p.Role) {
		return domain.Swap{}, domain.ErrForbidden
	}
	var w domain.Swap
	err := s.d.Tx.WithinTx(ctx, func(ctx context.Context) error {
		var err error
		if w, err = s.d.Swaps.Get(ctx, p.OrgID, id); err != nil {
			return err
		}
		if _, err := s.person(ctx, p, w.FromID); err != nil {
			return err // 404 outside the caller's team
		}
		if p.MemberID == w.FromID || p.MemberID == w.ToID {
			return domain.ErrSwapParty
		}
		if w.Status != domain.SwapPending {
			return domain.ErrNotPending
		}
		now := s.d.Clock.Now()
		w.Status, w.ReviewerID, w.ReviewedAt = domain.SwapRejected, p.MemberID, &now
		if approve {
			if w.Shift.MemberID != w.FromID {
				return domain.ErrNotPending // the supervisor already moved the shift
			}
			if _, err := s.movable(ctx, w.Shift, w.ToID, now); err != nil {
				return err
			}
			w.Status = domain.SwapApproved
			w.Shift.MemberID, w.Shift.MemberName = w.ToID, w.ToName
			w.Shift.ChangeNote, w.Shift.UpdatedAt = domain.SwappedNote(w.FromName), now
			if err := s.d.Shifts.Save(ctx, w.Shift); err != nil {
				return err
			}
		}
		return s.d.Swaps.Save(ctx, w)
	})
	return w, err
}

// movable checks the shift can still move to the teammate: it hasn't started, they're an
// active member of its team, and the shift fits their schedule.
func (s *Service) movable(ctx context.Context, sh domain.Shift, toID oam.MemberID, now time.Time) (domain.Person, error) {
	settings, err := s.d.Settings.Get(ctx, sh.OrgID)
	if err != nil {
		return domain.Person{}, err
	}
	if domain.ShiftLocked(sh, now, settings) {
		return domain.Person{}, domain.ErrShiftStarted
	}
	to, err := s.d.People.Get(ctx, sh.OrgID, toID)
	if errors.Is(err, domain.ErrNotFound) || (err == nil && (to.ID == sh.MemberID || to.Status != oam.StatusActive || sh.TeamID == "" || to.TeamID != sh.TeamID)) {
		return to, domain.ErrSwapNotTeam
	}
	if err != nil {
		return to, err
	}
	moved := sh
	moved.MemberID, moved.MemberName = to.ID, to.Name
	return to, s.fits(ctx, moved, settings)
}

// isRule reports whether err is a scheduling rule the person broke rather than a failure.
func isRule(err error) bool {
	var (
		overlap domain.ShiftOverlapError
		away    domain.OnTimeOffError
		busy    domain.UnavailableError
	)
	return errors.As(err, &overlap) || errors.As(err, &away) || errors.As(err, &busy)
}
