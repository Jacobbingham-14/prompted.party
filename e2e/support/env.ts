import { loadEnv } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Same files `vite --mode test` reads, so the tests and the app always point
// at the same Supabase project.
const env = loadEnv('test', root, '');

function required(name: string): string {
  const value = env[name];
  if (!value) {
    throw new Error(
      `${name} is missing. Create .env.test.local (see docs/testing/README.md) pointing at the test Supabase project.`,
    );
  }
  return value;
}

export const SUPABASE_URL = required('VITE_SUPABASE_URL');
export const SUPABASE_ANON_KEY = required('VITE_SUPABASE_PUBLISHABLE_KEY');
export const SUPABASE_SERVICE_ROLE_KEY = required('SUPABASE_SERVICE_ROLE_KEY');
export const PROJECT_REF = new URL(SUPABASE_URL).hostname.split('.')[0];

// Hard stop: these tests create and delete rooms, players and users.
const PRODUCTION_REF = 'qeswdvkflledzwkvipht';
if (PROJECT_REF === PRODUCTION_REF) {
  throw new Error('Refusing to run e2e tests against the production Supabase project.');
}
