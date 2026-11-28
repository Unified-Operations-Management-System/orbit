-- Time-off requests and approvals (SCRUM-16): employees request leave, their supervisor
-- approves or rejects it, and a pending request can be withdrawn. Adds the Withdrawn status,
-- who reviewed it and when, and when it was asked for.
-- SQLite can't change a CHECK constraint in place, so the table is rebuilt; existing rows
-- keep their data, with submitted_at taken from starts_at.

CREATE TABLE hr_time_off_new (
    id           TEXT PRIMARY KEY,
    org_id       TEXT NOT NULL REFERENCES organizations (id),
    member_id    TEXT NOT NULL REFERENCES members (id),
    starts_at    TEXT NOT NULL,
    ends_at      TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('Vacation', 'Sick', 'Personal')),
    status       TEXT NOT NULL CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Withdrawn')),
    note         TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 500),
    submitted_at TEXT NOT NULL,
    reviewer_id  TEXT REFERENCES members (id),
    reviewed_at  TEXT,
    CHECK (ends_at > starts_at),
    CHECK (reviewer_id IS NULL OR reviewer_id <> member_id)
);

INSERT INTO hr_time_off_new (id, org_id, member_id, starts_at, ends_at, kind, status, note, submitted_at)
SELECT id, org_id, member_id, starts_at, ends_at, kind, status, note, starts_at FROM hr_time_off;

DROP TABLE hr_time_off;
ALTER TABLE hr_time_off_new RENAME TO hr_time_off;
CREATE INDEX hr_time_off_by_member ON hr_time_off (org_id, member_id, starts_at);
