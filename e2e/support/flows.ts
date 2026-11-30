import { expect } from '@playwright/test';
import { admin, getLatestRound, getPlayers } from './admin';
import { STEP_TIMEOUT, type Game, type Seat } from './game';

/** Waits (via the database) until round `n` exists and returns it. */
export async function waitForRound(game: Game, n: number) {
  let round: Awaited<ReturnType<typeof getLatestRound>> = null;
  await expect
    .poll(async () => (round = await getLatestRound(game.roomId))?.round_number ?? 0, { timeout: STEP_TIMEOUT })
    .toBe(n);
  return round!;
}

/** The seat whose player row is marked as this round's judge. */
export async function currentJudge(game: Game): Promise<Seat> {
  let judgeName = '';
  await expect
    .poll(
      async () => {
        const players = await getPlayers(game.roomId);
        judgeName = players.find((p) => p.is_judge)?.name ?? '';
        return judgeName;
      },
      { timeout: STEP_TIMEOUT },
    )
    .not.toBe('');
  return game.seat(judgeName);
}

export async function scoresByName(game: Game): Promise<Record<string, number>> {
  const players = await getPlayers(game.roomId);
  return Object.fromEntries(players.map((p) => [p.name, p.score]));
}

export async function submissionsFor(roundId: string) {
  const { data, error } = await admin.from('submissions').select('*').eq('round_id', roundId);
  if (error) throw error;
  return data;
}

/** Waits until the host's prompt-voting screen counts every player's vote ("N/N voted"). */
export async function hostSeesAllPromptVotes(game: Game) {
  const n = game.players.length;
  await expect(game.host.page.getByText(`${n}/${n} voted`)).toBeVisible({ timeout: STEP_TIMEOUT });
}

export async function startGame(game: Game) {
  await game.host.page.getByRole('button', { name: 'OPEN THE DOORS' }).click();
}

/**
 * Plays one Judge-mode round: judge picks a prompt, everyone else submits,
 * host starts judging, judge picks the first image. Returns the judge seat
 * and the winning player's name (from the database).
 */
export async function playJudgeRound(
  game: Game,
  n: number,
  opts: { customPrompt?: string; checkPlayersSeeWinner?: boolean } = {},
): Promise<{ judge: Seat; winnerName: string; prompt: string }> {
  const round = await waitForRound(game, n);
  const judge = await currentJudge(game);
  const others = game.players.filter((p) => p !== judge);

  // Judge picks a prompt (custom, or the first suggested one).
  await expect(judge.page.getByText('Or write your own prompt:')).toBeVisible({ timeout: STEP_TIMEOUT });
  let prompt: string;
  if (opts.customPrompt !== undefined) {
    prompt = opts.customPrompt;
    await judge.page.getByPlaceholder('Enter your custom prompt here...').fill(prompt);
    await judge.page.getByRole('button', { name: 'Use Custom Prompt' }).click();
  } else {
    const first = judge.page.locator('button:has(p)').first();
    await expect(first).toBeVisible({ timeout: STEP_TIMEOUT });
    prompt = (await first.innerText()).trim();
    await first.click();
  }

  // Host moves to the submission gallery with that prompt.
  await expect
    .poll(async () => (await getLatestRound(game.roomId))?.status, { timeout: STEP_TIMEOUT })
    .toBe('submitting');

  for (const p of others) await game.submitImage(p, `round ${n} art by ${p.name}`);

  const startJudging = game.host.page.getByRole('button', { name: /Start Judging \(All images in\)/ });
  await expect(startJudging).toBeVisible({ timeout: STEP_TIMEOUT });
  await startJudging.click();

  const select = judge.page.getByRole('button', { name: 'Select This as Winner' });
  await expect(select).toBeEnabled({ timeout: STEP_TIMEOUT });
  await select.click();

  // Host reveals the winner.
  await expect(game.host.page.getByRole('button', { name: 'Continue to Scoreboard' })).toBeVisible({
    timeout: STEP_TIMEOUT,
  });

  const subs = await submissionsFor(round.id);
  const winner = subs.find((s) => s.is_winner);
  expect(winner, 'a winning submission is saved').toBeTruthy();
  const players = await getPlayers(game.roomId);
  const winnerName = players.find((p) => p.id === winner!.player_id)!.name;

  // Players should get to see who won (soft: recorded, but the game goes on).
  if (opts.checkPlayersSeeWinner !== false) {
    for (const p of game.players) {
      await expect
        .soft(p.page.getByText(/Winner!|Round Winner/).first(), `${p.name} sees the round ${n} winner`)
        .toBeVisible({ timeout: STEP_TIMEOUT });
    }
  }

  await game.host.page.getByRole('button', { name: 'Continue to Scoreboard' }).click();
  await expect(game.host.page.getByRole('button', { name: 'Next Round' })).toBeVisible({ timeout: STEP_TIMEOUT });
  return { judge, winnerName, prompt };
}

