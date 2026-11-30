import { test, expect } from '../support/fixtures';
import { admin, getLatestRound, getPlayers } from '../support/admin';
import { STEP_TIMEOUT } from '../support/game';
import {
  hostSeesAllPromptVotes,
  judgePicksPrompt,
  playJudgeRound,
  scoresByName,
  startGame,
  submissionsFor,
  votingToImageVoting,
  votingToSubmitting,
  waitForRound,
} from '../support/flows';

// Each test states the behaviour a player would expect. A failure is a
// finding: it's logged in docs/testing/BUGS.md with the test name.

test.describe('chaos: inputs', () => {
  test('join with an emoji name shows a friendly error and creates no player', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    const seat = await game.newSeat('Emoji');
    await seat.page.goto(`/join?code=${game.code}`);
    await seat.page.getByPlaceholder('e.g. Vincent van No').fill('🎨 Ava ✨');
    await seat.page.getByRole('button', { name: /Enter the gallery/ }).click();
    await expect(seat.page.getByText(/letters, numbers/i).first()).toBeVisible();
    expect(await getPlayers(game.roomId)).toHaveLength(0);
    await seat.context.close();
  });

  test('join with an over-long name is capped at 50 characters', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    const long = 'A'.repeat(80);
    const seat = await game.newSeat('Long');
    await seat.page.goto(`/join?code=${game.code}`);
    await seat.page.getByPlaceholder('e.g. Vincent van No').fill(long);
    await seat.page.getByRole('button', { name: /Enter the gallery/ }).click();
    await seat.page.waitForURL('**/play', { timeout: STEP_TIMEOUT });
    const players = await getPlayers(game.roomId);
    expect(players).toHaveLength(1);
    expect(players[0].name.length).toBeLessThanOrEqual(50);
    await seat.context.close();
  });

  test('emoji + max-length custom prompt reaches every player intact', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    const prompt = ('🐧 penguin 🍋 lemonade — ünïcödé ✨ ').repeat(10).slice(0, 200);
    const judge = await judgePicksPrompt(game, prompt);
    expect((await getLatestRound(game.roomId))!.prompt).toBe(prompt.trim());
    for (const p of game.players.filter((s) => s !== judge)) {
      await expect(p.page.getByText('🐧 penguin 🍋 lemonade', { exact: false }).first()).toBeVisible();
    }
  });

  test('an image prompt over the server limit shows an error and the player can retry', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    const judge = await judgePicksPrompt(game);
    const p = game.players.find((s) => s !== judge)!;
    await p.page.getByRole('button', { name: 'Accept the commission' }).click();
    const box = p.page.getByPlaceholder('Describe what you want to create...');
    await box.fill('x'.repeat(600));
    await box.press('Enter');
    await expect(p.page.getByText(/non-2xx|couldn't generate|failed|error/i).first()).toBeVisible();
    await box.fill('a short prompt');
    await box.press('Enter');
    await p.page.getByRole('button', { name: 'Submit', exact: true }).last().click();
    await expect(p.page.getByText('DELIVERED')).toBeVisible();
  });
});

test.describe('chaos: double clicks', () => {
  test('host double-clicking Start creates exactly one round', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await game.host.page.getByRole('button', { name: 'OPEN THE DOORS' }).dblclick();
    await waitForRound(game, 1);
    const { count } = await admin.from('rounds').select('*', { count: 'exact', head: true }).eq('room_id', game.roomId);
    expect(count).toBe(1);
  });

  test('player double-clicking Submit saves one submission without an error', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    const judge = await judgePicksPrompt(game);
    const p = game.players.find((s) => s !== judge)!;
    await p.page.getByRole('button', { name: 'Accept the commission' }).click();
    const box = p.page.getByPlaceholder('Describe what you want to create...');
    await box.fill('double trouble');
    await box.press('Enter');
    await p.page.getByRole('button', { name: 'Submit', exact: true }).last().dblclick();
    await expect(p.page.getByText('DELIVERED')).toBeVisible();
    await expect(p.page.getByText('Save Failed')).toHaveCount(0);
    const round = (await getLatestRound(game.roomId))!;
    expect(await submissionsFor(round.id)).toHaveLength(1);
  });

  test('host double-clicking the gavel awards exactly one point', async ({ newGame }) => {
    const game = newGame('voting');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    await votingToSubmitting(game);
    for (const p of game.players) await game.submitImage(p);
    const lot = await votingToImageVoting(game);
    for (const [voter, target] of [['Ava', 'Ben'], ['Cy', 'Ben'], ['Ben', 'Cy']]) {
      await game.seat(voter).page.getByRole('button', { name: lot(target), exact: true }).click();
    }
    const gavel = game.host.page.getByRole('button', { name: 'Bring down the gavel' });
    await expect(gavel).toBeEnabled();
    await gavel.dblclick();
    await expect(game.host.page.getByRole('button', { name: 'Continue to Scoreboard' })).toBeVisible();
    expect((await scoresByName(game)).Ben).toBe(1);
  });
});

