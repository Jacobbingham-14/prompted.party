# Testing Prompted.party

| File | What it is |
| --- | --- |
| [AUDIT.md](AUDIT.md) | Architecture, core flows and ranked risks |
| [BUGS.md](BUGS.md) | Bug log: every finding from the audit, bots, AI players and humans |
| `e2e/` | Playwright multiplayer bot tests |

## Run everything

```bash
npm run test:e2e
```

Starts the app locally (`vite --mode test` on port 5174) against the **test** Supabase project, then runs every test in `e2e/tests/`. Afterwards:

```bash
npm run test:e2e:report
```

opens the HTML report, with a screenshot, video and trace for every failure.

Run one file, or one test by name:

```bash
npx playwright test e2e/tests/voting.spec.ts
```

```bash
npx playwright test -g "BUG-004"
```

Watch the browsers play:

```bash
npx playwright test --headed
```

## What the tests do

- **One browser context per player.** Player identity lives in `localStorage`, so each context is a separate person: a host plus 3–6 players.
- **Throwaway host.** Each test creates a signed-in host with Judge + Voting unlocked (the same as the free-access code), using the service-role key. No email is involved. The host and their rooms are deleted afterwards.
- **No real AI images.** `generate-image` is faked in the browser and returns solid-colour placeholder PNGs from the test bucket. It mirrors the real function's 1–500 character prompt check. Runs cost nothing and don't touch Replicate.
- **The database is the referee.** Tests read the test database (who is judge, which lot is whose, scores) instead of guessing from the screen.
- **Failure rules:**
  - Any uncaught page error or `console.error` in any browser fails the test (`IGNORED_CONSOLE_ERRORS` in `e2e/support/game.ts` lists justified exceptions).
  - Every step must reach its next screen within **10 seconds** (`STEP_TIMEOUT`), or the test fails as a stuck screen.
  - "Players should see X" checks are *soft*: they're recorded as failures, but the game keeps going, so one test reports every problem in a full game.

| Spec | Covers |
| --- | --- |
| `smoke.spec.ts` | Room creation, joining, per-mode unlocks |
| `judge.spec.ts` | Full Judge games: 3 players × 2 rounds + end, 6 players × 1 round |
| `voting.spec.ts` | Full Voting games: 4 players × 2 rounds + end, 3 players × 1 round |
| `chaos.spec.ts` | Bad and odd inputs, double clicks, leaving, refresh and rejoin, host leaving, simultaneous actions, ties, name tricks |

Tests named `BUG-0xx: …` reproduce a logged bug. They're **expected to fail until that bug is fixed**, and the fix commit should make them pass.

## Test environment (one-time setup)

The tests **refuse to run against production** (`e2e/support/env.ts`).

1. **Supabase project:** `prompted-party-test` (ref `mwgwzkswfyskwaazatmd`, free tier).
2. **Schema:** apply the repo's migrations, then the test-only fix-ups:
   - Copy `supabase/` to a scratch folder. Two migrations share the timestamp `20260710000000`, so rename the forgery one to `…000001` there.
   - Run `supabase link --project-ref mwgwzkswfyskwaazatmd --workdir <scratch>`, then `supabase db push --workdir <scratch> --include-all`.
   - Run `e2e/setup/test-project.sql` in the test project's SQL editor. It points the image-URL checks at the test bucket (see BUG-019).
3. **Edge functions:**

   ```bash
   supabase functions deploy --project-ref mwgwzkswfyskwaazatmd
   ```

4. **`.env.test.local`** (git-ignored, never commit):

   ```
   VITE_SUPABASE_URL=https://mwgwzkswfyskwaazatmd.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=<test anon key>
   VITE_SUPABASE_PROJECT_ID=mwgwzkswfyskwaazatmd
   SUPABASE_SERVICE_ROLE_KEY=<test service_role key>
   ```

   Get the keys with:

   ```bash
   supabase projects api-keys --project-ref mwgwzkswfyskwaazatmd
   ```

5. **Browsers:**

   ```bash
   npx playwright install chromium
   ```

When a migration lands on `main`, push it to the test project as well, using step 2.

The free tier pauses idle projects after about a week. If the tests fail to connect, restore `prompted-party-test` in the Supabase dashboard.

## Latest run

2026-11-30, `main` @ `6dfc598` + this suite: **13 passed, 16 failed** (12.3 min).

Every failure maps to a logged bug in [BUGS.md](BUGS.md). None are test-harness problems:

| Failing test(s) | Bug |
| --- | --- |
| Full Judge/Voting games: "players see the round winner" | BUG-024 |
| Full games + `BUG-023` test: players never see Game Over; React render warning | BUG-023, BUG-025 |
| `BUG-001`, `BUG-002`, `BUG-004`, `BUG-005`, `BUG-007`, `BUG-008`, `BUG-009`, `BUG-010`, `BUG-012` | same IDs |
| emoji name on /join | BUG-026 |
| image prompt over 500 characters | BUG-027 |

Passing: room creation, joining, per-mode unlocks, 50-char name cap, emoji/max-length custom prompts, double-click Start/Submit/gavel, a player leaving mid-round, refresh during prompt voting, rejoin by name, 5 simultaneous submissions, 4 simultaneous votes. The core scoring in both modes is right: in every full game the correct winner gets exactly one point per round.
