package app

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// TestHrTimeOffFollowsContract drives time-off requests (SCRUM-16) through the real HTTP
// stack: an employee asks, can't approve, overlapping asks are refused, the supervisor
// approves, and the approved day blocks scheduling.
func TestHrTimeOffFollowsContract(t *testing.T) {
	c := newContractClient(t)
	decode := func(body []byte, v any) {
		t.Helper()
		if err := json.Unmarshal(body, v); err != nil {
			t.Fatalf("decode: %v\n%s", err, body)
		}
	}
	// A Thursday five weeks out, midnight in Toronto: clear of the seed.
	day := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, 35)
	for day.Weekday() != time.Thursday {
		day = day.AddDate(0, 0, 1)
	}
	day = day.Add(5 * time.Hour)
	ask := map[string]any{"startsAt": day, "endsAt": day.AddDate(0, 0, 1), "kind": "Vacation", "note": "Long weekend"}

	c.token = "dev:employee"
	code, raw := c.do(http.MethodPost, "/hr/time-off", ask)
	var to oapi.TimeOff
	decode(raw, &to)
	if code != http.StatusCreated || to.Status != oapi.TimeOffPending || to.MemberName != "Sam Patel" {
		t.Fatalf("request: %d %s", code, raw)
	}
	if code, _ := c.do(http.MethodPost, "/hr/time-off", ask); code != http.StatusUnprocessableEntity {
		t.Fatalf("same days again: want 422, got %d", code)
	}
	if code, _ := c.do(http.MethodPost, "/hr/time-off/"+to.Id+"/approve", nil); code != http.StatusForbidden {
		t.Fatalf("employee approves: want 403, got %d", code)
	}

	c.token = "dev:supervisor"
	if code, _ := c.do(http.MethodPost, "/hr/time-off/"+to.Id+"/withdraw", nil); code != http.StatusNotFound {
		t.Fatalf("withdraw someone else's: want 404, got %d", code)
	}
	code, raw = c.do(http.MethodGet, "/hr/time-off?status=Pending", nil)
	var pending []oapi.TimeOff
	decode(raw, &pending)
	if code != http.StatusOK || len(pending) != 2 {
		t.Fatalf("supervisor's pending list: %d %s", code, raw)
	}
	code, raw = c.do(http.MethodPost, "/hr/time-off/"+to.Id+"/approve", nil)
	decode(raw, &to)
	if code != http.StatusOK || to.Status != oapi.TimeOffApproved || to.ReviewerId == nil {
		t.Fatalf("approve: %d %s", code, raw)
	}
	if code, _ := c.do(http.MethodPost, "/hr/time-off/"+to.Id+"/reject", nil); code != http.StatusConflict {
		t.Fatalf("reject after approve: want 409, got %d", code)
	}

	shift := map[string]any{"memberId": "m-3", "startsAt": day.Add(7 * time.Hour), "endsAt": day.Add(15 * time.Hour), "station": "Mixing Line 1"}
	if code, raw := c.do(http.MethodPost, "/hr/shifts", shift); code != http.StatusUnprocessableEntity {
		t.Fatalf("schedule on approved leave: want 422, got %d %s", code, raw)
	}
}
