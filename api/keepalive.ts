// Daily keep-alive ping so the Supabase free-tier project is not paused for inactivity.
// Triggered by the Vercel cron in vercel.json. Any PostgREST query counts as database activity.

export async function GET(request: Request): Promise<Response> {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  const url = process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_ANON_KEY;
  if (!url || !key) {
    return Response.json({ ok: false, error: "Supabase env vars missing" }, { status: 500 });
  }

  let res: Response;
  try {
    res = await fetch(`${url}/rest/v1/judge_prompts?select=id&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
  } catch (err) {
    // A paused project has no DNS record, so fetch throws instead of returning a status.
    return Response.json({ ok: false, error: String(err) }, { status: 502 });
  }

  return Response.json(
    { ok: res.ok, status: res.status, at: new Date().toISOString() },
    { status: res.ok ? 200 : 502 },
  );
}
