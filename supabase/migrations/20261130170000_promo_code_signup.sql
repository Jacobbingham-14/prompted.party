-- Let a free-access code create an account (via the redeem-code-signup edge
-- function), not just unlock modes for someone who is already signed in.
--
-- redeem_promo_code_service holds the redemption logic and is callable only by
-- the service role. redeem_promo_code (signed-in hosts) checks the caller and
-- delegates to it.

CREATE OR REPLACE FUNCTION redeem_promo_code_service(p_host_id uuid, p_code text)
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
  SELECT id, credits, game_modes
  INTO v_code_id, v_credits, v_modes
  FROM promo_codes
  WHERE code = upper(trim(p_code))
    AND active
    AND (expires_at IS NULL OR expires_at > now());

  IF v_code_id IS NULL THEN
    RAISE EXCEPTION 'Invalid or expired code';
  END IF;

  -- Fails with a unique_violation (rolling back the whole call) if this host
  -- already redeemed this code.
  INSERT INTO promo_code_redemptions (promo_code_id, host_id)
  VALUES (v_code_id, p_host_id);

  -- Atomically claim a use slot; NOT FOUND means the code is used up.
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

-- Used by the edge function to reject bad codes before creating an account.
CREATE OR REPLACE FUNCTION promo_code_is_redeemable(p_code text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM promo_codes
    WHERE code = upper(trim(p_code))
      AND active
      AND (expires_at IS NULL OR expires_at > now())
      AND (max_uses IS NULL OR uses_count < max_uses)
  );
$$;

CREATE OR REPLACE FUNCTION redeem_promo_code(p_host_id uuid, p_code text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR p_host_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'You must be signed in to redeem a code';
  END IF;
  PERFORM redeem_promo_code_service(p_host_id, p_code);
END;
$$;

REVOKE EXECUTE ON FUNCTION redeem_promo_code_service(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION promo_code_is_redeemable(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION redeem_promo_code_service(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION promo_code_is_redeemable(text) TO service_role;
REVOKE EXECUTE ON FUNCTION redeem_promo_code(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION redeem_promo_code(uuid, text) TO authenticated;
