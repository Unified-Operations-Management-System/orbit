package app

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// TestHrPlanningFollowsContract drives availability (SCRUM-12), leave balance (SCRUM-20)
// and shift swaps (SCRUM-15) through the real HTTP stack.
func TestHrPlanningFollowsContract(t *testing.T) {
	c := newContractClient(t)
	decode := func(body []byte, v any) {
		t.Helper()
		if err := json.Unmarshal(body, v); err != nil {
			t.Fatalf("decode: %v\n%s", err, body)
		}
	}

	// Availability: Sam reads his week, takes Thursdays off, and the supervisor can't
	// schedule him on one.
	c.token = "dev:employee"
	code, raw := c.do(http.MethodGet, "/hr/availability", nil)
	var week oapi.Availability
	decode(raw, &week)
	if code != http.StatusOK || len(week.Days) != 7 || week.Days[6].Available || week.Days[5].From != "08:00" {
		t.Fatalf("Sam's week: %d %s", code, raw)
	}
	week.Days[3] = oapi.DayAvailability{Weekday: 4, Available: false, From: "00:00", To: "24:00"}
	if code, raw := c.do(http.MethodPut, "/hr/availability", oapi.SetAvailabilityRequest{Days: week.Days}); code != http.StatusOK {
		t.Fatalf("save week: %d %s", code, raw)
	}
	bad := append([]oapi.DayAvailability{}, week.Days...)
	bad[0] = oapi.DayAvailability{Weekday: 1, Available: true, From: "10:00", To: "09:00"}
	if code, _ := c.do(http.MethodPut, "/hr/availability", oapi.SetAvailabilityRequest{Days: bad}); code != http.StatusUnprocessableEntity {
		t.Fatalf("backwards hours: want 422, got %d", code)
	}

	c.token = "dev:supervisor"
	thu := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, 35)
	for thu.Weekday() != time.Thursday {
		thu = thu.AddDate(0, 0, 1)
	}
	shift := map[string]any{"memberId": "m-3", "startsAt": thu.Add(13 * time.Hour), "endsAt": thu.Add(21 * time.Hour), "station": "Mixing Line 1"}
	if code, raw := c.do(http.MethodPost, "/hr/shifts", shift); code != http.StatusUnprocessableEntity {
		t.Fatalf("Thursday after Sam took it off: want 422, got %d %s", code, raw)
	}
	code, raw = c.do(http.MethodGet, "/hr/shifts", nil)
	var sched oapi.Schedule
	decode(raw, &sched)
	if code != http.StatusOK || len(sched.Availability) != 1 || sched.Availability[0].MemberName != "Sam Patel" {
		t.Fatalf("schedule availability: %d %+v", code, sched.Availability)
	}

	// Leave balance: three kinds with the default allowances.
	c.token = "dev:employee"
	code, raw = c.do(http.MethodGet, "/hr/time-off/balance", nil)
	var bal oapi.LeaveBalances
	decode(raw, &bal)
	if code != http.StatusOK || len(bal.Balances) != 3 || bal.Balances[0].Kind != "Vacation" || bal.Balances[0].Allowed != 10 {
		t.Fatalf("balance: %d %s", code, raw)
	}
	if code, _ := c.do(http.MethodGet, "/hr/time-off/balance?memberId=m-2", nil); code != http.StatusNotFound {
		t.Fatalf("someone else's balance: want 404, got %d", code)
	}

	// Swaps: Sam hands a published shift to Jordan; the owner approves.
	code, raw = c.do(http.MethodGet, "/hr/shifts", nil)
	decode(raw, &sched)
	// The first of Sam's upcoming shifts that Jordan is free to take.
	var mine *oapi.Shift
	for i, sh := range sched.Shifts {
		if sh.MemberId != "m-3" || !sh.StartsAt.After(time.Now().Add(time.Hour)) {
			continue
		}
		code, raw := c.do(http.MethodGet, "/hr/shifts/"+sh.Id+"/swap-candidates", nil)
		var cands []oapi.SwapCandidate
		decode(raw, &cands)
		if code != http.StatusOK || len(cands) != 1 || cands[0].MemberId != "m-2" {
			t.Fatalf("candidates: %d %s", code, raw)
		}
		if cands[0].Free {
			mine = &sched.Shifts[i]
			break
		}
		if cands[0].Reason == nil {
			t.Fatalf("busy without a reason: %s", raw)
		}
	}
	if mine == nil {
		t.Fatal("Jordan isn't free for any of Sam's upcoming shifts")
	}
	if code, raw := c.do(http.MethodPost, "/hr/shift-swaps", oapi.RequestSwapRequest{ShiftId: mine.Id, ToMemberId: "m-6"}); code != http.StatusUnprocessableEntity {
		t.Fatalf("to another team: want 422, got %d %s", code, raw)
	}
	code, raw = c.do(http.MethodPost, "/hr/shift-swaps", oapi.RequestSwapRequest{ShiftId: mine.Id, ToMemberId: "m-2"})
	var sw oapi.ShiftSwap
	decode(raw, &sw)
	if code != http.StatusCreated || sw.Status != oapi.SwapPending {
		t.Fatalf("request swap: %d %s", code, raw)
	}
	if code, _ := c.do(http.MethodPost, "/hr/shift-swaps", oapi.RequestSwapRequest{ShiftId: mine.Id, ToMemberId: "m-2"}); code != http.StatusConflict {
		t.Fatalf("second swap: want 409, got %d", code)
	}
	c.token = "dev:supervisor"
	if code, _ := c.do(http.MethodPost, "/hr/shift-swaps/"+sw.Id+"/approve", nil); code != http.StatusForbidden {
		t.Fatalf("Jordan approves his own pickup: want 403, got %d", code)
	}
	c.token = "dev:owner"
	code, raw = c.do(http.MethodPost, "/hr/shift-swaps/"+sw.Id+"/approve", nil)
	decode(raw, &sw)
	if code != http.StatusOK || sw.Status != oapi.SwapApproved || sw.Shift.MemberId != "m-2" {
		t.Fatalf("owner approves: %d %s", code, raw)
	}
}
