package domain_test

import (
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
)

func week(change func(d *domain.DayAvailability)) []domain.DayAvailability {
	a := domain.FullAvailability("org", "m", "Sam Patel")
	days := a.Days[:]
	for i := range days {
		change(&days[i])
	}
	return days
}

func TestValidateDays(t *testing.T) {
	if err := domain.ValidateDays(week(func(*domain.DayAvailability) {})); err != nil {
		t.Fatalf("full week: %v", err)
	}
	if err := domain.ValidateDays(week(func(*domain.DayAvailability) {})[:6]); err == nil {
		t.Error("six days: want an error")
	}
	cases := map[string]func(d *domain.DayAvailability){
		"backwards":  func(d *domain.DayAvailability) { d.From, d.To = 600, 480 },
		"too short":  func(d *domain.DayAvailability) { d.From, d.To = 480, 510 },
		"odd minute": func(d *domain.DayAvailability) { d.From, d.To = 487, 960 },
	}
	for name, c := range cases {
		if err := domain.ValidateDays(week(c)); err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
	// An unavailable day's hours don't matter.
	if err := domain.ValidateDays(week(func(d *domain.DayAvailability) { d.Available, d.From, d.To = false, 0, 0 })); err != nil {
		t.Errorf("all days off: %v", err)
	}
}

func TestAvailabilityFits(t *testing.T) {
	loc, _ := time.LoadLocation("America/Toronto")
	a := domain.FullAvailability("org", "m", "Sam Patel")
	a.Days[5] = domain.DayAvailability{Weekday: time.Saturday, Available: true, From: 480, To: 960}
	a.Days[6] = domain.DayAvailability{Weekday: time.Sunday}
	at := func(day, hour int) time.Time { return time.Date(2026, 12, day, hour, 0, 0, 0, loc) } // Dec 5 is a Saturday

	cases := []struct {
		name       string
		start, end time.Time
		want       bool
	}{
		{"weekday evening, ends at midnight", at(4, 16), at(5, 0), true},
		{"Saturday inside the hours", at(5, 8), at(5, 16), true},
		{"Saturday starting too early", at(5, 7), at(5, 15), false},
		{"Sunday", at(6, 9), at(6, 17), false},
	}
	for _, c := range cases {
		if _, got := a.Fits(c.start, c.end, loc); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}

	if got, want := (domain.UnavailableError{Name: "Sam Patel", Day: a.Days[6]}).Error(), "Sam Patel isn't available on Sundays"; got != want {
		t.Errorf("%q, want %q", got, want)
	}
	if got, want := (domain.UnavailableError{Name: "Sam Patel", Day: a.Days[5]}).Error(), "Sam Patel is only available 8:00 AM – 4:00 PM on Saturdays"; got != want {
		t.Errorf("%q, want %q", got, want)
	}
}
