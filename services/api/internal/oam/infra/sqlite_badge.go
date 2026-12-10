package infra

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/db"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// SQLiteBadgeStore stores one badge per member in oam_badges.
type SQLiteBadgeStore struct{ db *sql.DB }

var _ domain.BadgeStore = (*SQLiteBadgeStore)(nil)

// NewSQLiteBadgeStore returns a badge store over conn.
func NewSQLiteBadgeStore(conn *sql.DB) *SQLiteBadgeStore {
	return &SQLiteBadgeStore{db: conn}
}

const badgeColumns = `b.id, b.member_id, b.secret_hash, b.nfc_uid_hash, b.pin_hash,
	b.failed_attempts, b.locked_until, b.revoked_at, b.created_at`

// GetByMember returns domain.ErrNotFound if the member has no badge.
func (s *SQLiteBadgeStore) GetByMember(ctx context.Context, org domain.OrgID, member domain.MemberID) (domain.Badge, error) {
	row := db.Q(ctx, s.db).QueryRowContext(ctx, `
		SELECT `+badgeColumns+` FROM oam_badges b JOIN members m ON m.id = b.member_id
		WHERE m.org_id = ? AND b.member_id = ?`, string(org), string(member))
	return oneBadge(row)
}

// GetBySecretHash returns domain.ErrNotFound if no badge carries that QR hash.
func (s *SQLiteBadgeStore) GetBySecretHash(ctx context.Context, org domain.OrgID, hash string) (domain.Badge, error) {
	row := db.Q(ctx, s.db).QueryRowContext(ctx, `
		SELECT `+badgeColumns+` FROM oam_badges b JOIN members m ON m.id = b.member_id
		WHERE m.org_id = ? AND b.secret_hash = ?`, string(org), hash)
	return oneBadge(row)
}

// GetByNFCUIDHash returns domain.ErrNotFound if no badge carries that tag.
func (s *SQLiteBadgeStore) GetByNFCUIDHash(ctx context.Context, org domain.OrgID, hash string) (domain.Badge, error) {
	row := db.Q(ctx, s.db).QueryRowContext(ctx, `
		SELECT `+badgeColumns+` FROM oam_badges b JOIN members m ON m.id = b.member_id
		WHERE m.org_id = ? AND b.nfc_uid_hash = ?`, string(org), hash)
	return oneBadge(row)
}

// Save inserts the badge or replaces the member's existing one, so issuing a new
// badge rotates the old secret in place.
func (s *SQLiteBadgeStore) Save(ctx context.Context, badge domain.Badge) error {
	_, err := db.Q(ctx, s.db).ExecContext(ctx, `
		INSERT INTO oam_badges (id, member_id, secret_hash, nfc_uid_hash, pin_hash,
			failed_attempts, locked_until, revoked_at, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (member_id) DO UPDATE SET
			id = excluded.id, secret_hash = excluded.secret_hash, nfc_uid_hash = excluded.nfc_uid_hash,
			pin_hash = excluded.pin_hash, failed_attempts = excluded.failed_attempts,
			locked_until = excluded.locked_until, revoked_at = excluded.revoked_at,
			created_at = excluded.created_at`,
		string(badge.ID), string(badge.MemberID), badge.SecretHash, nullable(badge.NFCUIDHash),
		badge.PINHash, badge.FailedAttempts, nullableTime(badge.LockedUntil),
		nullableTime(badge.RevokedAt), formatTime(badge.CreatedAt))
	if err != nil {
		return fmt.Errorf("save badge %s: %w", badge.ID, err)
	}
	return nil
}

