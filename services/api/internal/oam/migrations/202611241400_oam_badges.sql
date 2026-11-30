-- Badges and kiosk tablets (flexible sign-in). A member has at most one badge;
-- the QR secret and NFC UID are stored only as SHA-256 hashes, the PIN as bcrypt.
-- A kiosk device's token is likewise stored only as a SHA-256 hash.

CREATE TABLE oam_badges (
    id              TEXT PRIMARY KEY,
    member_id       TEXT NOT NULL UNIQUE REFERENCES members (id) ON DELETE CASCADE,
    secret_hash     TEXT NOT NULL UNIQUE,
    nfc_uid_hash    TEXT UNIQUE,
    pin_hash        TEXT NOT NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
    locked_until    TEXT,
    revoked_at      TEXT,
    created_at      TEXT NOT NULL
);
CREATE INDEX oam_badges_by_member ON oam_badges (member_id);

CREATE TABLE oam_kiosk_devices (
    id         TEXT PRIMARY KEY,
    org_id     TEXT NOT NULL REFERENCES organizations (id),
    name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    revoked_at TEXT
);
CREATE INDEX oam_kiosk_devices_by_org ON oam_kiosk_devices (org_id, created_at);
