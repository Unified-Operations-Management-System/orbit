package domain_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
)

func TestValidateTimeOff(t *testing.T) {
	now := time.Date(2026, 11, 16, 15, 0, 0, 0, time.UTC)
	day := time.Date(2026, 11, 20, 5, 0, 0, 0, time.UTC) // midnight in Toronto
	field := func(err error) string {
		var ve domain.ValidationError
		if !errors.As(err, &ve) {
			return ""
		}
		return ve.Field
	}
	cases := []struct {
		name       string
		start, end time.Time
		kind       domain.TimeOffKind
		note       string
		want       string
	}{
		{"one day", day, day.AddDate(0, 0, 1), domain.TimeOffVacation, "", ""},
		{"today, still running", now.Add(-6 * time.Hour), now.Add(18 * time.Hour), domain.TimeOffSick, "", ""},
		{"unknown kind", day, day.AddDate(0, 0, 1), "Holiday", "", "kind"},
		{"ends before it starts", day, day, domain.TimeOffVacation, "", "endsAt"},
		{"already over", now.Add(-48 * time.Hour), now.Add(-24 * time.Hour), domain.TimeOffPersonal, "", "endsAt"},
		{"longer than 30 days", day, day.AddDate(0, 0, 31), domain.TimeOffVacation, "", "endsAt"},
		{"long note", day, day.AddDate(0, 0, 1), domain.TimeOffVacation, strings.Repeat("x", domain.MaxTimeOffNote+1), "note"},
	}
	for _, c := range cases {
		if got := field(domain.ValidateTimeOff(c.start, c.end, c.kind, c.note, now)); got != c.want {
			t.Errorf("%s: field %q, want %q", c.name, got, c.want)
		}
	}
}

func TestTimeOffMessages(t *testing.T) {
	loc, _ := time.LoadLocation("America/Toronto")
	wed := time.Date(2026, 12, 2, 5, 0, 0, 0, time.UTC) // Wed, Dec 2 at midnight in Toronto
	one := domain.TimeOff{MemberName: "Sam Patel", Kind: domain.TimeOffVacation, StartsAt: wed, EndsAt: wed.AddDate(0, 0, 1)}
	if got, want := (domain.OnTimeOffError{TimeOff: one, Loc: loc}).Error(), "Sam Patel has approved vacation Wed, Dec 2"; got != want {
		t.Errorf("one day: %q, want %q", got, want)
	}
	three := one
	three.EndsAt = wed.AddDate(0, 0, 3)
	if got, want := (domain.TimeOffOverlapError{With: three, Loc: loc}).Error(), "you already asked for vacation off Wed, Dec 2 – Fri, Dec 4"; got != want {
		t.Errorf("three days: %q, want %q", got, want)
	}
}

func TestTimeOffActive(t *testing.T) {
	for status, want := range map[domain.TimeOffStatus]bool{
		domain.TimeOffPending: true, domain.TimeOffApproved: true, domain.TimeOffRejected: false, domain.TimeOffWithdrawn: false,
	} {
		if got := (domain.TimeOff{Status: status}).Active(); got != want {
			t.Errorf("%s: %v, want %v", status, got, want)
		}
	}
}
