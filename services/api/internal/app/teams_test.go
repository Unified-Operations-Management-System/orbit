package app

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
)

// TestTeamsFollowContract drives GET /teams through the real HTTP stack and checks
// that the role scope matches BR-OAM-R09: company-wide for the owner and HR admin,
// own team for a supervisor and an employee.
func TestTeamsFollowContract(t *testing.T) {
	c := newContractClient(t)
	as := func(token string) *contractClient { c.token = token; return c }

	if code, _ := as("").do(http.MethodGet, "/teams", nil); code != http.StatusUnauthorized {
		t.Fatalf("teams without a token: %d", code)
	}

	list := func(token string) []oapi.Team {
		t.Helper()
		code, body := as(token).do(http.MethodGet, "/teams", nil)
		if code != http.StatusOK {
			t.Fatalf("GET /teams as %s: %d %s", token, code, body)
		}
		var list oapi.TeamList
		if err := json.Unmarshal(body, &list); err != nil {
			t.Fatalf("decode team list: %v\nbody: %s", err, body)
		}
		return list.Items
	}

	all := list("dev:owner")
	if len(all) != 2 || all[0].Name != "Production line 1" || all[1].Name != "Production line 2" {
		t.Fatalf("owner sees %+v, want Production line 1 and 2", all)
	}
	if all[0].Id != "team-line-1" || all[0].SupervisorId == nil || *all[0].SupervisorId != "m-2" || all[0].MemberCount != 3 {
		t.Fatalf("Line 1 = %+v, want supervisor m-2 and 3 members", all[0])
	}
	if all[1].SupervisorId != nil || all[1].MemberCount != 1 {
		t.Fatalf("Line 2 = %+v, want no supervisor and 1 member", all[1])
	}
	if got := list("dev:hr-admin"); len(got) != 2 {
		t.Fatalf("hr admin sees %d teams, want 2", len(got))
	}
	if got := list("dev:supervisor"); len(got) != 1 || got[0].Id != "team-line-1" {
		t.Fatalf("supervisor sees %+v, want only team-line-1", got)
	}
	if got := list("dev:employee"); len(got) != 1 || got[0].Id != "team-line-1" {
		t.Fatalf("employee sees %+v, want only team-line-1", got)
	}
}
