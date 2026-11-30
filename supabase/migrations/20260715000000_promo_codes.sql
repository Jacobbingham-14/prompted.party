-- Free-access promo codes: shared, multi-use codes that grant a fixed credit
-- top-up plus all game modes, redeemed once per user via redeem_promo_code().
-- Codes are minted directly with SQL inserts (no admin UI yet).

CREATE TABLE IF NOT EXISTS promo_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  credits integer NOT NULL DEFAULT 0,
  game_modes text[] NOT NULL DEFAULT ARRAY['judge', 'voting', 'forgery', 'duel'],
  max_uses integer, -- null = unlimited
  uses_count integer NOT NULL DEFAULT 0,
  expires_at timestamptz,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE promo_codes ENABLE ROW LEVEL SECURITY;
-- No client-side SELECT/INSERT/UPDATE policy: codes are only ever read/written
-- via the SECURITY DEFINER redeem_promo_code() RPC below.

-- One row per (code, user) redemption, so a shared code can't be redeemed
-- twice by the same host.
CREATE TABLE IF NOT EXISTS promo_code_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  promo_code_id uuid NOT NULL REFERENCES promo_codes(id) ON DELETE CASCADE,
  host_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (promo_code_id, host_id)
);

ALTER TABLE promo_code_redemptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Hosts can view their own redemptions"
  ON promo_code_redemptions FOR SELECT
  USING (auth.uid() = host_id);

CREATE OR REPLACE FUNCTION redeem_promo_code(p_host_id uuid, p_code text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code_id uuid;
  v_credits integer;
  v_modes text[];
BEGIN
  -- Only the signed-in user can redeem, and only for their own account.
  IF auth.uid() IS NULL OR p_host_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'You must be signed in to redeem a code';
  END IF;

  SELECT id, credits, game_modes
  INTO v_code_id, v_credits, v_modes
  FROM promo_codes
  WHERE code = upper(trim(p_code))
    AND active
    AND (expires_at IS NULL OR expires_at > now());

  IF v_code_id IS NULL THEN
    RAISE EXCEPTION 'Invalid or expired code';
  END IF;

  -- Fails with a unique_violation (and rolls back the whole call) if this
  -- host already redeemed this code.
  INSERT INTO promo_code_redemptions (promo_code_id, host_id)
  VALUES (v_code_id, p_host_id);

  -- Atomically claim a use slot; NOT FOUND means the code is fully redeemed,
  -- which rolls back the redemption insert above too.
  UPDATE promo_codes
  SET uses_count = uses_count + 1
  WHERE id = v_code_id
    AND (max_uses IS NULL OR uses_count < max_uses);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This code has already been fully redeemed';
  END IF;

  PERFORM grant_generation_credits(p_host_id, v_credits);
  PERFORM grant_game_modes(p_host_id, v_modes, NULL);
END;
$$;

REVOKE EXECUTE ON FUNCTION redeem_promo_code(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION redeem_promo_code(uuid, text) TO authenticated;

-- The grant helpers are SECURITY DEFINER and were executable by anyone through
-- the API, letting any visitor unlock modes or add credits for free. Only the
-- stripe-webhook (service role) and the SECURITY DEFINER functions above may call them.
REVOKE EXECUTE ON FUNCTION grant_generation_credits(uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION grant_game_modes(uuid, text[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION grant_generation_credits(uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION grant_game_modes(uuid, text[], text) TO service_role;
