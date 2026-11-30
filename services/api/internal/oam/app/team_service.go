package app

import (
	"context"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// TeamSummary is a team together with how many members are on it.
type TeamSummary struct {
	Team        domain.Team
	MemberCount int
}

// TeamService lists the teams of an organization.
type TeamService struct {
	teams   domain.TeamRepository
	members domain.MemberRepository
}

// NewTeamService wires a TeamService from its repositories.
func NewTeamService(teams domain.TeamRepository, members domain.MemberRepository) *TeamService {
	return &TeamService{teams: teams, members: members}
}

// ListTeams returns the teams the caller's role may see (BR-OAM-R09): the owner
// and HR administrators see every team, a supervisor and an employee only their
// own team. The member count includes every member assigned to the team.
func (s *TeamService) ListTeams(ctx context.Context, p Principal) ([]TeamSummary, error) {
	all, err := s.teams.ListByOrg(ctx, p.OrgID)
	if err != nil {
		return nil, err
	}
	var members []domain.Member
	if len(all) > 0 {
		members, err = s.members.ListByOrg(ctx, p.OrgID)
		if err != nil {
			return nil, err
		}
	}
	counts := make(map[domain.TeamID]int, len(all))
	for _, m := range members {
		if m.TeamID != "" {
			counts[m.TeamID]++
		}
	}
	out := make([]TeamSummary, 0, len(all))
	for _, t := range all {
		if !canSeeTeam(p, t) {
			continue
		}
		out = append(out, TeamSummary{Team: t, MemberCount: counts[t.ID]})
	}
	return out, nil
}

func canSeeTeam(p Principal, t domain.Team) bool {
	if domain.ScopeOf(p.Role) == domain.ScopeCompany {
		return true
	}
	return p.TeamID != "" && t.ID == p.TeamID
}