// RecordFailure counts one wrong PIN in a single statement, so parallel wrong
// PINs cannot lose increments. It leaves a badge already locked at now untouched;
// the CASE arms reset the counter and set locked_until on the maxFailures-th hit.
func (s *SQLiteBadgeStore) RecordFailure(ctx context.Context, org domain.OrgID, id domain.BadgeID, maxFailures int, now time.Time, lockFor time.Duration) (domain.BadgeFailure, error) {
	var (
		attempts    int
		lockedUntil sql.NullString
	)
	err := db.Q(ctx, s.db).QueryRowContext(ctx, `
		UPDATE oam_badges SET
			failed_attempts = CASE WHEN failed_attempts + 1 >= ? THEN 0 ELSE failed_attempts + 1 END,
			locked_until = CASE WHEN failed_attempts + 1 >= ? THEN ? ELSE NULL END
		WHERE id = ? AND member_id IN (SELECT id FROM members WHERE org_id = ?)
			AND (locked_until IS NULL OR locked_until <= ?)
		RETURNING failed_attempts, locked_until`,
		maxFailures, maxFailures, formatTime(now.Add(lockFor)), string(id), string(org), formatTime(now),
	).Scan(&attempts, &lockedUntil)
	if errors.Is(err, sql.ErrNoRows) {
		// No update applied: either the badge is already locked or it does not exist.
		return s.failureState(ctx, org, id)
	}
	if err != nil {
		return domain.BadgeFailure{}, fmt.Errorf("record badge %s failure: %w", id, err)
	}
	locked, err := optionalTime(lockedUntil)
	if err != nil {
		return domain.BadgeFailure{}, fmt.Errorf("badge %s locked_until: %w", id, err)
	}
	return domain.BadgeFailure{
		FailedAttempts: attempts, LockedUntil: locked,
		LockedNow: !locked.IsZero() && locked.After(now),
	}, nil
}

// ResetFailures clears the counter and any lock after a good PIN.
func (s *SQLiteBadgeStore) ResetFailures(ctx context.Context, org domain.OrgID, id domain.BadgeID) error {
	res, err := db.Q(ctx, s.db).ExecContext(ctx, `
		UPDATE oam_badges SET failed_attempts = 0, locked_until = NULL
		WHERE id = ? AND member_id IN (SELECT id FROM members WHERE org_id = ?)`,
		string(id), string(org))
	if err != nil {
		return fmt.Errorf("reset badge %s failures: %w", id, err)
	}
	if n, err := res.RowsAffected(); err != nil {
		return fmt.Errorf("reset badge %s failures: %w", id, err)
	} else if n == 0 {
		return domain.ErrNotFound
	}
	return nil
}

// failureState reads the current counter and lock without changing them.
func (s *SQLiteBadgeStore) failureState(ctx context.Context, org domain.OrgID, id domain.BadgeID) (domain.BadgeFailure, error) {
	var (
		attempts    int
		lockedUntil sql.NullString
	)
	err := db.Q(ctx, s.db).QueryRowContext(ctx, `
		SELECT b.failed_attempts, b.locked_until FROM oam_badges b
		JOIN members m ON m.id = b.member_id
		WHERE m.org_id = ? AND b.id = ?`, string(org), string(id)).Scan(&attempts, &lockedUntil)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.BadgeFailure{}, domain.ErrNotFound
	}
	if err != nil {
		return domain.BadgeFailure{}, fmt.Errorf("badge %s failure state: %w", id, err)
	}
	locked, err := optionalTime(lockedUntil)
	if err != nil {
		return domain.BadgeFailure{}, fmt.Errorf("badge %s locked_until: %w", id, err)
	}
	return domain.BadgeFailure{FailedAttempts: attempts, LockedUntil: locked}, nil
}

func oneBadge(row *sql.Row) (domain.Badge, error) {
	var (
		badge          domain.Badge
		id, memberID   string
		secretHash     string
		nfcHash        sql.NullString
		pinHash        string
		failedAttempts int
		lockedUntil    sql.NullString
		revokedAt      sql.NullString
		createdAt      string
	)
	err := row.Scan(&id, &memberID, &secretHash, &nfcHash, &pinHash, &failedAttempts,
		&lockedUntil, &revokedAt, &createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Badge{}, domain.ErrNotFound
	}
	if err != nil {
		return domain.Badge{}, err
	}
	created, err := time.Parse(time.RFC3339, createdAt)
	if err != nil {
		return domain.Badge{}, fmt.Errorf("badge %s created_at: %w", id, err)
	}
	badge = domain.Badge{
		ID: domain.BadgeID(id), MemberID: domain.MemberID(memberID), SecretHash: secretHash,
		NFCUIDHash: nfcHash.String, PINHash: pinHash, FailedAttempts: failedAttempts, CreatedAt: created,
	}
	if badge.LockedUntil, err = optionalTime(lockedUntil); err != nil {
		return domain.Badge{}, fmt.Errorf("badge %s locked_until: %w", id, err)
	}
	if badge.RevokedAt, err = optionalTime(revokedAt); err != nil {
		return domain.Badge{}, fmt.Errorf("badge %s revoked_at: %w", id, err)
	}
	return badge, nil
}

