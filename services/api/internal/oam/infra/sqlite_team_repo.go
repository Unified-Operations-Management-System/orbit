package infra

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/db"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// SQLiteTeamRepository stores teams in the shared Orbit database (table `teams`,
// see migrations/). It joins a transaction started with db.RunInTx.
type SQLiteTeamRepository struct {
	db *sql.DB
}

var _ domain.TeamRepository = (*SQLiteTeamRepository)(nil)

// NewSQLiteTeamRepository returns a repository over conn.
func NewSQLiteTeamRepository(conn *sql.DB) *SQLiteTeamRepository {
	return &SQLiteTeamRepository{db: conn}
}

const teamColumns = `id, org_id, name, supervisor_id`

// ListByOrg returns the organization's teams sorted by name.
func (r *SQLiteTeamRepository) ListByOrg(ctx context.Context, org domain.OrgID) ([]domain.Team, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx,
		`SELECT `+teamColumns+` FROM teams WHERE org_id = ? ORDER BY name`, string(org))
	if err != nil {
		return nil, fmt.Errorf("list teams: %w", err)
	}
	defer rows.Close()
	var out []domain.Team
	for rows.Next() {
		t, err := scanTeam(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func scanTeam(s scanner) (domain.Team, error) {
	var (
		t             domain.Team
		id, org, name string
		supervisor    sql.NullString
	)
	if err := s.Scan(&id, &org, &name, &supervisor); err != nil {
		return domain.Team{}, err
	}
	t = domain.Team{
		ID: domain.TeamID(id), OrgID: domain.OrgID(org), Name: name,
		SupervisorID: domain.MemberID(supervisor.String),
	}
	return t, nil
}
