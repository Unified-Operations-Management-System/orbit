package domain

import (
	"fmt"
	"time"

	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// Business rules for availability (SCRUM-12): each employee says which days of the week
// they can work and between which hours. Supervisors can't schedule them outside it.

// EndOfDay is the last minute a day's availability can reach (midnight that night).
const EndOfDay = 24 * 60

// DayAvailability is one day of the week. From and To are minutes after local midnight;
// 0 and EndOfDay mean the whole day.
type DayAvailability struct {
	Weekday   time.Weekday
	Available bool
	From, To  int
}

// AllDay reports whether the day has no hour limits.
func (d DayAvailability) AllDay() bool { return d.From == 0 && d.To == EndOfDay }

// Availability is an employee's week, Monday first.
type Availability struct {
	OrgID      oam.OrgID
	MemberID   oam.MemberID
	MemberName string
	Days       [7]DayAvailability
	UpdatedAt  *time.Time // nil until the employee saves it
}

// Weekdays in the order the week is shown: Monday to Sunday.
var Weekdays = [7]time.Weekday{time.Monday, time.Tuesday, time.Wednesday, time.Thursday, time.Friday, time.Saturday, time.Sunday}

// IsoDay is 1 for Monday through 7 for Sunday.
func IsoDay(d time.Weekday) int {
	if d == time.Sunday {
		return 7
	}
	return int(d)
}

// FullAvailability is the default: every day, all day.
func FullAvailability(org oam.OrgID, member oam.MemberID, name string) Availability {
	a := Availability{OrgID: org, MemberID: member, MemberName: name}
	for i, d := range Weekdays {
		a.Days[i] = DayAvailability{Weekday: d, Available: true, To: EndOfDay}
	}
	return a
}

// Day returns the availability for a weekday.
func (a Availability) Day(d time.Weekday) DayAvailability { return a.Days[IsoDay(d)-1] }

// ValidateDays checks a new week: each weekday once, and on available days a window of at
// least an hour, on the quarter hour.
func ValidateDays(days []DayAvailability) error {
	if len(days) != 7 {
		return ValidationError{Field: "days", Message: "must list all 7 days of the week"}
	}
	seen := map[time.Weekday]bool{}
	for _, d := range days {
		if seen[d.Weekday] {
			return ValidationError{Field: "days", Message: fmt.Sprintf("%s is listed twice", d.Weekday)}
		}
		seen[d.Weekday] = true
		if !d.Available {
			continue
		}
		switch {
		case d.From < 0 || d.To > EndOfDay || d.To <= d.From:
			return ValidationError{Field: "days", Message: fmt.Sprintf("on %s the end must be after the start", d.Weekday)}
		case d.To-d.From < 60:
			return ValidationError{Field: "days", Message: fmt.Sprintf("on %s give at least one hour", d.Weekday)}
		case d.From%15 != 0 || d.To%15 != 0:
			return ValidationError{Field: "days", Message: fmt.Sprintf("on %s use times on the quarter hour", d.Weekday)}
		}
	}
	return nil
}

// Fits reports whether a shift from start to end falls inside the employee's availability
// for the day it starts, in the company's time zone.
func (a Availability) Fits(start, end time.Time, loc *time.Location) (DayAvailability, bool) {
	local := start.In(loc)
	day := a.Day(local.Weekday())
	if !day.Available {
		return day, false
	}
	from := local.Hour()*60 + local.Minute()
	to := from + int(end.Sub(start).Minutes())
	return day, from >= day.From && to <= day.To
}

// UnavailableError says a shift falls outside the employee's availability.
type UnavailableError struct {
	Name string
	Day  DayAvailability
}

func (e UnavailableError) Error() string {
	if !e.Day.Available {
		return fmt.Sprintf("%s isn't available on %ss", e.Name, e.Day.Weekday)
	}
	return fmt.Sprintf("%s is only available %s – %s on %ss", e.Name, ClockText(e.Day.From), ClockText(e.Day.To), e.Day.Weekday)
}

// ClockText is "8:00 AM" for 480 minutes, "12:00 AM" for midnight at either end.
func ClockText(min int) string {
	return time.Date(2000, 1, 1, 0, min%EndOfDay, 0, 0, time.UTC).Format("3:04 PM")
}
