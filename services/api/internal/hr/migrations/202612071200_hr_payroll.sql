-- Simulated payroll (SCRUM-21), pay statements (SCRUM-18) and the yearly tax summary (SCRUM-19).
-- Money is stored in whole cents. A pay period is paid at most once; its statements are fixed
-- once the run is saved, so changing a pay rate later never changes a past pay stub.

CREATE TABLE hr_pay_rates (
    org_id       TEXT    NOT NULL REFERENCES organizations (id),
    member_id    TEXT    PRIMARY KEY REFERENCES members (id),
    hourly_cents INTEGER NOT NULL CHECK (hourly_cents > 0 AND hourly_cents <= 50000),
    updated_at   TEXT    NOT NULL
);

CREATE TABLE hr_payroll_runs (
    id        TEXT PRIMARY KEY,
    org_id    TEXT NOT NULL REFERENCES organizations (id),
    period_id TEXT NOT NULL UNIQUE REFERENCES hr_pay_periods (id),  -- one run per pay period
    run_by_id TEXT NOT NULL REFERENCES members (id),
    run_at    TEXT NOT NULL
);

CREATE TABLE hr_pay_statements (
    id             TEXT    PRIMARY KEY,
    org_id         TEXT    NOT NULL REFERENCES organizations (id),
    run_id         TEXT    NOT NULL REFERENCES hr_payroll_runs (id),
    member_id      TEXT    NOT NULL REFERENCES members (id),
    regular_hours  REAL    NOT NULL CHECK (regular_hours >= 0),
    overtime_hours REAL    NOT NULL CHECK (overtime_hours >= 0),
    hourly_cents   INTEGER NOT NULL CHECK (hourly_cents > 0),
    gross_cents    INTEGER NOT NULL CHECK (gross_cents >= 0),
    cpp_cents      INTEGER NOT NULL CHECK (cpp_cents >= 0),
    ei_cents       INTEGER NOT NULL CHECK (ei_cents >= 0),
    tax_cents      INTEGER NOT NULL CHECK (tax_cents >= 0),
    net_cents      INTEGER NOT NULL,
    UNIQUE (run_id, member_id),
    CHECK (net_cents = gross_cents - cpp_cents - ei_cents - tax_cents)
);
CREATE INDEX hr_pay_statements_by_member ON hr_pay_statements (org_id, member_id);
