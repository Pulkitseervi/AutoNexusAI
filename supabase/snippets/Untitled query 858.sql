UPDATE auth.users
SET
  encrypted_password = crypt('AutoNexusAdmin@2026', gen_salt('bf')),
  updated_at = NOW()
WHERE email = 'admin@autonexus.test';

UPDATE auth.users
SET
  encrypted_password = crypt('AutoNexusEmployee@2026', gen_salt('bf')),
  updated_at = NOW()
WHERE email = 'employee@autonexus.test';
