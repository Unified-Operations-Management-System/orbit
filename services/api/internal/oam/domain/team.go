package domain

// Team is a group of employees led by a supervisor on a shift or line.
type Team struct {
	ID    TeamID
	OrgID OrgID
	Name  string
	// SupervisorID is the member who leads the team; empty when nobody leads it.
	SupervisorID MemberID
}