test.describe('chaos: leaving', () => {
  test('a player leaving mid-round does not block the round', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy', 'Dee']) await game.join(name);
    await startGame(game);
    const judge = await judgePicksPrompt(game);
    const [leaver, ...stayers] = game.players.filter((s) => s !== judge);
    await leaver.context.close();
    for (const p of stayers) await game.submitImage(p);
    const start = game.host.page.getByRole('button', { name: /Start Judging Now/ });
    await expect(start).toBeVisible();
    await start.click();
    await judge.page.getByRole('button', { name: 'Select This as Winner' }).click();
    await expect(game.host.page.getByRole('button', { name: 'Continue to Scoreboard' })).toBeVisible();
    game.players = game.players.filter((s) => s !== leaver);
  });

  test('BUG-007: the round can still finish if the judge leaves during judging', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    const judge = await judgePicksPrompt(game);
    for (const p of game.players.filter((s) => s !== judge)) await game.submitImage(p);
    await game.host.page.getByRole('button', { name: /Start Judging/ }).click();
    await judge.context.close();
    game.players = game.players.filter((s) => s !== judge);
    // Host needs some way forward: pick a winner, skip, or reassign.
    await expect(
      game.host.page.getByRole('button', { name: /Pick|Select|Skip|Next Round|Reassign/i }).first(),
    ).toBeVisible();
  });

  test('BUG-008: players are told when the host leaves', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    await judgePicksPrompt(game);
    await game.host.context.close();
    for (const p of game.players) {
      await expect(p.page.getByText(/host (has )?(left|disconnected)|game (has )?ended/i).first()).toBeVisible();
    }
  });

  test('BUG-023: players see Game Over when the host ends the game', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    await judgePicksPrompt(game);
    await game.host.page.getByRole('button', { name: 'End Game' }).first().click();
    for (const p of game.players) await expect(p.page.getByText('Game Over!')).toBeVisible();
  });
});

