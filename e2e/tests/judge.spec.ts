import { test, expect } from '../support/fixtures';
import { currentJudge, endGame, playJudgeRound, scoresByName, startGame } from '../support/flows';

test.describe('Judge mode — full game', () => {
  test('3 players: two rounds, rotating judge, scores, end game', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);

    const r1 = await playJudgeRound(game, 1, { customPrompt: 'a penguin running a lemonade stand' });
    expect(await scoresByName(game)).toMatchObject({ [r1.winnerName]: 1 });

    await game.host.page.getByRole('button', { name: 'Next Round' }).click();
    const r2 = await playJudgeRound(game, 2);
    expect(r2.judge.name, 'judge rotates to a different player').not.toBe(r1.judge.name);

    const scores = await scoresByName(game);
    expect(Object.values(scores).reduce((a, b) => a + b, 0), 'one point awarded per round').toBe(2);

    await endGame(game);
  });

  test('6 players: one full round', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy', 'Dee', 'Eli', 'Fay']) await game.join(name);
    await startGame(game);
    const r1 = await playJudgeRound(game, 1);
    expect(r1.prompt.length).toBeGreaterThan(0);
    expect(await currentJudge(game)).toBe(r1.judge);
  });
});

test('BUG-011/BUG-021: judges rotate in join order and the scoreboard names the real next judge', async ({ newGame }) => {
  test.setTimeout(300_000);
  const game = newGame('judge');
  await game.createRoom();
  const names = ['Ava', 'Ben', 'Cy', 'Dee'];
  for (const name of names) await game.join(name);
  await startGame(game);

  const judges: string[] = [];
  let announced: string | null = null;
  for (let n = 1; n <= names.length; n++) {
    const r = await playJudgeRound(game, n, { checkPlayersSeeWinner: false });
    judges.push(r.judge.name);
    if (announced) expect(r.judge.name, `round ${n} judge matches the scoreboard announcement`).toBe(announced);
    const line = await game.host.page.getByText(/^Next Judge: /).innerText();
    announced = line.replace('Next Judge: ', '').trim();
    if (n < names.length) await game.host.page.getByRole('button', { name: 'Next Round' }).click();
  }
  expect(judges, 'each player judges once, in join order').toEqual(names);
});
