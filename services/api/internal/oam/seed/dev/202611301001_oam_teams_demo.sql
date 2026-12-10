-- Demo production lines: Jordan Lee leads line 1; line 2 has no supervisor yet.
-- The rows (and their names) come from 202611111201_oam_demo.sql; this only adds the lead.

UPDATE teams SET supervisor_id = 'm-2' WHERE id = 'team-line-1';
