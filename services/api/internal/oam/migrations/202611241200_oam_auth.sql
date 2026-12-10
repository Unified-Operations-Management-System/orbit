-- Flexible sign-in: password hashes, opaque sessions and the per-company
-- sign-in policy. Tokens are stored only as their SHA-256 hash.

CREATE TABLE oam_credentials (
    member_id     TEXT PRIMARY KEY REFERENCES members (id) ON DELETE CASCADE,
    password_hash TEXT NOT NULL
);

CREATE TABLE oam_sessions (
    id         TEXT PRIMARY KEY,
    token_hash BLOB NOT NULL UNIQUE,
    member_id  TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
    method     TEXT NOT NULL CHECK (method IN ('password', 'badge_qr', 'badge_nfc')),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT
);
CREATE INDEX oam_sessions_by_member ON oam_sessions (member_id, created_at);

CREATE TABLE oam_auth_policy (
    org_id      TEXT PRIMARY KEY REFERENCES organizations (id),
    policy_json TEXT NOT NULL
);
