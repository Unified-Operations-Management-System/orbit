-- A team is led by one supervisor; the member is optional while a line is
-- unassigned. Referencing members also keeps the demo teams tied to their lead.

ALTER TABLE teams ADD COLUMN supervisor_id TEXT REFERENCES members (id);
CREATE INDEX teams_by_org ON teams (org_id);
