package domain

import (
	"fmt"
	"strings"
	"time"
)

// Business rules for time off (SCRUM-16): an employee requests leave, their supervisor (or
// the owner / an HR administrator) approves or rejects it, and a pending request can be
// withdrawn. Approved leave keeps the employee off the schedule.

const (
	// MaxTimeOffDays caps one request; longer leave goes through HR.
	MaxTimeOffDays = 30
	// MaxTimeOffNote caps the employee's note.
	MaxTimeOffNote = 500
)

// TimeOffOverlapError says a request overlaps another pending or approved request.
type TimeOffOverlapError struct {
	With TimeOff
	Loc  *time.Location
}

func (e TimeOffOverlapError) Error() string {
	return fmt.Sprintf("you already asked for %s off %s", strings.ToLower(string(e.With.Kind)), describeDays(e.With.StartsAt, e.With.EndsAt, e.Loc))
}

// OnTimeOffError says a shift falls in the employee's approved time off.
type OnTimeOffError struct {
	TimeOff TimeOff
	Loc     *time.Location
}

func (e OnTimeOffError) Error() string {
	return fmt.Sprintf("%s has approved %s %s", e.TimeOff.MemberName, strings.ToLower(string(e.TimeOff.Kind)), describeDays(e.TimeOff.StartsAt, e.TimeOff.EndsAt, e.Loc))
}

// ValidKind reports whether k is a kind of time off the company offers.
func ValidKind(k TimeOffKind) bool {
	return k == TimeOffVacation || k == TimeOffSick || k == TimeOffPersonal
}

// ValidateTimeOff checks a new request: a known kind, ends after it starts, isn't over
// already, is at most MaxTimeOffDays long, and has a short note.
func ValidateTimeOff(start, end time.Time, kind TimeOffKind, note string, now time.Time) error {
	switch {
	case !ValidKind(kind):
		return ValidationError{Field: "kind", Message: "must be Vacation, Sick or Personal"}
	case !end.After(start):
		return ValidationError{Field: "endsAt", Message: "must be after the start"}
	case !end.After(now):
		return ValidationError{Field: "endsAt", Message: "is already over"}
	case end.Sub(start) > MaxTimeOffDays*24*time.Hour:
		return ValidationError{Field: "endsAt", Message: fmt.Sprintf("time off can be at most %d days; ask HR for longer leave", MaxTimeOffDays)}
	case len(note) > MaxTimeOffNote:
		return ValidationError{Field: "note", Message: fmt.Sprintf("must be at most %d characters", MaxTimeOffNote)}
	}
	return nil
}

// describeDays is "Wed, Dec 2" for one day, else "Wed, Dec 2 – Fri, Dec 4", in the company's
// time zone. Time off ends at midnight, so the last day is the one before EndsAt.
func describeDays(start, end time.Time, loc *time.Location) string {
	if loc == nil {
		loc = time.UTC
	}
	first, last := start.In(loc), end.Add(-time.Nanosecond).In(loc)
	if first.YearDay() == last.YearDay() && first.Year() == last.Year() {
		return first.Format("Mon, Jan 2")
	}
	return first.Format("Mon, Jan 2") + " – " + last.Format("Mon, Jan 2")
}
