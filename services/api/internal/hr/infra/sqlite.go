// Package infra implements HR's repositories over the shared SQLite database with
// plain SQL. Every query runs through db.Q so it joins a transaction started by the
// application layer, and every query filters by org_id first.
package infra

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/db"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// Store bundles HR's repositories over one connection.
type Store struct{ db *sql.DB }

// NewStore returns HR's repositories over conn.
func NewStore(conn *sql.DB) *Store { return &Store{db: conn} }

// Repositories, each a view of the same store.
func (s *Store) Shifts() domain.ShiftRepository              { return shiftRepo{s.db} }
func (s *Store) TimeOff() domain.TimeOffRepository           { return timeOffRepo{s.db} }
func (s *Store) Entries() domain.TimeEntryRepository         { return entryRepo{s.db} }
func (s *Store) Availability() domain.AvailabilityRepository { return availabilityRepo{s.db} }
func (s *Store) Swaps() domain.SwapRepository                { return swapRepo{s.db} }
func (s *Store) Payroll() domain.PayrollRepository           { return payrollRepo{s.db} }
func (s *Store) Corrections() domain.CorrectionRepository    { return correctionRepo{s.db} }
func (s *Store) Periods() domain.PayPeriodRepository         { return periodRepo{s.db} }
func (s *Store) Settings() domain.SettingsRepository         { return settingsRepo{s.db} }
func (s *Store) People() domain.People                       { return peopleRepo{s.db} }

// ---------- shared helpers ----------

const timeLayout = "2006-01-02T15:04:05Z" // UTC, whole seconds: sorts correctly as text

func ts(t time.Time) string { return t.UTC().Truncate(time.Second).Format(timeLayout) }

func parseTS(s string) (time.Time, error) { return time.Parse(time.RFC3339Nano, s) }

func nullTS(t *time.Time) any {
	if t == nil {
		return nil
	}
	return ts(*t)
}

func nullStr(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

// where builds "a AND b AND ..." with its arguments.
type where struct {
	parts []string
	args  []any
}

func (w *where) add(cond string, args ...any) {
	w.parts = append(w.parts, cond)
	w.args = append(w.args, args...)
}

func (w *where) sql() string { return strings.Join(w.parts, " AND ") }

// scope limits rows to what the caller may see, through the employee row aliased m
// (BR-OAM-R09): company = everything, team = the viewer and their team, self = the viewer.
func (w *where) scope(s domain.Scope) {
	w.add("m.org_id = ?", string(s.OrgID))
	switch s.Kind {
	case oam.ScopeCompany:
	case oam.ScopeTeam:
		w.add("(m.id = ? OR (? <> '' AND m.team_id = ?))", string(s.ViewerID), string(s.TeamID), string(s.TeamID))
	default:
		w.add("m.id = ?", string(s.ViewerID))
	}
}

// scanner is *sql.Row or *sql.Rows.
type scanner interface{ Scan(dest ...any) error }

// ---------- shifts ----------

type shiftRepo struct{ db *sql.DB }

const shiftSelect = `
	SELECT s.id, s.org_id, s.member_id, m.name, COALESCE(s.team_id, ''), s.starts_at, s.ends_at,
	       s.station, s.notes, s.published_at, COALESCE(s.change_note, ''), s.updated_at
	FROM hr_shifts s
	JOIN members m ON m.id = s.member_id AND m.org_id = s.org_id`

func scanShift(r scanner) (domain.Shift, error) {
	var (
		sh                    domain.Shift
		start, end, upd       string
		published             sql.NullString
		id, org, member, team string
	)
	if err := r.Scan(&id, &org, &member, &sh.MemberName, &team, &start, &end, &sh.Station, &sh.Notes, &published, &sh.ChangeNote, &upd); err != nil {
		return sh, err
	}
	sh.ID, sh.OrgID, sh.MemberID, sh.TeamID = domain.ShiftID(id), oam.OrgID(org), oam.MemberID(member), oam.TeamID(team)
	var err error
	if sh.StartsAt, err = parseTS(start); err != nil {
		return sh, err
	}
	if sh.EndsAt, err = parseTS(end); err != nil {
		return sh, err
	}
	if sh.UpdatedAt, err = parseTS(upd); err != nil {
		return sh, err
	}
	if published.Valid {
		t, err := parseTS(published.String)
		if err != nil {
			return sh, err
		}
		sh.PublishedAt = &t
	}
	return sh, nil
}

func (r shiftRepo) List(ctx context.Context, f domain.ShiftFilter) ([]domain.Shift, error) {
	var w where
	w.scope(f.Scope)
	if f.MemberID != "" {
		w.add("s.member_id = ?", string(f.MemberID))
	}
	if f.TeamID != "" {
		w.add("s.team_id = ?", string(f.TeamID))
	}
	if !f.From.IsZero() {
		w.add("s.ends_at > ?", ts(f.From))
	}
	if !f.To.IsZero() {
		w.add("s.starts_at < ?", ts(f.To))
	}
	if f.PublishedOnly {
		w.add("s.published_at IS NOT NULL")
	}
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, shiftSelect+` WHERE `+w.sql()+` ORDER BY s.starts_at, m.name`, w.args...)
	if err != nil {
		return nil, fmt.Errorf("list shifts: %w", err)
	}
	defer rows.Close()
	var out []domain.Shift
	for rows.Next() {
		sh, err := scanShift(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, sh)
	}
	return out, rows.Err()
}

func (r shiftRepo) Get(ctx context.Context, org oam.OrgID, id domain.ShiftID) (domain.Shift, error) {
	sh, err := scanShift(db.Q(ctx, r.db).QueryRowContext(ctx, shiftSelect+` WHERE s.org_id = ? AND s.id = ?`, string(org), string(id)))
	if errors.Is(err, sql.ErrNoRows) {
		return sh, domain.ErrNotFound
	}
	return sh, err
}