test.describe('chaos: refresh and rejoin', () => {
  test('BUG-012: a player who refreshes after submitting still shows as submitted', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    const judge = await judgePicksPrompt(game);
    const p = game.players.find((s) => s !== judge)!;
    await game.submitImage(p);
    await expect(p.page.getByText('DELIVERED')).toBeVisible();
    await p.page.reload();
    await expect(p.page.getByText('DELIVERED')).toBeVisible();
  });

  test('BUG-022: a player whose save fails is told and can retry', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    const judge = await judgePicksPrompt(game);
    const p = game.players.find((s) => s !== judge)!;
    // Make the first save of a submission fail at the network.
    let failed = false;
    await p.context.route('**/rest/v1/submissions*', async (route) => {
      if (route.request().method() === 'POST' && !failed) {
        failed = true;
        return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' });
      }
      return route.fallback();
    });
    await game.submitImage(p);
    await expect(p.page.getByText(/Couldn't save your image/).first()).toBeVisible();
    await expect(p.page.getByText('DELIVERED')).toHaveCount(0);
    // Retry with the same image.
    await p.page.getByRole('button', { name: 'Submit', exact: true }).last().click();
    await expect(p.page.getByText('DELIVERED')).toBeVisible();
    const round = (await getLatestRound(game.roomId))!;
    expect(await submissionsFor(round.id)).toHaveLength(1);
    // The deliberate failure is logged by the app; that's expected here.
    game.problems = game.problems.filter((x) => !(x.who === p.name && /500|boom|save your image|Submission insert|Failed to prepare/i.test(x.text)));
  });

  test('a player who refreshes during prompt voting can still vote', async ({ newGame }) => {
    const game = newGame('voting');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    const round = await waitForRound(game, 1);
    const ava = game.seat('Ava');
    await ava.page.reload();
    await ava.page.getByText(round.selected_prompts![0], { exact: true }).click();
    await expect
      .poll(async () => (await admin.from('prompt_votes').select('*').eq('round_id', round.id)).data?.length)
      .toBe(1);
  });

  test('a player who closes the tab and rejoins with the same name gets their seat back', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    const before = (await getPlayers(game.roomId)).find((p) => p.name === 'Cy')!;
    await game.seat('Cy').context.close();
    game.players = game.players.filter((s) => s.name !== 'Cy');
    const back = await game.newSeat('Cy');
    await back.page.goto(`/join?code=${game.code}`);
    await back.page.getByPlaceholder('e.g. Vincent van No').fill('Cy');
    await back.page.getByRole('button', { name: /Enter the gallery/ }).click();
    await back.page.waitForURL('**/play');
    game.players.push(back);
    const after = await getPlayers(game.roomId);
    expect(after.filter((p) => p.name === 'Cy')).toHaveLength(1);
    expect(after.find((p) => p.name === 'Cy')!.id).toBe(before.id);
  });

  test('BUG-001: host who refreshes on the scoreboard can start the next round', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    await playJudgeRound(game, 1, { checkPlayersSeeWinner: false });
    await game.host.page.reload();
    // Back on the winner reveal (or straight to the scoreboard), then onward.
    const cont = game.host.page.getByRole('button', { name: 'Continue to Scoreboard' });
    const next = game.host.page.getByRole('button', { name: 'Next Round' });
    await expect(cont.or(next)).toBeVisible();
    if (await cont.isVisible()) await cont.click();
    await next.click();
    await waitForRound(game, 2);
    await expect.poll(async () => (await getLatestRound(game.roomId))?.status).toBe('not_started');
  });

  test('BUG-005: host refreshing during judging still receives the judge pick', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    const judge = await judgePicksPrompt(game);
    for (const p of game.players.filter((s) => s !== judge)) await game.submitImage(p);
    await game.host.page.getByRole('button', { name: /Start Judging/ }).click();
    await expect.poll(async () => (await getLatestRound(game.roomId))?.status).toBe('judging');
    await game.host.page.reload();
    await expect(game.host.page.getByText(/Judge is Reviewing/)).toBeVisible();
    await judge.page.getByRole('button', { name: 'Select This as Winner' }).click();
    const round = (await getLatestRound(game.roomId))!;
    await expect.poll(async () => (await submissionsFor(round.id)).some((s) => s.is_winner)).toBe(true);
  });
});

test.describe('chaos: simultaneous actions', () => {
  test('BUG-010: two people joining with the same name at once get one seat', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    const a = await game.newSeat('Twin-1');
    const b = await game.newSeat('Twin-2');
    for (const s of [a, b]) {
      await s.page.goto(`/join?code=${game.code}`);
      await s.page.getByPlaceholder('e.g. Vincent van No').fill('Twin');
    }
    await Promise.all([a, b].map((s) => s.page.getByRole('button', { name: /Enter the gallery/ }).click()));
    await a.page.waitForTimeout(3000);
    expect((await getPlayers(game.roomId)).filter((p) => p.name.toLowerCase() === 'twin')).toHaveLength(1);
    // The losing insert gets a 409 (unique name), which the app turns into a
    // rejoin. Chromium logs the 409 itself; that one line is expected here.
    game.problems = game.problems.filter((x) => !(x.who.startsWith('Twin') && /status of 409/.test(x.text)));
    await a.context.close();
    await b.context.close();
  });

  test('everyone submitting at the same instant is all counted', async ({ newGame }) => {
    const game = newGame('voting');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy', 'Dee', 'Eli']) await game.join(name);
    await startGame(game);
    await votingToSubmitting(game);
    await Promise.all(game.players.map((p) => game.submitImage(p)));
    await expect(game.host.page.getByRole('button', { name: /All images in/ })).toBeVisible();
    const round = (await getLatestRound(game.roomId))!;
    expect(await submissionsFor(round.id)).toHaveLength(5);
  });

  test('everyone voting at the same instant is all counted', async ({ newGame }) => {
    const game = newGame('voting');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy', 'Dee']) await game.join(name);
    await startGame(game);
    await votingToSubmitting(game);
    for (const p of game.players) await game.submitImage(p);
    const lot = await votingToImageVoting(game);
    const votes: [string, string][] = [['Ava', 'Ben'], ['Ben', 'Cy'], ['Cy', 'Ben'], ['Dee', 'Ben']];
    await Promise.all(
      votes.map(([v, t]) => game.seat(v).page.getByRole('button', { name: lot(t), exact: true }).click()),
    );
    const round = (await getLatestRound(game.roomId))!;
    await expect
      .poll(async () => (await admin.from('image_votes').select('*').eq('round_id', round.id)).data?.length)
      .toBe(4);
  });
});

