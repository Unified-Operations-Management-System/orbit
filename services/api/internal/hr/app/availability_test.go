package app_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/domain"
)

// SCRUM-12: employees set their availability and supervisors can't schedule outside it.

func TestAvailabilityLimitsTheSchedule(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	f.at(1, 9, 0)
	shift := func(day, hour int) app.ShiftInput { // hour in UTC; Toronto is five hours behind
		start := f.monday.AddDate(0, 0, day).Add(time.Duration(hour) * time.Hour)
		return app.ShiftInput{MemberID: "m-3", StartsAt: start, EndsAt: start.Add(8 * time.Hour), Station: "Mixing Line 1"}
	}
	var unavailable domain.UnavailableError

	// The seed: Sam doesn't work Sundays and works Saturdays 8:00 AM - 4:00 PM.
	if _, err := f.svc.CreateShift(ctx, f.who["supervisor"], shift(13, 14)); !errors.As(err, &unavailable) {
		t.Fatalf("Sunday: want UnavailableError, got %v", err)
	}
	if _, err := f.svc.CreateShift(ctx, f.who["supervisor"], shift(12, 12)); !errors.As(err, &unavailable) {
		t.Fatalf("Saturday at 7 AM: want UnavailableError, got %v", err)
	}
	if _, err := f.svc.CreateShift(ctx, f.who["supervisor"], shift(12, 13)); err != nil {
		t.Fatalf("Saturday at 8 AM: %v", err)
	}

	// Sam takes Wednesdays off from now on.
	mine, err := f.svc.Availability(ctx, f.who["employee"], "")
	if err != nil || mine.Day(time.Sunday).Available || mine.UpdatedAt == nil {
		t.Fatalf("seeded week: %+v %v", mine, err)
	}
	days := mine.Days
	days[2] = domain.DayAvailability{Weekday: time.Wednesday}
	if _, err := f.svc.SetAvailability(ctx, f.who["employee"], days[:]); err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.CreateShift(ctx, f.who["supervisor"], shift(16, 12)); !errors.As(err, &unavailable) || unavailable.Error() != "Sam Patel isn't available on Wednesdays" {
		t.Fatalf("Wednesday: want UnavailableError, got %v", err)
	}

	// Supervisors see their team's limits; employees only their own.
	if a, err := f.svc.Availability(ctx, f.who["supervisor"], "m-3"); err != nil || a.Day(time.Wednesday).Available {
		t.Fatalf("supervisor reads Sam's week: %+v %v", a, err)
	}
	if _, err := f.svc.Availability(ctx, f.who["employee"], "m-2"); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("employee reads Jordan's week: want ErrNotFound, got %v", err)
	}
	week := app.ScheduleQuery{From: f.monday.AddDate(0, 0, 14), To: f.monday.AddDate(0, 0, 21)}
	if s, err := f.svc.Schedule(ctx, f.who["supervisor"], week); err != nil || len(s.Availability) != 1 {
		t.Fatalf("supervisor's schedule: %+v %v", s.Availability, err)
	}
	if s, err := f.svc.Schedule(ctx, f.who["employee"], week); err != nil || len(s.Availability) != 0 {
		t.Fatalf("employee's schedule: %+v %v", s.Availability, err)
	}
}

func TestSetAvailabilityRejectsBadWeeks(t *testing.T) {
	f := setup(t)
	full := domain.FullAvailability("", "", "")
	days := full.Days
	days[0].From, days[0].To = 600, 540
	if _, err := f.svc.SetAvailability(context.Background(), f.who["employee"], days[:]); !isField(err, "days") {
		t.Fatalf("backwards hours: want a days error, got %v", err)
	}
}