func (r shiftRepo) Save(ctx context.Context, sh domain.Shift) error {
	_, err := db.Q(ctx, r.db).ExecContext(ctx, `
		INSERT INTO hr_shifts (id, org_id, member_id, team_id, starts_at, ends_at, station, notes, published_at, change_note, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET
			member_id = excluded.member_id, team_id = excluded.team_id, starts_at = excluded.starts_at,
			ends_at = excluded.ends_at, station = excluded.station, notes = excluded.notes,
			published_at = excluded.published_at, change_note = excluded.change_note, updated_at = excluded.updated_at`,
		string(sh.ID), string(sh.OrgID), string(sh.MemberID), nullStr(string(sh.TeamID)), ts(sh.StartsAt), ts(sh.EndsAt),
		strings.TrimSpace(sh.Station), strings.TrimSpace(sh.Notes), nullTS(sh.PublishedAt), nullStr(sh.ChangeNote), ts(sh.UpdatedAt))
	if err != nil {
		return fmt.Errorf("save shift: %w", err)
	}
	return nil
}

func (r shiftRepo) Delete(ctx context.Context, org oam.OrgID, id domain.ShiftID) error {
	res, err := db.Q(ctx, r.db).ExecContext(ctx, `DELETE FROM hr_shifts WHERE org_id = ? AND id = ?`, string(org), string(id))
	if err != nil {
		return fmt.Errorf("delete shift: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return domain.ErrNotFound
	}
	return nil
}

// Publish uses the same scope and filters as List, limited to drafts.
func (r shiftRepo) Publish(ctx context.Context, f domain.ShiftFilter, at time.Time) (int, error) {
	var w where
	w.scope(f.Scope)
	if f.TeamID != "" {
		w.add("s.team_id = ?", string(f.TeamID))
	}
	if !f.From.IsZero() {
		w.add("s.starts_at >= ?", ts(f.From))
	}
	if !f.To.IsZero() {
		w.add("s.starts_at < ?", ts(f.To))
	}
	w.add("s.published_at IS NULL")
	res, err := db.Q(ctx, r.db).ExecContext(ctx, `
		UPDATE hr_shifts SET published_at = ?, updated_at = ?
		WHERE id IN (SELECT s.id FROM hr_shifts s JOIN members m ON m.id = s.member_id AND m.org_id = s.org_id WHERE `+w.sql()+`)`,
		append([]any{ts(at), ts(at)}, w.args...)...)
	if err != nil {
		return 0, fmt.Errorf("publish shifts: %w", err)
	}
	n, err := res.RowsAffected()
	return int(n), err
}

// ---------- time off ----------

type timeOffRepo struct{ db *sql.DB }

const timeOffSelect = `
	SELECT t.id, t.org_id, t.member_id, m.name, t.starts_at, t.ends_at, t.kind, t.status, t.note,
	       t.submitted_at, COALESCE(t.reviewer_id, ''), t.reviewed_at
	FROM hr_time_off t JOIN members m ON m.id = t.member_id AND m.org_id = t.org_id`

func scanTimeOff(r scanner) (domain.TimeOff, error) {
	var (
		t                                      domain.TimeOff
		id, org, member, start, end, submitted string
		kind, status, reviewer                 string
		reviewed                               sql.NullString
	)
	if err := r.Scan(&id, &org, &member, &t.MemberName, &start, &end, &kind, &status, &t.Note, &submitted, &reviewer, &reviewed); err != nil {
		return t, err
	}
	t.ID, t.OrgID, t.MemberID, t.ReviewerID = domain.TimeOffID(id), oam.OrgID(org), oam.MemberID(member), oam.MemberID(reviewer)
	t.Kind, t.Status = domain.TimeOffKind(kind), domain.TimeOffStatus(status)
	var err error
	if t.StartsAt, err = parseTS(start); err != nil {
		return t, err
	}
	if t.EndsAt, err = parseTS(end); err != nil {
		return t, err
	}
	if t.SubmittedAt, err = parseTS(submitted); err != nil {
		return t, err
	}
	if reviewed.Valid {
		at, err := parseTS(reviewed.String)
		if err != nil {
			return t, err
		}
		t.ReviewedAt = &at
	}
	return t, nil
}

func (r timeOffRepo) List(ctx context.Context, f domain.TimeOffFilter) ([]domain.TimeOff, error) {
	var w where
	w.scope(f.Scope)
	if f.MemberID != "" {
		w.add("t.member_id = ?", string(f.MemberID))
	}
	if f.TeamID != "" {
		w.add("m.team_id = ?", string(f.TeamID))
	}
	if !f.From.IsZero() {
		w.add("t.ends_at > ?", ts(f.From))
	}
	if !f.To.IsZero() {
		w.add("t.starts_at < ?", ts(f.To))
	}
	if len(f.Statuses) > 0 {
		marks := make([]string, len(f.Statuses))
		args := make([]any, len(f.Statuses))
		for i, s := range f.Statuses {
			marks[i], args[i] = "?", string(s)
		}
		w.add("t.status IN ("+strings.Join(marks, ", ")+")", args...)
	}
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, timeOffSelect+` WHERE `+w.sql()+` ORDER BY t.starts_at`, w.args...)
	if err != nil {
		return nil, fmt.Errorf("list time off: %w", err)
	}
	defer rows.Close()
	var out []domain.TimeOff
	for rows.Next() {
		t, err := scanTimeOff(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (r timeOffRepo) Get(ctx context.Context, org oam.OrgID, id domain.TimeOffID) (domain.TimeOff, error) {
	t, err := scanTimeOff(db.Q(ctx, r.db).QueryRowContext(ctx, timeOffSelect+` WHERE t.org_id = ? AND t.id = ?`, string(org), string(id)))
	if errors.Is(err, sql.ErrNoRows) {
		return t, domain.ErrNotFound
	}
	return t, err
}

func (r timeOffRepo) Save(ctx context.Context, t domain.TimeOff) error {
	_, err := db.Q(ctx, r.db).ExecContext(ctx, `
		INSERT INTO hr_time_off (id, org_id, member_id, starts_at, ends_at, kind, status, note, submitted_at, reviewer_id, reviewed_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET
			status = excluded.status, reviewer_id = excluded.reviewer_id, reviewed_at = excluded.reviewed_at`,
		string(t.ID), string(t.OrgID), string(t.MemberID), ts(t.StartsAt), ts(t.EndsAt), string(t.Kind), string(t.Status),
		strings.TrimSpace(t.Note), ts(t.SubmittedAt), nullStr(string(t.ReviewerID)), nullTS(t.ReviewedAt))
	if err != nil {
		return fmt.Errorf("save time off: %w", err)
	}
	return nil
}

// ---------- payroll ----------

type payrollRepo struct{ db *sql.DB }

func (r payrollRepo) Rates(ctx context.Context, org oam.OrgID) ([]domain.PayRate, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, `
		SELECT p.org_id, p.member_id, m.name, p.hourly_cents, p.updated_at
		FROM hr_pay_rates p JOIN members m ON m.id = p.member_id AND m.org_id = p.org_id
		WHERE p.org_id = ? ORDER BY m.name`, string(org))
	if err != nil {
		return nil, fmt.Errorf("list pay rates: %w", err)
	}
	defer rows.Close()
	var out []domain.PayRate
	for rows.Next() {
		var (
			pr                  domain.PayRate
			orgID, member, when string
			cents               int64
		)
		if err := rows.Scan(&orgID, &member, &pr.MemberName, &cents, &when); err != nil {
			return nil, err
		}
		pr.OrgID, pr.MemberID, pr.Hourly = oam.OrgID(orgID), oam.MemberID(member), domain.Cents(cents)
		if pr.UpdatedAt, err = parseTS(when); err != nil {
			return nil, err
		}
		out = append(out, pr)
	}
	return out, rows.Err()
}

func (r payrollRepo) SaveRate(ctx context.Context, pr domain.PayRate) error {
	_, err := db.Q(ctx, r.db).ExecContext(ctx, `
		INSERT INTO hr_pay_rates (org_id, member_id, hourly_cents, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (member_id) DO UPDATE SET hourly_cents = excluded.hourly_cents, updated_at = excluded.updated_at`,
		string(pr.OrgID), string(pr.MemberID), int64(pr.Hourly), ts(pr.UpdatedAt))
	if err != nil {
		return fmt.Errorf("save pay rate: %w", err)
	}
	return nil
}

const runSelect = `
	SELECT r.id, r.org_id, r.period_id, r.run_by_id, m.name, r.run_at
	FROM hr_payroll_runs r JOIN members m ON m.id = r.run_by_id AND m.org_id = r.org_id`

// runs reads run rows, then each run's period and statements.
func (r payrollRepo) runs(ctx context.Context, q string, args ...any) ([]domain.PayrollRun, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("list payroll runs: %w", err)
	}
	var out []domain.PayrollRun
	for rows.Next() {
		var (
			run                        domain.PayrollRun
			id, org, period, by, runAt string
		)
		if err := rows.Scan(&id, &org, &period, &by, &run.RunByName, &runAt); err != nil {
			rows.Close()
			return nil, err
		}
		run.ID, run.OrgID, run.Period.ID, run.RunByID = domain.RunID(id), oam.OrgID(org), domain.PeriodID(period), oam.MemberID(by)
		if run.RunAt, err = parseTS(runAt); err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, run)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	periods := periodRepo{r.db}
	for i := range out {
		if out[i].Period, err = periods.Get(ctx, out[i].OrgID, out[i].Period.ID); err != nil {
			return nil, err
		}
		if out[i].Statements, err = r.Statements(ctx, out[i].OrgID, "", out[i].Period.ID); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (r payrollRepo) Runs(ctx context.Context, org oam.OrgID) ([]domain.PayrollRun, error) {
	return r.runs(ctx, runSelect+` WHERE r.org_id = ? ORDER BY r.run_at DESC`, string(org))
}

func (r payrollRepo) RunFor(ctx context.Context, org oam.OrgID, period domain.PeriodID) (domain.PayrollRun, error) {
	out, err := r.runs(ctx, runSelect+` WHERE r.org_id = ? AND r.period_id = ?`, string(org), string(period))
	if err != nil {
		return domain.PayrollRun{}, err
	}
	if len(out) == 0 {
		return domain.PayrollRun{}, domain.ErrNotFound
	}
	return out[0], nil
}

func (r payrollRepo) SaveRun(ctx context.Context, run domain.PayrollRun) error {
	q := db.Q(ctx, r.db)
	_, err := q.ExecContext(ctx, `INSERT INTO hr_payroll_runs (id, org_id, period_id, run_by_id, run_at) VALUES (?, ?, ?, ?, ?)`,
		string(run.ID), string(run.OrgID), string(run.Period.ID), string(run.RunByID), ts(run.RunAt))
	if err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed: hr_payroll_runs.period_id") {
		return domain.ErrAlreadyRun
	}
	if err != nil {
		return fmt.Errorf("save payroll run: %w", err)
	}
	for _, st := range run.Statements {
		d := st.Deductions
		if _, err := q.ExecContext(ctx, `
			INSERT INTO hr_pay_statements (id, org_id, run_id, member_id, regular_hours, overtime_hours, hourly_cents,
			                               gross_cents, cpp_cents, ei_cents, tax_cents, net_cents)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			string(st.ID), string(run.OrgID), string(run.ID), string(st.MemberID), st.RegularHours, st.OvertimeHours,
			int64(st.Hourly), int64(st.Gross), int64(d.CPP), int64(d.EI), int64(d.IncomeTax), int64(st.Net)); err != nil {
			return fmt.Errorf("save pay statement: %w", err)
		}
	}
	return nil
}

const statementSelect = `
	SELECT s.id, s.org_id, s.run_id, r.period_id, s.member_id, m.name, s.regular_hours, s.overtime_hours,
	       s.hourly_cents, s.gross_cents, s.cpp_cents, s.ei_cents, s.tax_cents, s.net_cents
	FROM hr_pay_statements s
	JOIN hr_payroll_runs r ON r.id = s.run_id
	JOIN hr_pay_periods p ON p.id = r.period_id
	JOIN members m ON m.id = s.member_id AND m.org_id = s.org_id`

func (r payrollRepo) statements(ctx context.Context, q string, args ...any) ([]domain.PayStatement, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("list pay statements: %w", err)
	}
	var out []domain.PayStatement
	for rows.Next() {
		var (
			st                               domain.PayStatement
			id, org, run, period, member     string
			hourly, gross, cpp, ei, tax, net int64
		)
		if err := rows.Scan(&id, &org, &run, &period, &member, &st.MemberName, &st.RegularHours, &st.OvertimeHours,
			&hourly, &gross, &cpp, &ei, &tax, &net); err != nil {
			rows.Close()
			return nil, err
		}
		st.ID, st.OrgID, st.RunID, st.Period.ID, st.MemberID = domain.StatementID(id), oam.OrgID(org), domain.RunID(run), domain.PeriodID(period), oam.MemberID(member)
		st.Hourly, st.Gross, st.Net = domain.Cents(hourly), domain.Cents(gross), domain.Cents(net)
		st.Deductions = domain.Deductions{CPP: domain.Cents(cpp), EI: domain.Cents(ei), IncomeTax: domain.Cents(tax)}
		out = append(out, st)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	periods := periodRepo{r.db}
	for i := range out {
		if out[i].Period, err = periods.Get(ctx, out[i].OrgID, out[i].Period.ID); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (r payrollRepo) Statements(ctx context.Context, org oam.OrgID, member oam.MemberID, period domain.PeriodID) ([]domain.PayStatement, error) {
	var w where
	w.add("s.org_id = ?", string(org))
	if member != "" {
		w.add("s.member_id = ?", string(member))
	}
	if period != "" {
		w.add("r.period_id = ?", string(period))
	}
	return r.statements(ctx, statementSelect+` WHERE `+w.sql()+` ORDER BY p.pay_date DESC, m.name`, w.args...)
}

func (r payrollRepo) Statement(ctx context.Context, org oam.OrgID, id domain.StatementID) (domain.PayStatement, error) {
	out, err := r.statements(ctx, statementSelect+` WHERE s.org_id = ? AND s.id = ?`, string(org), string(id))
	if err != nil {
		return domain.PayStatement{}, err
	}
	if len(out) == 0 {
		return domain.PayStatement{}, domain.ErrNotFound
	}
	return out[0], nil
}

// ---------- shift swaps ----------

type swapRepo struct{ db *sql.DB }

const swapSelect = `
	SELECT w.id, w.org_id, w.shift_id, w.from_member_id, m.name, w.to_member_id, t.name, w.status, w.note,
	       w.submitted_at, COALESCE(w.reviewer_id, ''), w.reviewed_at
	FROM hr_shift_swaps w
	JOIN members m ON m.id = w.from_member_id AND m.org_id = w.org_id
	JOIN members t ON t.id = w.to_member_id AND t.org_id = w.org_id`

// query reads swap rows, then their shifts (a handful per screen, so one lookup each).
func (r swapRepo) query(ctx context.Context, q string, args ...any) ([]domain.Swap, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("list swaps: %w", err)
	}
	var out []domain.Swap
	for rows.Next() {
		var (
			w                                          domain.Swap
			id, org, shift, from, to, status, reviewer string
			submitted                                  string
			reviewed                                   sql.NullString
		)
		if err := rows.Scan(&id, &org, &shift, &from, &w.FromName, &to, &w.ToName, &status, &w.Note, &submitted, &reviewer, &reviewed); err != nil {
			rows.Close()
			return nil, err
		}
		w.ID, w.OrgID, w.Shift.ID = domain.SwapID(id), oam.OrgID(org), domain.ShiftID(shift)
		w.FromID, w.ToID, w.ReviewerID, w.Status = oam.MemberID(from), oam.MemberID(to), oam.MemberID(reviewer), domain.SwapStatus(status)
		if w.SubmittedAt, err = parseTS(submitted); err != nil {
			rows.Close()
			return nil, err
		}
		if reviewed.Valid {
			at, err := parseTS(reviewed.String)
			if err != nil {
				rows.Close()
				return nil, err
			}
			w.ReviewedAt = &at
		}
		out = append(out, w)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	shifts := shiftRepo(r)
	for i := range out {
		if out[i].Shift, err = shifts.Get(ctx, out[i].OrgID, out[i].Shift.ID); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (r swapRepo) List(ctx context.Context, f domain.SwapFilter) ([]domain.Swap, error) {
	var w where
	w.scope(f.Scope)
	if f.MemberID != "" {
		w.add("w.from_member_id = ?", string(f.MemberID))
	}
	if f.ShiftID != "" {
		w.add("w.shift_id = ?", string(f.ShiftID))
	}
	if f.Status != "" {
		w.add("w.status = ?", string(f.Status))
	}
	return r.query(ctx, swapSelect+` WHERE `+w.sql()+` ORDER BY w.submitted_at DESC`, w.args...)
}

func (r swapRepo) Get(ctx context.Context, org oam.OrgID, id domain.SwapID) (domain.Swap, error) {
	out, err := r.query(ctx, swapSelect+` WHERE w.org_id = ? AND w.id = ?`, string(org), string(id))
	if err != nil {
		return domain.Swap{}, err
	}
	if len(out) == 0 {
		return domain.Swap{}, domain.ErrNotFound
	}
	return out[0], nil
}

func (r swapRepo) Save(ctx context.Context, w domain.Swap) error {
	_, err := db.Q(ctx, r.db).ExecContext(ctx, `
		INSERT INTO hr_shift_swaps (id, org_id, shift_id, from_member_id, to_member_id, status, note, submitted_at, reviewer_id, reviewed_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET
			status = excluded.status, reviewer_id = excluded.reviewer_id, reviewed_at = excluded.reviewed_at`,
		string(w.ID), string(w.OrgID), string(w.Shift.ID), string(w.FromID), string(w.ToID), string(w.Status),
		strings.TrimSpace(w.Note), ts(w.SubmittedAt), nullStr(string(w.ReviewerID)), nullTS(w.ReviewedAt))
	if err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed: hr_shift_swaps.shift_id") {
		return domain.ErrSwapPending
	}
	if err != nil {
		return fmt.Errorf("save swap: %w", err)
	}
	return nil
}

// ---------- availability ----------

type availabilityRepo struct{ db *sql.DB }

// load fills in the saved days of each member matched by w, starting from a full week.
func (r availabilityRepo) load(ctx context.Context, w where) ([]domain.Availability, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, `
		SELECT a.org_id, a.member_id, m.name, a.weekday, a.available, a.from_min, a.to_min, a.updated_at
		FROM hr_availability a JOIN members m ON m.id = a.member_id AND m.org_id = a.org_id
		WHERE `+w.sql()+` ORDER BY m.name, a.member_id, a.weekday`, w.args...)
	if err != nil {
		return nil, fmt.Errorf("list availability: %w", err)
	}
	defer rows.Close()
	var out []domain.Availability
	for rows.Next() {
		var (
			org, member, name, updated   string
			weekday, available, from, to int
		)
		if err := rows.Scan(&org, &member, &name, &weekday, &available, &from, &to, &updated); err != nil {
			return nil, err
		}
		if len(out) == 0 || out[len(out)-1].MemberID != oam.MemberID(member) {
			out = append(out, domain.FullAvailability(oam.OrgID(org), oam.MemberID(member), name))
		}
		a := &out[len(out)-1]
		a.Days[weekday-1] = domain.DayAvailability{Weekday: domain.Weekdays[weekday-1], Available: available == 1, From: from, To: to}
		at, err := parseTS(updated)
		if err != nil {
			return nil, err
		}
		if a.UpdatedAt == nil || at.After(*a.UpdatedAt) {
			a.UpdatedAt = &at
		}
	}
	return out, rows.Err()
}

func (r availabilityRepo) Get(ctx context.Context, org oam.OrgID, member oam.MemberID) (domain.Availability, error) {
	var w where
	w.add("a.org_id = ?", string(org))
	w.add("a.member_id = ?", string(member))
	out, err := r.load(ctx, w)
	if err != nil || len(out) > 0 {
		if err != nil {
			return domain.Availability{}, err
		}
		return out[0], nil
	}
	var name string
	err = db.Q(ctx, r.db).QueryRowContext(ctx, `SELECT name FROM members WHERE org_id = ? AND id = ?`, string(org), string(member)).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Availability{}, domain.ErrNotFound
	}
	return domain.FullAvailability(org, member, name), err
}

func (r availabilityRepo) List(ctx context.Context, s domain.Scope, team oam.TeamID) ([]domain.Availability, error) {
	var w where
	w.scope(s)
	w.add("m.status = 'Active'")
	if team != "" {
		w.add("m.team_id = ?", string(team))
	}
	return r.load(ctx, w)
}

// Save stores only the days with limits; a day available all day needs no row.
func (r availabilityRepo) Save(ctx context.Context, a domain.Availability) error {
	q := db.Q(ctx, r.db)
	if _, err := q.ExecContext(ctx, `DELETE FROM hr_availability WHERE org_id = ? AND member_id = ?`, string(a.OrgID), string(a.MemberID)); err != nil {
		return fmt.Errorf("save availability: %w", err)
	}
	at := time.Now()
	if a.UpdatedAt != nil {
		at = *a.UpdatedAt
	}
	for _, d := range a.Days {
		if d.Available && d.AllDay() {
			continue
		}
		from, to := d.From, d.To
		if !d.Available {
			from, to = 0, domain.EndOfDay
		}
		if _, err := q.ExecContext(ctx, `
			INSERT INTO hr_availability (org_id, member_id, weekday, available, from_min, to_min, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			string(a.OrgID), string(a.MemberID), domain.IsoDay(d.Weekday), b2i(d.Available), from, to, ts(at)); err != nil {
			return fmt.Errorf("save availability: %w", err)
		}
	}
	return nil
}

// ---------- time entries ----------

type entryRepo struct{ db *sql.DB }

const entrySelect = `
	SELECT e.id, e.org_id, e.member_id, COALESCE(e.shift_id, ''), e.clock_in, e.clock_out,
	       e.late, e.early_out, e.needs_review, e.source
	FROM hr_time_entries e
	JOIN members m ON m.id = e.member_id AND m.org_id = e.org_id`

func scanEntry(r scanner) (domain.TimeEntry, error) {
	var (
		e                               domain.TimeEntry
		id, org, member, shift, in, src string
		out                             sql.NullString
		late, early, review             int
	)
	if err := r.Scan(&id, &org, &member, &shift, &in, &out, &late, &early, &review, &src); err != nil {
		return e, err
	}
	e.ID, e.OrgID, e.MemberID, e.ShiftID = domain.EntryID(id), oam.OrgID(org), oam.MemberID(member), domain.ShiftID(shift)
	e.Late, e.EarlyOut, e.NeedsReview, e.Source = late == 1, early == 1, review == 1, domain.EntrySource(src)
	var err error
	if e.ClockIn, err = parseTS(in); err != nil {
		return e, err
	}
	if out.Valid {
		t, err := parseTS(out.String)
		if err != nil {
			return e, err
		}
		e.ClockOut = &t
	}
	return e, nil
}

func (r entryRepo) query(ctx context.Context, q string, args ...any) ([]domain.TimeEntry, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("list time entries: %w", err)
	}
	defer rows.Close()
	var out []domain.TimeEntry
	for rows.Next() {
		e, err := scanEntry(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (r entryRepo) List(ctx context.Context, f domain.EntryFilter) ([]domain.TimeEntry, error) {
	var w where
	w.scope(f.Scope)
	if f.MemberID != "" {
		w.add("e.member_id = ?", string(f.MemberID))
	}
	if f.TeamID != "" {
		w.add("m.team_id = ?", string(f.TeamID))
	}
	if !f.From.IsZero() {
		w.add("e.clock_in >= ?", ts(f.From))
	}
	if !f.To.IsZero() {
		w.add("e.clock_in < ?", ts(f.To))
	}
	return r.query(ctx, entrySelect+` WHERE `+w.sql()+` ORDER BY e.clock_in`, w.args...)
}

func (r entryRepo) Get(ctx context.Context, org oam.OrgID, id domain.EntryID) (domain.TimeEntry, error) {
	e, err := scanEntry(db.Q(ctx, r.db).QueryRowContext(ctx, entrySelect+` WHERE e.org_id = ? AND e.id = ?`, string(org), string(id)))
	if errors.Is(err, sql.ErrNoRows) {
		return e, domain.ErrNotFound
	}
	return e, err
}

func (r entryRepo) OpenFor(ctx context.Context, org oam.OrgID, member oam.MemberID) (domain.TimeEntry, error) {
	e, err := scanEntry(db.Q(ctx, r.db).QueryRowContext(ctx,
		entrySelect+` WHERE e.org_id = ? AND e.member_id = ? AND e.clock_out IS NULL`, string(org), string(member)))
	if errors.Is(err, sql.ErrNoRows) {
		return e, domain.ErrNotFound
	}
	return e, err
}

func (r entryRepo) Save(ctx context.Context, e domain.TimeEntry) error {
	_, err := db.Q(ctx, r.db).ExecContext(ctx, `
		INSERT INTO hr_time_entries (id, org_id, member_id, shift_id, clock_in, clock_out, late, early_out, needs_review, source)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET
			shift_id = excluded.shift_id, clock_in = excluded.clock_in, clock_out = excluded.clock_out,
			late = excluded.late, early_out = excluded.early_out, needs_review = excluded.needs_review,
			source = excluded.source`,
		string(e.ID), string(e.OrgID), string(e.MemberID), nullStr(string(e.ShiftID)), ts(e.ClockIn), nullTS(e.ClockOut),
		b2i(e.Late), b2i(e.EarlyOut), b2i(e.NeedsReview), string(e.Source))
	if err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed: hr_time_entries.member_id") {
		return domain.ErrAlreadyClockedIn
	}
	if err != nil {
		return fmt.Errorf("save time entry %s: %w", e.ID, err)
	}
	return nil
}

// ---------- corrections ----------

type correctionRepo struct{ db *sql.DB }

const correctionSelect = `
	SELECT c.id, c.org_id, c.member_id, m.name, COALESCE(c.time_entry_id, ''), COALESCE(c.shift_id, ''),
	       c.clock_in, c.clock_out, c.reason, c.status, c.adjustment, COALESCE(c.assigned_to_id, ''),
	       COALESCE(c.reviewer_id, ''), c.submitted_at, c.reviewed_at,
	       e.clock_in, e.clock_out, s.starts_at, s.ends_at
	FROM hr_time_corrections c
	JOIN members m ON m.id = c.member_id AND m.org_id = c.org_id
	LEFT JOIN hr_time_entries e ON e.id = c.time_entry_id
	LEFT JOIN hr_shifts s ON s.id = COALESCE(c.shift_id, e.shift_id)`

func scanCorrection(r scanner) (domain.Correction, error) {
	var (
		c                                       domain.Correction
		id, org, member, entry, shift, in, out  string
		status, assigned, reviewer, submitted   string
		adjustment                              int
		reviewed                                sql.NullString
		punchIn, punchOut, shiftStart, shiftEnd sql.NullString
	)
	if err := r.Scan(&id, &org, &member, &c.MemberName, &entry, &shift, &in, &out, &c.Reason, &status, &adjustment,
		&assigned, &reviewer, &submitted, &reviewed, &punchIn, &punchOut, &shiftStart, &shiftEnd); err != nil {
		return c, err
	}
	for _, f := range []struct {
		src sql.NullString
		dst **time.Time
	}{{punchIn, &c.PunchClockIn}, {punchOut, &c.PunchClockOut}, {shiftStart, &c.ShiftStartsAt}, {shiftEnd, &c.ShiftEndsAt}} {
		if !f.src.Valid {
			continue
		}
		t, err := parseTS(f.src.String)
		if err != nil {
			return c, err
		}
		*f.dst = &t
	}
	c.ID, c.OrgID, c.MemberID = domain.CorrectionID(id), oam.OrgID(org), oam.MemberID(member)
	c.TimeEntryID, c.ShiftID, c.Status = domain.EntryID(entry), domain.ShiftID(shift), domain.CorrectionStatus(status)
	c.Adjustment, c.AssignedToID, c.ReviewerID = adjustment == 1, oam.MemberID(assigned), oam.MemberID(reviewer)
	var err error
	if c.ClockIn, err = parseTS(in); err != nil {
		return c, err
	}
	if c.ClockOut, err = parseTS(out); err != nil {
		return c, err
	}
	if c.SubmittedAt, err = parseTS(submitted); err != nil {
		return c, err
	}
	if reviewed.Valid {
		t, err := parseTS(reviewed.String)
		if err != nil {
			return c, err
		}
		c.ReviewedAt = &t
	}
	return c, nil
}

func (r correctionRepo) List(ctx context.Context, f domain.CorrectionFilter) ([]domain.Correction, error) {
	var w where
	w.scope(f.Scope)
	if f.MemberID != "" {
		w.add("c.member_id = ?", string(f.MemberID))
	}
	if f.Status != "" {
		w.add("c.status = ?", string(f.Status))
	}
	if f.AssignedTo != "" {
		w.add("c.assigned_to_id = ?", string(f.AssignedTo))
	}
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, correctionSelect+` WHERE `+w.sql()+` ORDER BY c.submitted_at DESC`, w.args...)
	if err != nil {
		return nil, fmt.Errorf("list corrections: %w", err)
	}
	defer rows.Close()
	var out []domain.Correction
	for rows.Next() {
		c, err := scanCorrection(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (r correctionRepo) Get(ctx context.Context, org oam.OrgID, id domain.CorrectionID) (domain.Correction, error) {
	c, err := scanCorrection(db.Q(ctx, r.db).QueryRowContext(ctx, correctionSelect+` WHERE c.org_id = ? AND c.id = ?`, string(org), string(id)))
	if errors.Is(err, sql.ErrNoRows) {
		return c, domain.ErrNotFound
	}
	return c, err
}

func (r correctionRepo) Save(ctx context.Context, c domain.Correction) error {
	_, err := db.Q(ctx, r.db).ExecContext(ctx, `
		INSERT INTO hr_time_corrections (id, org_id, member_id, time_entry_id, shift_id, clock_in, clock_out, reason,
		                                 status, adjustment, assigned_to_id, reviewer_id, submitted_at, reviewed_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET
			status = excluded.status, reviewer_id = excluded.reviewer_id, reviewed_at = excluded.reviewed_at,
			assigned_to_id = excluded.assigned_to_id,
			time_entry_id = COALESCE(excluded.time_entry_id, hr_time_corrections.time_entry_id)`,
		string(c.ID), string(c.OrgID), string(c.MemberID), nullStr(string(c.TimeEntryID)), nullStr(string(c.ShiftID)),
		ts(c.ClockIn), ts(c.ClockOut), strings.TrimSpace(c.Reason), string(c.Status), b2i(c.Adjustment),
		nullStr(string(c.AssignedToID)), nullStr(string(c.ReviewerID)), ts(c.SubmittedAt), nullTS(c.ReviewedAt))
	if err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed: hr_time_corrections.time_entry_id") {
		return domain.ErrPendingExists
	}
	if err != nil {
		return fmt.Errorf("save correction %s: %w", c.ID, err)
	}
	return nil
}

// ---------- pay periods ----------

type periodRepo struct{ db *sql.DB }

const periodSelect = `SELECT id, org_id, starts_at, ends_at, pay_date, status FROM hr_pay_periods`

func scanPeriod(r scanner) (domain.PayPeriod, error) {
	var (
		p                           domain.PayPeriod
		id, org, start, end, status string
	)
	if err := r.Scan(&id, &org, &start, &end, &p.PayDate, &status); err != nil {
		return p, err
	}
	p.ID, p.OrgID, p.Status = domain.PeriodID(id), oam.OrgID(org), domain.PeriodStatus(status)
	var err error
	if p.StartsAt, err = parseTS(start); err != nil {
		return p, err
	}
	p.EndsAt, err = parseTS(end)
	return p, err
}

func (r periodRepo) List(ctx context.Context, org oam.OrgID) ([]domain.PayPeriod, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, periodSelect+` WHERE org_id = ? ORDER BY starts_at`, string(org))
	if err != nil {
		return nil, fmt.Errorf("list pay periods: %w", err)
	}
	defer rows.Close()
	var out []domain.PayPeriod
	for rows.Next() {
		p, err := scanPeriod(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (r periodRepo) one(ctx context.Context, q string, args ...any) (domain.PayPeriod, error) {
	p, err := scanPeriod(db.Q(ctx, r.db).QueryRowContext(ctx, q, args...))
	if errors.Is(err, sql.ErrNoRows) {
		return p, domain.ErrNotFound
	}
	return p, err
}

func (r periodRepo) Get(ctx context.Context, org oam.OrgID, id domain.PeriodID) (domain.PayPeriod, error) {
	return r.one(ctx, periodSelect+` WHERE org_id = ? AND id = ?`, string(org), string(id))
}

func (r periodRepo) At(ctx context.Context, org oam.OrgID, t time.Time) (domain.PayPeriod, error) {
	return r.one(ctx, periodSelect+` WHERE org_id = ? AND starts_at <= ? AND ends_at > ?`, string(org), ts(t), ts(t))
}

// ---------- settings ----------

type settingsRepo struct{ db *sql.DB }

func (r settingsRepo) Get(ctx context.Context, org oam.OrgID) (domain.Settings, error) {
	s := domain.DefaultSettings()
	var (
		tz                       string
		window                   int
		overtime, maxShift       float64
		vacation, sick, personal int
	)
	err := db.Q(ctx, r.db).QueryRowContext(ctx, `
		SELECT timezone, clock_in_window_min, overtime_weekly_hours, max_shift_hours,
		       vacation_days_per_year, sick_days_per_year, personal_days_per_year
		FROM hr_settings WHERE org_id = ?`,
		string(org)).Scan(&tz, &window, &overtime, &maxShift, &vacation, &sick, &personal)
	if errors.Is(err, sql.ErrNoRows) {
		return s, nil
	}
	if err != nil {
		return s, fmt.Errorf("hr settings: %w", err)
	}
	if loc, err := time.LoadLocation(tz); err == nil {
		s.Timezone = loc
	}
	s.ClockInWindow = time.Duration(window) * time.Minute
	s.OvertimeWeeklyHours = overtime
	s.MaxShift = time.Duration(maxShift * float64(time.Hour))
	s.LeaveDays = map[domain.TimeOffKind]int{domain.TimeOffVacation: vacation, domain.TimeOffSick: sick, domain.TimeOffPersonal: personal}
	return s, nil
}

// ---------- people (read-only view of OAM's members and teams) ----------

type peopleRepo struct{ db *sql.DB }

func (r peopleRepo) Get(ctx context.Context, org oam.OrgID, id oam.MemberID) (domain.Person, error) {
	var (
		p                             domain.Person
		mid, morg, role, status, team string
	)
	err := db.Q(ctx, r.db).QueryRowContext(ctx,
		`SELECT id, org_id, name, email, role, status, COALESCE(team_id, '') FROM members WHERE org_id = ? AND id = ?`,
		string(org), string(id)).Scan(&mid, &morg, &p.Name, &p.Email, &role, &status, &team)
	if errors.Is(err, sql.ErrNoRows) {
		return p, domain.ErrNotFound
	}
	if err != nil {
		return p, err
	}
	p.ID, p.OrgID, p.Role, p.Status, p.TeamID = oam.MemberID(mid), oam.OrgID(morg), oam.Role(role), oam.Status(status), oam.TeamID(team)
	return p, nil
}

func (r peopleRepo) Reviewer(ctx context.Context, org oam.OrgID, team oam.TeamID) (oam.MemberID, error) {
	var id string
	err := db.Q(ctx, r.db).QueryRowContext(ctx, `
		SELECT id FROM members
		WHERE org_id = ? AND status = 'Active'
		  AND ((role = 'Supervisor' AND team_id = ? AND ? <> '') OR role IN ('HR Admin', 'Owner'))
		ORDER BY CASE role WHEN 'Supervisor' THEN 0 WHEN 'HR Admin' THEN 1 ELSE 2 END, invited_at
		LIMIT 1`, string(org), string(team), string(team)).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", domain.ErrNotFound
	}
	return oam.MemberID(id), err
}

// Employees joins members to their team, their open punch, the hours they worked in the
// period and their pending corrections, then applies the filters. One query, no N+1.
func (r peopleRepo) Employees(ctx context.Context, f domain.EmployeeFilter) ([]domain.EmployeeSummary, error) {
	var w where
	w.scope(f.Scope)
	status := f.Status
	if status == "" {
		status = oam.StatusActive
	}
	w.add("m.status = ?", string(status))
	if f.TeamID != "" {
		w.add("m.team_id = ?", string(f.TeamID))
	}
	if f.Role != "" {
		w.add("m.role = ?", string(f.Role))
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		like := "%" + strings.ToLower(q) + "%"
		w.add("(lower(m.name) LIKE ? OR lower(m.email) LIKE ?)", like, like)
	}
	if f.ClockedIn != nil {
		if *f.ClockedIn {
			w.add("open.clock_in IS NOT NULL")
		} else {
			w.add("open.clock_in IS NULL")
		}
	}
	args := []any{ts(f.PeriodStart), ts(f.PeriodEnd)}
	args = append(args, w.args...)
	rows, err := db.Q(ctx, r.db).QueryContext(ctx, `
		SELECT m.id, m.org_id, m.name, m.email, m.role, m.status, COALESCE(m.team_id, ''), COALESCE(t.name, ''),
		       open.clock_in,
		       COALESCE(worked.hours, 0),
		       COALESCE(pending.n, 0)
		FROM members m
		LEFT JOIN teams t ON t.id = m.team_id
		LEFT JOIN hr_time_entries open ON open.member_id = m.id AND open.clock_out IS NULL
		LEFT JOIN (
			SELECT member_id, SUM((julianday(clock_out) - julianday(clock_in)) * 24) AS hours
			FROM hr_time_entries
			WHERE clock_out IS NOT NULL AND clock_in >= ? AND clock_in < ?
			GROUP BY member_id
		) worked ON worked.member_id = m.id
		LEFT JOIN (
			SELECT member_id, COUNT(*) AS n FROM hr_time_corrections WHERE status = 'Pending' GROUP BY member_id
		) pending ON pending.member_id = m.id
		WHERE `+w.sql()+`
		ORDER BY m.name`, args...)
	if err != nil {
		return nil, fmt.Errorf("list employees: %w", err)
	}
	defer rows.Close()
	var out []domain.EmployeeSummary
	for rows.Next() {
		var (
			e                           domain.EmployeeSummary
			id, org, role, status, team string
			since                       sql.NullString
		)
		if err := rows.Scan(&id, &org, &e.Name, &e.Email, &role, &status, &team, &e.TeamName, &since, &e.HoursThisPeriod, &e.PendingCorrections); err != nil {
			return nil, err
		}
		e.ID, e.OrgID, e.Role, e.Status, e.TeamID = oam.MemberID(id), oam.OrgID(org), oam.Role(role), oam.Status(status), oam.TeamID(team)
		e.HoursThisPeriod = float64(int64(e.HoursThisPeriod*100+0.5)) / 100
		if since.Valid {
			t, err := parseTS(since.String)
			if err != nil {
				return nil, err
			}
			e.ClockedInSince = &t
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// ---------- ids and transactions ----------

// NewID returns "<prefix>-<12 hex>" ids for new rows.
func NewID(prefix string) string { return prefix + "-" + randomHex(6) }

// Tx runs fn in one SQLite transaction.
type Tx struct{ DB *sql.DB }

// WithinTx commits fn's writes together or not at all.
func (t Tx) WithinTx(ctx context.Context, fn func(ctx context.Context) error) error {
	return db.RunInTx(ctx, t.DB, fn)
}
