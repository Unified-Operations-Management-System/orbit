package app

import (
	"context"
	"slices"
	"sort"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// ---------- SCRUM-21 HR Admin runs simulated payroll ----------
// ---------- SCRUM-18 Employee views pay statement ----------
// ---------- SCRUM-19 Employee views tax forms ----------
//
// The owner or an HR administrator runs payroll for a closed pay period. Approved hours
// (the time entries in the period, after corrections) are split into regular and weekly
// overtime exactly like the timecard, multiplied by each person's hourly rate, and the
// estimated deductions are taken off. Employees see only their own pay; supervisors are
// treated like employees here because pay is private.

// PayRates lists everyone's hourly rate (owner and HR only).
func (s *Service) PayRates(ctx context.Context, p Principal) ([]domain.PayRate, error) {
	if !domain.CanRunPayroll(p.Role) {
		return nil, domain.ErrForbidden
	}
	return s.d.Payroll.Rates(ctx, p.OrgID)
}

// SetPayRate sets a member's hourly rate. Past pay stubs keep the rate they were paid at.
func (s *Service) SetPayRate(ctx context.Context, p Principal, member oam.MemberID, hourly domain.Cents) (domain.PayRate, error) {
	if !domain.CanRunPayroll(p.Role) {
		return domain.PayRate{}, domain.ErrForbidden
	}
	if err := domain.ValidateRate(hourly); err != nil {
		return domain.PayRate{}, err
	}
	person, err := s.d.People.Get(ctx, p.OrgID, member)
	if err != nil {
		return domain.PayRate{}, err
	}
	r := domain.PayRate{OrgID: p.OrgID, MemberID: member, MemberName: person.Name, Hourly: hourly, UpdatedAt: s.d.Clock.Now()}
	err = s.d.Tx.WithinTx(ctx, func(ctx context.Context) error { return s.d.Payroll.SaveRate(ctx, r) })
	return r, err
}

// PayrollRuns lists past runs, newest first (owner and HR only).
func (s *Service) PayrollRuns(ctx context.Context, p Principal) ([]domain.PayrollRun, error) {
	if !domain.CanRunPayroll(p.Role) {
		return nil, domain.ErrForbidden
	}
	return s.d.Payroll.Runs(ctx, p.OrgID)
}

// RunPayroll pays a closed pay period once. It refuses while time corrections in the
// period are still pending, and names anyone with hours but no pay rate.
func (s *Service) RunPayroll(ctx context.Context, p Principal, periodID domain.PeriodID) (domain.PayrollRun, error) {
	if !domain.CanRunPayroll(p.Role) {
		return domain.PayrollRun{}, domain.ErrForbidden
	}
	var run domain.PayrollRun
	err := s.d.Tx.WithinTx(ctx, func(ctx context.Context) error {
		period, err := s.d.Periods.Get(ctx, p.OrgID, periodID)
		if err != nil {
			return err
		}
		if period.Status != domain.PeriodClosed {
			return domain.ErrPeriodNotClosed
		}
		if _, err := s.d.Payroll.RunFor(ctx, p.OrgID, periodID); err == nil {
			return domain.ErrAlreadyRun
		}
		settings, err := s.d.Settings.Get(ctx, p.OrgID)
		if err != nil {
			return err
		}
		company := domain.Scope{OrgID: p.OrgID, Kind: oam.ScopeCompany}

		// Hours still under review can't be paid yet.
		pending, err := s.d.Corrections.List(ctx, domain.CorrectionFilter{Scope: company, Status: domain.CorrectionPending})
		if err != nil {
			return err
		}
		var waiting []string
		for _, c := range pending {
			if period.Contains(c.ClockIn) && !slices.Contains(waiting, c.MemberName) {
				waiting = append(waiting, c.MemberName)
			}
		}
		if len(waiting) > 0 {
			return domain.PendingCorrectionError{Names: waiting}
		}

		entries, err := s.d.Entries.List(ctx, domain.EntryFilter{Scope: company, From: period.StartsAt, To: period.EndsAt})
		if err != nil {
			return err
		}
		hours := map[oam.MemberID]map[time.Time]float64{} // member -> week -> hours
		for _, e := range entries {
			if e.Open() {
				continue
			}
			if hours[e.MemberID] == nil {
				hours[e.MemberID] = map[time.Time]float64{}
			}
			hours[e.MemberID][domain.WeekStart(e.ClockIn, settings.Timezone)] += e.Hours()
		}

		rates, err := s.d.Payroll.Rates(ctx, p.OrgID)
		if err != nil {
			return err
		}
		rateOf := map[oam.MemberID]domain.Cents{}
		for _, r := range rates {
			rateOf[r.MemberID] = r.Hourly
		}

		now := s.d.Clock.Now()
		run = domain.PayrollRun{ID: domain.RunID(s.d.NewID("pr")), OrgID: p.OrgID, Period: period, RunByID: p.MemberID, RunByName: p.Name, RunAt: now}
		var missing []string
		for member, weeks := range hours {
			person, err := s.d.People.Get(ctx, p.OrgID, member)
			if err != nil {
				return err
			}
			rate, ok := rateOf[member]
			if !ok {
				missing = append(missing, person.Name)
				continue
			}
			var regular, overtime float64
			for _, h := range weeks {
				r, o := domain.SplitOvertime(0, h, settings)
				regular += r
				overtime += o
			}
			st := domain.NewStatement(regular, overtime, rate)
			st.ID, st.OrgID, st.RunID, st.Period = domain.StatementID(s.d.NewID("ps")), p.OrgID, run.ID, period
			st.MemberID, st.MemberName = member, person.Name
			run.Statements = append(run.Statements, st)
		}
		if len(missing) > 0 {
			sort.Strings(missing)
			return domain.MissingRateError{Names: missing}
		}
		sort.Slice(run.Statements, func(i, j int) bool { return run.Statements[i].MemberName < run.Statements[j].MemberName })
		return s.d.Payroll.SaveRun(ctx, run)
	})
	return run, err
}

// PayStatementQuery narrows the statement list.
type PayStatementQuery struct {
	PeriodID domain.PeriodID
	MemberID oam.MemberID
}

// PayStatements lists pay stubs: the caller's own, or anyone's for the owner and HR.
func (s *Service) PayStatements(ctx context.Context, p Principal, q PayStatementQuery) ([]domain.PayStatement, error) {
	member := q.MemberID
	if !domain.CanRunPayroll(p.Role) {
		if member != "" && member != p.MemberID {
			return nil, domain.ErrNotFound
		}
		member = p.MemberID
	}
	return s.d.Payroll.Statements(ctx, p.OrgID, member, q.PeriodID)
}

// PayStatement returns one pay stub the caller may see.
func (s *Service) PayStatement(ctx context.Context, p Principal, id domain.StatementID) (domain.PayStatement, error) {
	st, err := s.d.Payroll.Statement(ctx, p.OrgID, id)
	if err != nil {
		return domain.PayStatement{}, err
	}
	if st.MemberID != p.MemberID && !domain.CanRunPayroll(p.Role) {
		return domain.PayStatement{}, domain.ErrNotFound
	}
	return st, nil
}

// TaxSummary is a member's year in T4 boxes: the caller's own (member empty), or anyone's
// for the owner and HR. year 0 means this year in the company's time zone.
func (s *Service) TaxSummary(ctx context.Context, p Principal, member oam.MemberID, year int) (domain.TaxSummary, error) {
	if member == "" {
		member = p.MemberID
	} else if member != p.MemberID && !domain.CanRunPayroll(p.Role) {
		return domain.TaxSummary{}, domain.ErrNotFound
	}
	person, err := s.d.People.Get(ctx, p.OrgID, member)
	if err != nil {
		return domain.TaxSummary{}, err
	}
	if year == 0 {
		settings, err := s.d.Settings.Get(ctx, p.OrgID)
		if err != nil {
			return domain.TaxSummary{}, err
		}
		year = s.d.Clock.Now().In(settings.Timezone).Year()
	}
	statements, err := s.d.Payroll.Statements(ctx, p.OrgID, member, "")
	if err != nil {
		return domain.TaxSummary{}, err
	}
	return domain.SummarizeYear(year, member, person.Name, statements), nil
}
