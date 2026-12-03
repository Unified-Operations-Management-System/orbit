-- Leave balance (SCRUM-20): how many days of each kind of time off an employee gets per
-- calendar year. The balance is worked out from approved and pending requests, so it is
-- never stored and can't drift.

ALTER TABLE hr_settings ADD COLUMN vacation_days_per_year INTEGER NOT NULL DEFAULT 10 CHECK (vacation_days_per_year BETWEEN 0 AND 365);
ALTER TABLE hr_settings ADD COLUMN sick_days_per_year     INTEGER NOT NULL DEFAULT 5  CHECK (sick_days_per_year BETWEEN 0 AND 365);
ALTER TABLE hr_settings ADD COLUMN personal_days_per_year INTEGER NOT NULL DEFAULT 3  CHECK (personal_days_per_year BETWEEN 0 AND 365);
