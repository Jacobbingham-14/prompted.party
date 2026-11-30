// supabase/functions/redeem-code-signup/index.ts
//
// Creates a host account from a free-access code, for people who don't buy
// the game. Called from the "No account for that email" screen with
// { email, code }.
//
// Returns one of:
//   { status: 'created', email, tokenHash }
//                                    account made and code redeemed; the client
//                                    exchanges tokenHash (verifyOtp) to sign in
//                                    immediately, with no email round trip
//   { status: 'created' }            same, but no token could be minted; the
//                                    client falls back to the sign-in email
//   { status: 'existing_account' }   email already has an account; they should
//                                    sign in and enter the code on the host screen
//   { error } (400)                  bad input, or the code is invalid / used up
//
// Security: a session is only handed out for an account this call just
// created from a valid, unused-up code (like claim-checkout for new buyers).
// Existing accounts never get one. Someone with a code could create an
// account under an email that isn't theirs; it holds only what the code
// grants. Codes are checked before any account is created, and the account
// is deleted again if redemption fails.
//
// Deployed with verify_jwt = false: the caller has no account yet.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3'

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status })

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const body = await req.json().catch(() => ({}))
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    const code = typeof body.code === 'string' ? body.code.trim() : ''
    if (!EMAIL_RE.test(email) || email.length > 254) {
      return json({ error: 'Please enter a valid email address.' }, 400)
    }
    if (!code || code.length > 64) {
      return json({ error: 'Please enter your code.' }, 400)
    }

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    )

    const { data: redeemable, error: checkError } = await supabaseAdmin.rpc('promo_code_is_redeemable', { p_code: code })
    if (checkError) throw checkError
    if (!redeemable) {
      return json({ error: "That code isn't valid or has been used up." }, 400)
    }

    const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
      email,
      email_confirm: true,
    })
    if (createError) {
      const msg = createError.message.toLowerCase()
      if ((createError as { status?: number }).status === 422 || msg.includes('already') || msg.includes('exists')) {
        return json({ status: 'existing_account' })
      }
      throw createError
    }

    const userId = created.user.id
    const { error: redeemError } = await supabaseAdmin.rpc('redeem_promo_code_service', {
      p_host_id: userId,
      p_code: code,
    })
    if (redeemError) {
      // Don't leave behind an account with nothing unlocked.
      await supabaseAdmin.auth.admin.deleteUser(userId)
      return json({ error: redeemError.message }, 400)
    }

    // Sign the new account in right away (no email round trip): mint a
    // one-time token the browser exchanges for a session, the same way
    // claim-checkout does for brand-new buyers. Only ever for an account
    // this call just created, never for an existing one.
    const { data: link, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
      type: 'magiclink',
      email,
    })
    if (linkError) {
      console.error('redeem-code-signup generateLink error:', linkError)
      return json({ status: 'created' })
    }

    return json({ status: 'created', email, tokenHash: link.properties.hashed_token })
  } catch (err) {
    console.error('redeem-code-signup error:', err)
    return json({ error: 'Something went wrong. Please try again.' }, 500)
  }
})