test.describe('chaos: ties and names', () => {
  test('BUG-002: a tied prompt vote shows players only the tied prompts', async ({ newGame }) => {
    const game = newGame('voting');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy', 'Dee']) await game.join(name);
    await startGame(game);
    const round = await waitForRound(game, 1);
    const prompts = round.selected_prompts!;
    const picks: Record<string, number> = { Ava: 0, Ben: 0, Cy: 1, Dee: 1 };
    for (const p of game.players) await p.page.getByText(prompts[picks[p.name]], { exact: true }).click();
    await hostSeesAllPromptVotes(game);
    await game.host.page.getByRole('button', { name: 'Complete Voting' }).click();
    await expect(game.host.page.getByText(/Tie!/).first()).toBeVisible();
    // Players should now see only the two tied prompts.
    for (const p of game.players) {
      await expect(p.page.getByText(prompts[2], { exact: true })).toHaveCount(0);
      await expect(p.page.getByText(prompts[3], { exact: true })).toHaveCount(0);
      await expect(p.page.getByText(prompts[0], { exact: true })).toBeVisible();
    }
    // Revote: prompt #1 wins 3-1 and the round moves on with it.
    const revote: Record<string, number> = { Ava: 0, Ben: 0, Cy: 0, Dee: 1 };
    for (const p of game.players) await p.page.getByText(prompts[revote[p.name]], { exact: true }).click();
    await hostSeesAllPromptVotes(game);
    await game.host.page.getByRole('button', { name: 'Complete Voting' }).click();
    await expect.poll(async () => (await getLatestRound(game.roomId))?.status).toBe('submitting');
    expect((await getLatestRound(game.roomId))!.prompt).toBe(prompts[0]);
  });

  test('BUG-004: a tied image vote re-presents only the tied images', async ({ newGame }) => {
    const game = newGame('voting');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy', 'Dee']) await game.join(name);
    await startGame(game);
    await votingToSubmitting(game);
    for (const p of game.players) await game.submitImage(p);
    const lot = await votingToImageVoting(game);
    const votes: [string, string][] = [['Ava', 'Cy'], ['Ben', 'Dee'], ['Cy', 'Dee'], ['Dee', 'Cy']];
    for (const [v, t] of votes) await game.seat(v).page.getByRole('button', { name: lot(t), exact: true }).click();
    await game.host.page.getByRole('button', { name: 'Bring down the gavel' }).click();
    await expect
      .poll(async () => ((await getLatestRound(game.roomId))!.presentation_order ?? []).length, { timeout: STEP_TIMEOUT })
      .toBe(2);

    // Revote: players get exactly the two tied lots; Cy wins it.
    await game.host.page.getByRole('button', { name: 'Open bidding' }).click();
    await expect.poll(async () => (await getLatestRound(game.roomId))?.status).toBe('image-voting');
    const live = (await getLatestRound(game.roomId))!;
    const subs = await submissionsFor(live.id);
    const players = await getPlayers(game.roomId);
    const lotOf = (name: string) => {
      const pid = players.find((p) => p.name === name)!.id;
      return String(live.presentation_order!.indexOf(subs.find((s) => s.player_id === pid)!.id) + 1);
    };
    for (const p of game.players) {
      await expect(p.page.getByRole('button', { name: /^\d+$/ })).toHaveCount(2);
    }
    for (const [v, t] of [['Ava', 'Cy'], ['Ben', 'Cy'], ['Cy', 'Dee'], ['Dee', 'Cy']]) {
      await game.seat(v).page.getByRole('button', { name: lotOf(t), exact: true }).click();
      await expect(game.seat(v).page.getByText(/Bid placed on Lot/)).toBeVisible();
    }
    await game.host.page.getByRole('button', { name: 'Bring down the gavel' }).click();
    await expect(game.host.page.getByRole('button', { name: 'Continue to Scoreboard' })).toBeVisible();
    expect((await scoresByName(game)).Cy).toBe(1);
  });

  test('BUG-009: a name with "_" does not take over another player\'s seat', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    await game.join('Bob');
    const imposter = await game.newSeat('B_b');
    await imposter.page.goto(`/join?code=${game.code}`);
    await imposter.page.getByPlaceholder('e.g. Vincent van No').fill('B_b');
    await imposter.page.getByRole('button', { name: /Enter the gallery/ }).click();
    await imposter.page.waitForURL('**/play');
    game.players.push(imposter);
    const names = (await getPlayers(game.roomId)).map((p) => p.name).sort();
    expect(names).toEqual(['B_b', 'Bob']);
  });
});
