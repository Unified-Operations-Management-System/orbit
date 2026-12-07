package domain_test

import (
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
)

func TestBalances(t *testing.T) {
	s := domain.DefaultSettings()
	day := func(month, d int) time.Time { return time.Date(2026, time.Month(month), d, 0, 0, 0, 0, s.Timezone) }
	off := func(kind domain.TimeOffKind, status domain.TimeOffStatus, from, to time.Time) domain.TimeOff {
		return domain.TimeOff{Kind: kind, Status: status, StartsAt: from, EndsAt: to}
	}
	requests := []domain.TimeOff{
		off(domain.TimeOffVacation, domain.TimeOffApproved, day(3, 2), day(3, 7)),     // 5 days
		off(domain.TimeOffVacation, domain.TimeOffPending, day(11, 1), day(11, 3)),    // 2 days, across the clock change
		off(domain.TimeOffVacation, domain.TimeOffRejected, day(6, 1), day(6, 10)),    // doesn't count
		off(domain.TimeOffVacation, domain.TimeOffApproved, day(12, 30), day(12, 33)), // 2 of its 3 days are in 2026
		off(domain.TimeOffSick, domain.TimeOffApproved, day(2, 1), day(2, 8)),         // 7 days: more than allowed
	}
	got := domain.Balances(2026, s, requests)
	want := []domain.LeaveBalance{
		{Kind: domain.TimeOffVacation, Allowed: 10, Used: 7, Pending: 2, Remaining: 1},
		{Kind: domain.TimeOffSick, Allowed: 5, Used: 7, Pending: 0, Remaining: 0},
		{Kind: domain.TimeOffPersonal, Allowed: 3, Remaining: 3},
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("%s: %+v, want %+v", want[i].Kind, got[i], want[i])
		}
	}
	e := domain.NotEnoughLeaveError{Balance: want[0], Asked: 3, Year: 2026}
	if got, want := e.Error(), "you have 1 vacation day left in 2026 and asked for 3; ask HR about unpaid leave"; got != want {
		t.Errorf("%q, want %q", got, want)
	}
}