/**
 * Plays one Voting-mode round. `promptVotes[name] = index` picks which of the
 * 4 prompts each player votes for; `imageVotes[voter] = target` picks whose
 * image each player bids on. Returns the winning player's name.
 */
export async function playVotingRound(
  game: Game,
  n: number,
  imageVotes: Record<string, string>,
  promptVotes: Record<string, number> = {},
  opts: { checkPlayersSeeWinner?: boolean } = {},
): Promise<{ winnerName: string; prompt: string }> {
  const round = await waitForRound(game, n);
  const prompts: string[] = round.selected_prompts ?? [];
  expect(prompts.length, 'round has 4 prompts to vote on').toBe(4);

  for (const p of game.players) {
    const choice = prompts[promptVotes[p.name] ?? 0];
    await p.page.getByText(choice, { exact: true }).click();
  }
  await hostSeesAllPromptVotes(game);
  const complete = game.host.page.getByRole('button', { name: 'Complete Voting' });
  await expect(complete).toBeEnabled({ timeout: STEP_TIMEOUT });
  await complete.click();

  await expect
    .poll(async () => (await getLatestRound(game.roomId))?.status, { timeout: STEP_TIMEOUT })
    .toBe('submitting');
  const prompt = (await getLatestRound(game.roomId))!.prompt as string;
  expect(prompt, 'a prompt was chosen').toBeTruthy();

  for (const p of game.players) await game.submitImage(p, `voting round ${n} by ${p.name}`);

  const present = game.host.page.getByRole('button', { name: /Start Judging \(All images in\)/ });
  await expect(present).toBeVisible({ timeout: STEP_TIMEOUT });
  await present.click();
  await game.host.page.getByRole('button', { name: 'Open bidding' }).click();

  await expect
    .poll(async () => (await getLatestRound(game.roomId))?.status, { timeout: STEP_TIMEOUT })
    .toBe('image-voting');
  const live = (await getLatestRound(game.roomId))!;
  const order: string[] = live.presentation_order ?? [];
  const subs = await submissionsFor(live.id);
  const players = await getPlayers(game.roomId);
  const lotOf = (name: string) => {
    const pid = players.find((p) => p.name === name)!.id;
    const sid = subs.find((s) => s.player_id === pid)!.id;
    return String(order.indexOf(sid) + 1);
  };

  for (const [voter, target] of Object.entries(imageVotes)) {
    await game.seat(voter).page.getByRole('button', { name: lotOf(target), exact: true }).click();
    await expect(game.seat(voter).page.getByText(/Bid placed on Lot/)).toBeVisible({ timeout: STEP_TIMEOUT });
  }

  const gavel = game.host.page.getByRole('button', { name: 'Bring down the gavel' });
  await expect(gavel).toBeEnabled({ timeout: STEP_TIMEOUT });
  await gavel.click();

  await expect(game.host.page.getByRole('button', { name: 'Continue to Scoreboard' })).toBeVisible({
    timeout: STEP_TIMEOUT,
  });
  const winner = (await submissionsFor(live.id)).find((s) => s.is_winner);
  expect(winner, 'a winning submission is saved').toBeTruthy();
  const winnerName = players.find((p) => p.id === winner!.player_id)!.name;

  if (opts.checkPlayersSeeWinner !== false) {
    for (const p of game.players) {
      await expect
        .soft(p.page.getByText(/Winner!|Round Winner|Tied Winners!/).first(), `${p.name} sees the round ${n} winner`)
        .toBeVisible({ timeout: STEP_TIMEOUT });
    }
  }

  await game.host.page.getByRole('button', { name: 'Continue to Scoreboard' }).click();
  await expect(game.host.page.getByRole('button', { name: 'Next Round' })).toBeVisible({ timeout: STEP_TIMEOUT });
  return { winnerName, prompt };
}

