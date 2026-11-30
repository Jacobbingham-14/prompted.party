# Prompted.party — Testing Audit (Phase 1)

Date: 2026-11-30. Scope: the two launch modes, **Judge** and **Voting**, plus the shared join/rejoin/end flows. Forgery and Duel are only mentioned where they share code.

Line numbers refer to `main` at commit `fb48ba0`.

## 1. Architecture summary

| Layer | What it is |
| --- | --- |
| Frontend | Vite + React 18 + TypeScript SPA, shadcn/ui, react-router. Hosted on Vercel (behind Cloudflare) at `www.prompted.party`. |
| Backend | Supabase project `qeswdvkflledzwkvipht`: Postgres with row-level security, Realtime, Auth (email one-time code, no passwords), Storage (`game-images`), and Deno edge functions. |
| Edge functions | `generate-image` (Replicate, charges the **host's** credits), `create-checkout-session`, `stripe-webhook`, `claim-checkout`, `redeem-code-signup`, plus `cleanup-abandoned-rooms` and `auto-end-abandoned-rooms` (**not scheduled**: no `pg_cron` jobs exist). |
| Vercel function | `api/keepalive.ts`, a daily cron ping so the free-tier database isn't paused. |

**Who is who**
- **Host:** a signed-in Supabase user who owns the room (`rooms.host_id`). Usually on a TV or laptop. Only the host's browser writes game-state changes (`rounds`, `rooms`), and the security rules enforce that.
- **Players:** no account. A row in `players`. Their identity is just a `playerId` in `localStorage` and React state, so **anyone who knows a player id can act as that player** (see R7).

**Where state lives**
- **Database is the source of truth:** `rooms.status` (`waiting`/`playing`/`ended`), `rounds.status` (the phase), `rounds.deadline_at`, `submissions`, `prompt_votes`, `image_votes`, `players.score`, `players.is_judge`.
- **Realtime:** every client subscribes to database changes for players, rooms, rounds, submissions and votes (`src/pages/Index.tsx:494-746`). The effect at `Index.tsx:586-638` turns `rounds.status` into the local screen (`gameState`).
- **Broadcast messages (not saved anywhere):** the Judge-mode judge is a player and can't write to `rounds`. So the judge's phone *broadcasts* `prompt-selected` and `winner-selected`, and the **host's tab** performs the database write (`Index.tsx:803-842`, `RoundStart.tsx:96-104`, `JudgeView.tsx:144-163`).
- **Host-only memory:** tie-revote state (`isRevoting`, `tiedPrompts`, `tiedImageIds`) and `presentationIndex` exist only in the host tab's React state.
- **Timers:** `deadline_at` is written by the host and counted down on every device (`useSharedDeadline`). **Nothing happens when a timer hits zero.** The host has to press a button.

Almost all game logic is in one 3,189-line component, `src/pages/Index.tsx`.

## 2. Core user flows

### Create room (host)
1. Sign in at `/auth` (one-time code by email; accounts come from purchase or a free-access code).
2. Landing → pick a mode → `handleCreateRoom` (`Index.tsx:1041`). It re-checks that the mode is unlocked, **deletes all the host's other rooms**, inserts a `rooms` row with a code from `generateRoomCode`, saves `hostRoomId` in localStorage, and switches the URL to `/play?mode=host`.
3. Host sees the Lobby with a QR code and join link.

### Join (player)
1. `/join?code=XXXX` (`src/pages/Join.tsx`) or the join form on Landing (`Landing.tsx:~540`). These are two separate implementations of the same thing.
2. `find_room_by_code` RPC → validate the name (`src/lib/validation.ts`: letters, digits, space, `.`, `_`, `-`, max 50).
3. **Reuse the existing player with the same name** (case-insensitive `ilike`), otherwise insert a new `players` row (max 12 players, counted in the browser).
4. Save `playerId`/`roomId`/`roomCode` to localStorage → `/play` with router state.

### Play a round — Judge mode
1. Host presses Start (3+ players) → room set to `playing`, `set_round_judge(players[0])`, insert round 1 as `not_started` (`Index.tsx:1327`).
2. **Prompt pick:** the judge's phone shows 4 prompts or a custom box (`RoundStart.tsx`). Picking one broadcasts `prompt-selected`; the host tab writes the prompt, `status=submitting` and the deadline (`Index.tsx:1371`).
3. **Submit:** non-judge players generate an image (`ImageGenerator` → `generate-image`) and insert a `submissions` row. The host gallery shows `n/total`.
4. **Judging:** the host presses "Start judging" (enabled once ≥1 submission exists) → `status=judging`. The judge flips through images on their phone and the host's screen mirrors them (broadcast `judge-viewing`). The judge presses Select → broadcasts `winner-selected` → the host tab sets `is_winner`, `status=complete`, and calls `increment_player_score` (`Index.tsx:1478`).
5. Winner reveal → scoreboard → host presses Next round → the next judge in the rotation, new round (`Index.tsx:1509`).

### Play a round — Voting mode
1. Start → the host picks 4 random `voting_prompts` in the browser, inserts the round as `prompt-voting` with a 30 s deadline (`Index.tsx:1871`).
2. **Prompt vote:** players upsert into `prompt_votes`. The host presses skip/continue → tally; a tie triggers a revote; otherwise `status=submitting` with the winning prompt (`Index.tsx:2271`).
3. **Submit:** same as Judge mode, but everyone submits.
4. **Present:** the host shuffles the submissions into `presentation_order`, `status=presenting`, and clicks through them on the big screen (`Index.tsx:2333`).
5. **Image vote:** `status=image-voting`. Players upsert `image_votes` (a database trigger blocks voting for your own image). The host ends voting → tally; a tie re-presents the tied images; otherwise mark the winner, `status=complete`, score +1 (`Index.tsx:2427`).
6. Winner reveal → scoreboard → next round (new random prompts).

### End game
The host presses End Game (`handleEndGame`, `Index.tsx:1693`) → players' rows are deleted / the room is ended → players get a `DELETE` event for their own row → `game-ended` screen → "Leave" runs `localStorage.clear()`.

### Rejoin / refresh
- **Player:** on load, `initializeGameContext` (`Index.tsx:241`) reads `playerId`/`roomId` from localStorage → goes to `lobby` → the round-status effect moves them to the current phase. Re-entering the same name on the join page also puts you back in your old seat.
- **Host:** `hostRoomId` in localStorage, or `fetchHostRooms` after sign-in, restores the room.

## 3. Ranked risky spots

Severity uses the BUGS.md scale (P0 crash/blocker, P1 broken feature, P2 confusing UX, P3 cosmetic).
- **Confirmed in code** means I traced the exact lines and the behavior follows directly.
- **Suspected** means the code strongly suggests it, but it needs a Phase 3 run to confirm.

| # | Risk | Where | Sev | Confidence |
| --- | --- | --- | --- | --- |
| R1 | **Host refresh after a round ends strands the game.** After a refresh the host lands on `lobby`. The round-status effect only maps `complete` to a screen in Forgery mode, so in Judge/Voting the host sees the Lobby with **Start** again. Start re-runs `set_round_judge(players[0])` (resetting the judge) and tries to insert round 1, which fails the `(room_id, round_number)` uniqueness rule, and that error is ignored. There's no way to reach "Next round". Players who refresh at the same point land in the lobby too. | `Index.tsx:586-638`, `1327-1369` | P0 | Suspected (strong) |
| R2 | **Prompt-vote tie revote is host-only.** `isRevoting`/`tiedPrompts` exist only in the host tab. Players keep seeing all 4 prompts with their old vote still highlighted, even though their votes were deleted, so most won't vote again. Votes for non-tied prompts still count. When the host presses continue with **zero votes**, `Math.max()` of nothing is `-Infinity`, `winners=[]`, and the round is set to `submitting` with **`prompt = undefined`**. Players are then asked to draw a blank prompt. | `Index.tsx:2271-2331`, `2639`, `2673` | P1 | Confirmed in code |
| R3 | **Prompt vote with nobody voting** gives the same empty-prompt result as R2 if the host presses continue before anyone votes. | `Index.tsx:2281-2307` | P1 | Confirmed in code |
| R4 | **Image-vote tie revote shows every image again.** `handleImageVotingComplete` calls `setTiedImageIds(winnerIds)` and then immediately `handleStartPresentation()`, which still sees the *old* empty `tiedImageIds`. So `presentation_order` contains all submissions. Players also never receive `tiedImageIds` (host-only state), so they can vote for non-tied images in the revote. | `Index.tsx:2447-2470`, `2338-2344`, `2719` | P1 | Confirmed in code |
| R5 | **The judge's pick can be silently dropped.** The judge's prompt and winner choices are fire-and-forget broadcasts the host tab must be listening for at that moment. If the host tab is reloading, asleep (phone or TV browser), or still subscribing, the pick is lost, the judge gets no error, and the round sits there. Separately, the host's listener closure captures `submissions` when it's created (deps don't include `submissions`). If the host joined `judging` before submissions loaded (e.g. after a refresh), `submissions.find(...)` returns nothing and `handleSelectWinner` silently returns. | `Index.tsx:803-842`, `1478-1483`; `JudgeView.tsx:144-163`; `RoundStart.tsx:92-104` | P1 | Confirmed (stale closure); suspected (missed broadcast) |
| R6 | **No disconnect handling, and timers never auto-advance.** No presence tracking. If the **host** closes the tab, the game freezes for everyone with no message. If the **judge** leaves, nobody can pick the prompt or winner: the host has no override, and removing the judge reassigns `players.is_judge` but not `rounds.judge_id`. Abandoned rooms stay `playing` forever because the cleanup functions aren't scheduled. | `Index.tsx:1636-1680`; no `cron.job` | P1 | Confirmed in code |
| R7 | **Players can be impersonated.** Player rules only check that the player id *exists*: `submissions`, `prompt_votes`, `image_votes` insert/update with any `player_id`, and player ids are public (`players` is readable by anyone). Anyone with dev tools can vote or submit as anyone. `increment_player_score` can be called by anyone and has **no once-per-round guard**, so a known winner's score can be inflated by calling it repeatedly. | Database rules; `increment_player_score` | P2 | Confirmed in database |
| R8 | **Name rejoin uses a wildcard match.** `.ilike('name', name)` treats `_` as "any one character", and `_` is an allowed name character. Joining as `B_b` grabs the seat of `Bob`, or `____` grabs any 4-letter name. Also there's **no unique index** on `players(room_id, lower(name))`, despite comments saying one exists. Two simultaneous joins with the same name create duplicates, and after that `maybeSingle()` errors, so a rejoin creates yet another player. | `Index.tsx:1236-1241`, `Join.tsx:81-86`, `validation.ts:13` | P2 | Confirmed in code and database |
| R9 | **Refresh during submit loses the "submitted" state.** `ImageSubmission`'s `submitted` flag is local, so after a refresh the player can generate again (spending a host credit) and then hits the `(round_id, player_id)` uniqueness rule with a generic "Save Failed". Vote screens similarly forget the player's vote highlight after a refresh, though the vote still counts. | `ImageSubmission.tsx:16`, `Index.tsx:1442-1456` | P2 | Confirmed in code |
| R10 | **Many errors are ignored.** For example `handleStartGame` ignores errors from the room update and the round insert, and sets the room to `playing` *before* the judge RPC can fail. `handleSelectWinner` ignores the `is_winner` and round update errors. `handleStartJudging`, `handleStartImageVoting` and `handleStartPresentation` don't check `error` (supabase-js returns errors rather than throwing, so their `try/catch` never fires). A failed write leaves the host's screen and everyone else's out of sync. | `Index.tsx:1343-1368`, `1466-1489`, `2347-2378` | P2 | Confirmed in code |
| R11 | **Judge rotation order is random.** `fetchPlayers` has no `ORDER BY`, so `players[0]` (first judge) and `(index+1) % length` (next judge) depend on database row order. Judges can repeat or be skipped. | `Index.tsx:844-848`, `1517-1519` | P2 | Confirmed in code |
| R12 | **Players can see the host screen.** `/play?mode=host` makes any browser render host controls. Writes still fail because of the database rules, but silently (see R10), so the player sees buttons that do nothing. | `Index.tsx:216-235` | P3 | Confirmed in code |
| R13 | **Realtime channel churn.** The main subscription effect depends on `currentRound?.id`, so every new round tears down and re-creates the players, rooms and rounds channels. Changes that arrive in that gap are only caught by the follow-up fetch. Channel names are fixed strings (`players-changes`, …), and a duplicate `submissions-changes` channel subscribes with `round_id=eq.undefined` when there is no round. | `Index.tsx:494-549` | P2 | Suspected |
| R14 | **Room limit and join checks happen in the browser.** The 12-player cap is a count-then-insert (two people joining at once can both get in). `Index.tsx`'s `handleJoinRoom` doesn't handle the `23505` duplicate-name error that `Join.tsx` handles. | `Index.tsx:1249-1278` | P3 | Confirmed in code |
| R15 | **"Leave" signs the host out.** The game-ended screen runs `localStorage.clear()`, which also deletes the Supabase sign-in session stored there. A host who joined as a player to test gets signed out. | `Index.tsx:3153-3156` | P3 | Confirmed in code |
| R16 | **Host credits can be drained.** `generate-image` charges the room host's credits for any caller who knows a room id that isn't `ended`. There's no per-player or per-round limit, and abandoned rooms never end (R6). | `supabase/functions/generate-image/index.ts:49-92` | P2 | Confirmed in code |

**Input validation is mostly fine:** player names are validated (zod), custom prompts are capped at 200 characters in the browser, image prompts at 500 on the server, and the database prevents duplicate votes and submissions. The real gaps are R7 and R8.

## 4. Implications for Phase 3 (needs a decision)

1. **Which database the bot tests use.** The app has no test database. Every room, player and image in a test would go into **production** Supabase, and image generation spends real Replicate money from the host account. Options:
   - **A. Separate free "test" Supabase project** (recommended). Apply the migrations, deploy the edge functions, point `.env.test` at it. Docker isn't installed here, so a local Supabase stack isn't available without installing Docker Desktop.
   - **B. Install Docker Desktop and run `supabase start` locally.** Fully isolated and free, but a bigger setup.
   - **C. Production with clearly named test rooms.** Fastest, but it pollutes real data and risks real users.
2. **Image generation in tests:** intercept `functions/v1/generate-image` in Playwright and return a placeholder image, so tests are fast, free and deterministic. One optional "real Replicate" smoke test can run manually.
3. **Host sign-in in tests:** with option A or B, a test helper can create a host with the service-role key and sign in without email. With C, a real inbox would be needed for every run.
4. **Separate players per browser context:** player identity lives in localStorage, so each Playwright *browser context* (not tab) is a separate player. That matches what the plan asks for.
