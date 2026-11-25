-- One-time invite tokens (UC-OAM-01, UC-OAM-10, UC-OAM-11) and the Revoked
-- membership status: a withdrawn invitation stays listed for the audit history.
-- Times are UTC RFC 3339 text, e.g. 2026-11-24T17:00:00Z.

-- SQLite can't change a CHECK constraint, so `members` is rebuilt with 'Revoked'
-- among the allowed statuses. Foreign keys are on, so oam_audit_entries — the one
-- table referencing members — is moved aside first and rebuilt afterwards.
CREATE TABLE members_rebuilt (
    id         TEXT PRIMARY KEY,
    org_id     TEXT NOT NULL REFERENCES organizations (id),
    name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
    email      TEXT NOT NULL,
    role       TEXT NOT NULL CHECK (role IN ('Owner', 'Supervisor', 'Employee', 'HR Admin')),
    status     TEXT NOT NULL CHECK (status IN ('Pending', 'Active', 'Deactivated', 'Revoked')),
    team_id    TEXT REFERENCES teams (id),
    invited_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    UNIQUE (org_id, email)                           -- BR-OAM-R05: one membership per email
);
INSERT INTO members_rebuilt (id, org_id, name, email, role, status, team_id, invited_at, expires_at)
    SELECT id, org_id, name, email, role, status, team_id, invited_at, expires_at FROM members;

CREATE TABLE oam_audit_entries_moved (
    id       TEXT PRIMARY KEY,
    org_id   TEXT NOT NULL REFERENCES organizations (id),
    at       TEXT NOT NULL,
    actor_id TEXT,
    action   TEXT NOT NULL,
    summary  TEXT NOT NULL
);
INSERT INTO oam_audit_entries_moved (id, org_id, at, actor_id, action, summary)
    SELECT id, org_id, at, actor_id, action, summary FROM oam_audit_entries;
DROP TABLE oam_audit_entries;
DROP TABLE members;
ALTER TABLE members_rebuilt RENAME TO members;

-- BR-OAM-R10: every change to membership, roles, settings or devices.
CREATE TABLE oam_audit_entries (
    id       TEXT PRIMARY KEY,
    org_id   TEXT NOT NULL REFERENCES organizations (id),
    at       TEXT NOT NULL,
    actor_id TEXT REFERENCES members (id),
    action   TEXT NOT NULL,
    summary  TEXT NOT NULL
);
INSERT INTO oam_audit_entries (id, org_id, at, actor_id, action, summary)
    SELECT id, org_id, at, actor_id, action, summary FROM oam_audit_entries_moved;
DROP TABLE oam_audit_entries_moved;
CREATE INDEX oam_audit_by_org ON oam_audit_entries (org_id, at);

CREATE UNIQUE INDEX members_one_owner ON members (org_id) WHERE role = 'Owner';  -- BR-OAM-R01
CREATE INDEX members_by_org ON members (org_id, invited_at);

-- The invitation email carries the plain token; only its SHA-256 hash is stored,
-- so a leaked database leaks no usable links. A token stops working when it is
-- used, revoked or expired (UC-OAM-11: a resend issues a fresh token).
CREATE TABLE oam_invites (
    id         TEXT PRIMARY KEY,
    org_id     TEXT NOT NULL REFERENCES organizations (id),
    member_id  TEXT NOT NULL REFERENCES members (id),
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at    TEXT,
    revoked_at TEXT
);
CREATE INDEX oam_invites_by_member ON oam_invites (org_id, member_id);