/** Host ends the game from the scoreboard; every player sees Game Over. */
export async function endGame(game: Game) {
  await game.host.page.getByRole('button', { name: 'End Game' }).last().click();
  // Some builds confirm first.
  const confirm = game.host.page.getByRole('alertdialog').getByRole('button', { name: /End Game|Confirm|Yes/ });
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  for (const p of game.players) {
    await expect(p.page.getByText('Game Over!'), `${p.name} sees Game Over`).toBeVisible({ timeout: STEP_TIMEOUT });
  }
}

/** Judge mode: the judge picks a custom prompt; waits until players can submit. */
export async function judgePicksPrompt(game: Game, prompt = 'a llama doing taxes'): Promise<Seat> {
  await waitForRound(game, 1);
  const judge = await currentJudge(game);
  await expect(judge.page.getByText('Or write your own prompt:')).toBeVisible({ timeout: STEP_TIMEOUT });
  await judge.page.getByPlaceholder('Enter your custom prompt here...').fill(prompt);
  await judge.page.getByRole('button', { name: 'Use Custom Prompt' }).click();
  await expect
    .poll(async () => (await getLatestRound(game.roomId))?.status, { timeout: STEP_TIMEOUT })
    .toBe('submitting');
  return judge;
}

/** Voting mode: everyone votes prompt #1 and the host completes voting. */
export async function votingToSubmitting(game: Game) {
  const round = await waitForRound(game, 1);
  const prompts: string[] = round.selected_prompts ?? [];
  for (const p of game.players) await p.page.getByText(prompts[0], { exact: true }).click();
  await hostSeesAllPromptVotes(game);
  const complete = game.host.page.getByRole('button', { name: 'Complete Voting' });
  await expect(complete).toBeEnabled({ timeout: STEP_TIMEOUT });
  await complete.click();
  await expect
    .poll(async () => (await getLatestRound(game.roomId))?.status, { timeout: STEP_TIMEOUT })
    .toBe('submitting');
}

/** Voting mode: from submitting (all submitted) to open bidding; returns lot lookup. */
export async function votingToImageVoting(game: Game) {
  const present = game.host.page.getByRole('button', { name: /All images in/ });
  await expect(present).toBeVisible({ timeout: STEP_TIMEOUT });
  await present.click();
  await game.host.page.getByRole('button', { name: 'Open bidding' }).click();
  await expect
    .poll(async () => (await getLatestRound(game.roomId))?.status, { timeout: STEP_TIMEOUT })
    .toBe('image-voting');
  const live = (await getLatestRound(game.roomId))!;
  const order: string[] = live.presentation_order ?? [];
  const subs = await submissionsFor(live.id);
  const players = await getPlayers(game.roomId);
  return (name: string) => {
    const pid = players.find((p) => p.name === name)!.id;
    const sid = subs.find((s) => s.player_id === pid)!.id;
    return String(order.indexOf(sid) + 1);
  };
}
