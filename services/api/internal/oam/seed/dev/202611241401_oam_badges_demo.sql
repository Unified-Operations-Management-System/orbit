-- Demo badge reader (sign-in on the line tablet). PIN is 1234. The kiosk token
-- is "dev-kiosk-line-1". Jordan is seeded as a Supervisor, so the dev policy
-- below also enables badges for Supervisors; DefaultAuthPolicy itself only adds
-- them for Employees.

INSERT INTO oam_badges (id, member_id, secret_hash, nfc_uid_hash, pin_hash, failed_attempts, locked_until, revoked_at, created_at)
VALUES
    ('b-dev-jordan', 'm-2',
     '14705ef89476f0c1a62deb4996ebd844e7267139753548bd6f3d355b4007dc08',
     'c379b704dde76c7d7743f9be13e9d2fd212988992abe0c7b4ffabb954c52f256',
     '$2a$12$PUoFwz5/4wPi1tszXapct.9XsYaSq8gLc9sv6n.bSIyM.AGMeNDnW', 0, NULL, NULL,
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day'));

INSERT INTO oam_auth_policy (org_id, policy_json)
VALUES ('org-invex', '{"methods":{"Owner":["password"],"Supervisor":["password","badge_qr","badge_nfc"],"Employee":["password","badge_qr","badge_nfc"],"HR Admin":["password"]},"siteChecks":{"Owner":[],"Supervisor":[],"Employee":[],"HR Admin":[]}}');

INSERT INTO oam_kiosk_devices (id, org_id, name, token_hash, created_at, revoked_at)
VALUES ('k-dev-line-1', 'org-invex', 'Line 1 tablet',
        '46810be99b51267b96b9bd363c7f8d120d0ebd52275c41f966a74b5e443c7269',
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 days'), NULL);
