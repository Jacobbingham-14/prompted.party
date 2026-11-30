import { createClient, type Session } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY } from './env';

// Service-role client for test setup and for reading game state as an
// "oracle" (e.g. which player is the judge). Never used inside the browser.
export const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

export const PLACEHOLDER_IMAGE_PATHS = [0, 1, 2, 3, 4, 5].map((i) => `generated/e2e/placeholder-${i}.png`);
export const placeholderImageUrl = (i: number) =>
  admin.storage.from('game-images').getPublicUrl(PLACEHOLDER_IMAGE_PATHS[i % PLACEHOLDER_IMAGE_PATHS.length]).data
    .publicUrl;

export type GameMode = 'judge' | 'voting' | 'forgery' | 'duel';

export interface TestHost {
  id: string;
  email: string;
  session: Session;
}

/**
 * Creates a fresh host account with the given modes unlocked and returns a
 * signed-in session for it (no email involved: a magic-link token is minted
 * with the service role and exchanged directly).
 */
export async function createHost(modes: GameMode[] = ['judge', 'voting']): Promise<TestHost> {
  const email = `e2e-host-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const { data: created, error: createError } = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (createError) throw createError;
  const id = created.user.id;

  if (modes.length) {
    const { error } = await admin.rpc('grant_game_modes', { p_host_id: id, p_modes: modes, p_payment_intent_id: null });
    if (error) throw error;
  }

  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: 'magiclink', email });
  if (linkError) throw linkError;
  const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { data: verified, error: verifyError } = await anon.auth.verifyOtp({
    token_hash: link.properties.hashed_token,
    type: 'magiclink',
  });
  if (verifyError || !verified.session) throw verifyError ?? new Error('No session for test host');

  return { id, email, session: verified.session };
}

/** Deletes a test host and everything their rooms cascade to. */
export async function deleteHost(host: TestHost) {
  await admin.from('rooms').delete().eq('host_id', host.id);
  await admin.auth.admin.deleteUser(host.id);
}

export async function getRoomByCode(code: string) {
  const { data, error } = await admin.from('rooms').select('*').eq('code', code).single();
  if (error) throw error;
  return data;
}

export async function getPlayers(roomId: string) {
  const { data, error } = await admin.from('players').select('*').eq('room_id', roomId);
  if (error) throw error;
  return data;
}

export async function getLatestRound(roomId: string) {
  const { data, error } = await admin
    .from('rounds')
    .select('*')
    .eq('room_id', roomId)
    .order('round_number', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}