// SQLiteKioskDeviceStore stores registered tablets in oam_kiosk_devices.
type SQLiteKioskDeviceStore struct{ db *sql.DB }

var _ domain.KioskDeviceStore = (*SQLiteKioskDeviceStore)(nil)

// NewSQLiteKioskDeviceStore returns a device store over conn.
func NewSQLiteKioskDeviceStore(conn *sql.DB) *SQLiteKioskDeviceStore {
	return &SQLiteKioskDeviceStore{db: conn}
}

const deviceColumns = `id, org_id, name, token_hash, created_at, revoked_at`

// Save inserts or updates the device by ID.
func (s *SQLiteKioskDeviceStore) Save(ctx context.Context, device domain.KioskDevice) error {
	_, err := db.Q(ctx, s.db).ExecContext(ctx, `
		INSERT INTO oam_kiosk_devices (`+deviceColumns+`) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET
			name = excluded.name, token_hash = excluded.token_hash, revoked_at = excluded.revoked_at`,
		string(device.ID), string(device.OrgID), device.Name, device.TokenHash,
		formatTime(device.CreatedAt), nullableTime(device.RevokedAt))
	if err != nil {
		return fmt.Errorf("save kiosk device %s: %w", device.ID, err)
	}
	return nil
}

// ListByOrg returns the active devices, oldest first.
func (s *SQLiteKioskDeviceStore) ListByOrg(ctx context.Context, org domain.OrgID) ([]domain.KioskDevice, error) {
	rows, err := db.Q(ctx, s.db).QueryContext(ctx, `
		SELECT `+deviceColumns+` FROM oam_kiosk_devices
		WHERE org_id = ? AND revoked_at IS NULL ORDER BY created_at, name`, string(org))
	if err != nil {
		return nil, fmt.Errorf("list kiosk devices: %w", err)
	}
	defer rows.Close()
	var out []domain.KioskDevice
	for rows.Next() {
		device, err := scanDevice(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, device)
	}
	return out, rows.Err()
}

// GetByID returns domain.ErrNotFound if the device isn't in org.
func (s *SQLiteKioskDeviceStore) GetByID(ctx context.Context, org domain.OrgID, id domain.KioskDeviceID) (domain.KioskDevice, error) {
	row := db.Q(ctx, s.db).QueryRowContext(ctx, `
		SELECT `+deviceColumns+` FROM oam_kiosk_devices WHERE org_id = ? AND id = ?`, string(org), string(id))
	device, err := scanDevice(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.KioskDevice{}, domain.ErrNotFound
	}
	return device, err
}

// GetByTokenHash returns domain.ErrNotFound if no device has that token hash.
func (s *SQLiteKioskDeviceStore) GetByTokenHash(ctx context.Context, org domain.OrgID, hash string) (domain.KioskDevice, error) {
	row := db.Q(ctx, s.db).QueryRowContext(ctx, `
		SELECT `+deviceColumns+` FROM oam_kiosk_devices WHERE org_id = ? AND token_hash = ?`, string(org), hash)
	device, err := scanDevice(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.KioskDevice{}, domain.ErrNotFound
	}
	return device, err
}

func scanDevice(s scanner) (domain.KioskDevice, error) {
	var (
		device        domain.KioskDevice
		id, org, name string
		tokenHash     string
		createdAt     string
		revokedAt     sql.NullString
	)
	err := s.Scan(&id, &org, &name, &tokenHash, &createdAt, &revokedAt)
	if err != nil {
		return domain.KioskDevice{}, err
	}
	created, err := time.Parse(time.RFC3339, createdAt)
	if err != nil {
		return domain.KioskDevice{}, fmt.Errorf("kiosk device %s created_at: %w", id, err)
	}
	device = domain.KioskDevice{
		ID: domain.KioskDeviceID(id), OrgID: domain.OrgID(org), Name: name,
		TokenHash: tokenHash, CreatedAt: created,
	}
	if device.RevokedAt, err = optionalTime(revokedAt); err != nil {
		return domain.KioskDevice{}, fmt.Errorf("kiosk device %s revoked_at: %w", id, err)
	}
	return device, nil
}

func optionalTime(s sql.NullString) (time.Time, error) {
	if !s.Valid {
		return time.Time{}, nil
	}
	return time.Parse(time.RFC3339, s.String)
}
