import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationsDir = join(process.cwd(), 'supabase', 'migrations');
const migrations = readdirSync(migrationsDir)
  .filter(name => name.endsWith('.sql'))
  .map(name => readFileSync(join(migrationsDir, name), 'utf8'));

describe('administrator provisioning', () => {
  it('never creates authentication users or identities in migrations', () => {
    const writes = migrations.filter(sql =>
      /\b(?:insert\s+into|update)\s+auth\.(?:users|identities)\b/i.test(sql),
    );
    // Report only the count, never migration text containing a credential.
    expect(writes.length).toBe(0);
  });

  it('never generates or embeds passwords in migrations', () => {
    const credentials = migrations.filter(sql =>
      /\b(?:crypt\s*\(|encrypted_password\b)|\bpassword\s*[:=]\s*['"]/i.test(sql),
    );
    expect(credentials.length).toBe(0);
  });

  it('assigns the administrator role only by selecting an existing account', () => {
    const sql = readFileSync(join(migrationsDir, '20260323180000_seed_admin_and_fix_rls.sql'), 'utf8');
    expect(sql).toMatch(/INSERT INTO public\.user_roles \(user_id, role\)\s+SELECT id, 'admin'::public\.app_role\s+FROM auth\.users\s+WHERE lower\(email\) = lower\('[^']+'\)\s+ON CONFLICT \(user_id, role\) DO NOTHING;/);
  });
});