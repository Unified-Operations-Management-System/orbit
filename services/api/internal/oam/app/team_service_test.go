package app_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/infra"
)

func TestListTeamsScope(t *testing.T) {
	ctx := context.Background()
	members := infra.NewMemoryMemberRepository(infra.DemoMembers(time.Now().UTC())...)
	svc := app.NewTeamService(infra.NewMemoryTeamRepository(infra.DemoTeams()...), members)

	cases := []struct {
		name   string
		who    domain.MemberID
		want   []domain.TeamID
		counts []int
	}{
		{"owner sees every team", "m-1", []domain.TeamID{infra.DemoTeamLine1, infra.DemoTeamLine2}, []int{3, 1}},
		{"hr admin sees every team", "m-4", []domain.TeamID{infra.DemoTeamLine1, infra.DemoTeamLine2}, []int{3, 1}},
		{"supervisor sees own team", "m-2", []domain.TeamID{infra.DemoTeamLine1}, []int{3}},
		{"employee sees own team", "m-3", []domain.TeamID{infra.DemoTeamLine1}, []int{3}},
		{"employee on line 2 sees line 2", "m-6", []domain.TeamID{infra.DemoTeamLine2}, []int{1}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := svc.ListTeams(ctx, principalFor(t, members, tc.who))
			if err != nil {
				t.Fatal(err)
			}
			if len(got) != len(tc.want) {
				t.Fatalf("got %d teams, want %d: %+v", len(got), len(tc.want), got)
			}
			for i, team := range got {
				if team.Team.ID != tc.want[i] || team.MemberCount != tc.counts[i] {
					t.Fatalf("team %d = %+v, want %s with %d members", i, team, tc.want[i], tc.counts[i])
				}
			}
		})
	}
}

func TestListTeamsWithoutTeam(t *testing.T) {
	ctx := context.Background()
	members := infra.NewMemoryMemberRepository(infra.DemoMembers(time.Now().UTC())...)
	svc := app.NewTeamService(infra.NewMemoryTeamRepository(infra.DemoTeams()...), members)

	for _, id := range []domain.MemberID{"m-2", "m-3"} {
		p := principalFor(t, members, id)
		p.TeamID = ""
		got, err := svc.ListTeams(ctx, p)
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != 0 {
			t.Fatalf("%s without a team saw %+v, want none", id, got)
		}
	}
}

func TestListTeamsSeedsDemoTeams(t *testing.T) {
	teams := infra.DemoTeams()
	if len(teams) != 2 || teams[0].Name != "Production line 1" || teams[1].Name != "Production line 2" {
		t.Fatalf("demo teams = %+v, want Production line 1 and 2", teams)
	}
	if teams[0].SupervisorID != "m-2" || teams[1].SupervisorID != "" {
		t.Fatalf("demo supervisors = %q %q, want m-2 and none", teams[0].SupervisorID, teams[1].SupervisorID)
	}
	for _, team := range teams {
		if team.OrgID != infra.DemoOrg || !strings.HasPrefix(string(team.ID), "team-line-") {
			t.Fatalf("demo team = %+v, want the demo org and a line id", team)
		}
	}
}
