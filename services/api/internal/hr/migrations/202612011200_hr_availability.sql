-- Weekly availability (SCRUM-12): each employee says which days they can work and between
-- which hours. A day with no row means available all day. Times are minutes after local
-- midnight in the company's time zone; 1440 is the end of the day.

CREATE TABLE hr_availability (
    org_id     TEXT    NOT NULL REFERENCES organizations (id),
    member_id  TEXT    NOT NULL REFERENCES members (id),
    weekday    INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),  -- 1 = Monday ... 7 = Sunday
    available  INTEGER NOT NULL CHECK (available IN (0, 1)),
    from_min   INTEGER NOT NULL DEFAULT 0    CHECK (from_min BETWEEN 0 AND 1440),
    to_min     INTEGER NOT NULL DEFAULT 1440 CHECK (to_min BETWEEN 0 AND 1440),
    updated_at TEXT    NOT NULL,
    PRIMARY KEY (member_id, weekday),
    CHECK (to_min > from_min)
);
