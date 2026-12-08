-- Shift swaps (SCRUM-15): an employee asks to hand a published shift to a teammate, and
-- the supervisor approves or rejects it. Approving moves the shift to the teammate.

CREATE TABLE hr_shift_swaps (
    id             TEXT PRIMARY KEY,
    org_id         TEXT NOT NULL REFERENCES organizations (id),
    shift_id       TEXT NOT NULL REFERENCES hr_shifts (id) ON DELETE CASCADE,
    from_member_id TEXT NOT NULL REFERENCES members (id),
    to_member_id   TEXT NOT NULL REFERENCES members (id),
    status         TEXT NOT NULL CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Withdrawn')),
    note           TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 500),
    submitted_at   TEXT NOT NULL,
    reviewer_id    TEXT REFERENCES members (id),
    reviewed_at    TEXT,
    CHECK (to_member_id <> from_member_id),
    CHECK (reviewer_id IS NULL OR (reviewer_id <> from_member_id AND reviewer_id <> to_member_id))
);

-- At most one pending swap per shift.
CREATE UNIQUE INDEX hr_shift_swaps_one_pending ON hr_shift_swaps (shift_id) WHERE status = 'Pending';
CREATE INDEX hr_shift_swaps_by_member ON hr_shift_swaps (org_id, from_member_id);
