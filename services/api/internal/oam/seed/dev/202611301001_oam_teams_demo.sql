-- Demo production lines: Jordan Lee leads line 1; line 2 has no supervisor yet.
-- The rows are inserted by 202611111201_oam_demo.sql; this adds the lead and the
-- display names the organization screens use.

UPDATE teams SET name = 'Line 1', supervisor_id = 'm-2' WHERE id = 'team-line-1';
UPDATE teams SET name = 'Line 2' WHERE id = 'team-line-2';
