package domain

import (
	"fmt"
	"strings"
	"time"
)

// Business rules for leave balance (SCRUM-20): each kind of time off has a yearly allowance.
// Approved days are used; pending days are held until they're reviewed. A request can't
// ask for more days than are left in the year it falls in.

// LeaveBalance is one kind of time off for one calendar year.
type LeaveBalance struct {
	Kind      TimeOffKind
	Allowed   int // days per year
	Used      int // approved
	Pending   int // asked for, not reviewed yet
	Remaining int // Allowed - Used - Pending, never below 0
}

// YearBounds is local midnight on Jan 1 of year and of the year after.
func YearBounds(year int, loc *time.Location) (time.Time, time.Time) {
	return time.Date(year, 1, 1, 0, 0, 0, 0, loc), time.Date(year+1, 1, 1, 0, 0, 0, 0, loc)
}

// DaysIn counts the local days of time off inside [from, to). Requests run from midnight to
// midnight, so rounding the hours handles the 23- and 25-hour days around clock changes.
func DaysIn(t TimeOff, from, to time.Time) int {
	start, end := t.StartsAt, t.EndsAt
	if start.Before(from) {
		start = from
	}
	if end.After(to) {
		end = to
	}
	if !end.After(start) {
		return 0
	}
	days := int(end.Sub(start).Hours()/24 + 0.5)
	return max(days, 1)
}

// Balances works out every kind's balance for a year from the member's requests.
func Balances(year int, s Settings, requests []TimeOff) []LeaveBalance {
	from, to := YearBounds(year, s.Timezone)
	out := make([]LeaveBalance, 0, 3)
	for _, kind := range []TimeOffKind{TimeOffVacation, TimeOffSick, TimeOffPersonal} {
		b := LeaveBalance{Kind: kind, Allowed: s.LeaveDays[kind]}
		for _, t := range requests {
			if t.Kind != kind {
				continue
			}
			switch t.Status {
			case TimeOffApproved:
				b.Used += DaysIn(t, from, to)
			case TimeOffPending:
				b.Pending += DaysIn(t, from, to)
			}
		}
		b.Remaining = max(b.Allowed-b.Used-b.Pending, 0)
		out = append(out, b)
	}
	return out
}

// Balance picks one kind out of Balances.
func Balance(year int, s Settings, requests []TimeOff, kind TimeOffKind) LeaveBalance {
	for _, b := range Balances(year, s, requests) {
		if b.Kind == kind {
			return b
		}
	}
	return LeaveBalance{Kind: kind}
}

// NotEnoughLeaveError says a request asks for more days than are left.
type NotEnoughLeaveError struct {
	Balance LeaveBalance
	Asked   int
	Year    int
}

func (e NotEnoughLeaveError) Error() string {
	kind := strings.ToLower(string(e.Balance.Kind))
	return fmt.Sprintf("you have %s left in %d and asked for %d; ask HR about unpaid leave",
		plural(e.Balance.Remaining, kind+" day"), e.Year, e.Asked)
}

func plural(n int, word string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", word)
	}
	return fmt.Sprintf("%d %ss", n, word)
}
