-- Demo sign-in credentials: every seeded member gets the password
-- "orbit-dev-123" (bcrypt, cost 12) so the demo works out of the box.

INSERT INTO oam_credentials (member_id, password_hash) VALUES
    ('m-1', '$2a$12$tBEXbAgijlPTUKaHISLxIeY5frgu151L8Msivl65JHLYgNp7udSjS'),
    ('m-2', '$2a$12$tBEXbAgijlPTUKaHISLxIeY5frgu151L8Msivl65JHLYgNp7udSjS'),
    ('m-3', '$2a$12$tBEXbAgijlPTUKaHISLxIeY5frgu151L8Msivl65JHLYgNp7udSjS'),
    ('m-4', '$2a$12$tBEXbAgijlPTUKaHISLxIeY5frgu151L8Msivl65JHLYgNp7udSjS'),
    ('m-5', '$2a$12$tBEXbAgijlPTUKaHISLxIeY5frgu151L8Msivl65JHLYgNp7udSjS'),
    ('m-6', '$2a$12$tBEXbAgijlPTUKaHISLxIeY5frgu151L8Msivl65JHLYgNp7udSjS');
