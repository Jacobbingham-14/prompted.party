import { test, expect } from '../support/fixtures';
import { endGame, playVotingRound, scoresByName, startGame } from '../support/flows';

test.describe('Voting mode — full game', () => {
  test('4 players: two rounds with clear winners, scores, end game', async ({ newGame }) => {
    const game = newGame('voting');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy', 'Dee']) await game.join(name);
    await startGame(game);

    // Round 1: everyone picks prompt #1; Ben's image gets 3 of 4 votes.
    const r1 = await playVotingRound(game, 1, { Ava: 'Ben', Cy: 'Ben', Dee: 'Ben', Ben: 'Ava' });
    expect(r1.winnerName).toBe('Ben');
    expect(await scoresByName(game)).toMatchObject({ Ben: 1, Ava: 0, Cy: 0, Dee: 0 });

    // Round 2: prompt #3 wins 3-1; Cy's image wins.
    await game.host.page.getByRole('button', { name: 'Next Round' }).click();
    const r2 = await playVotingRound(
      game,
      2,
      { Ava: 'Cy', Ben: 'Cy', Dee: 'Cy', Cy: 'Dee' },
      { Ava: 2, Ben: 2, Cy: 2, Dee: 0 },
    );
    expect(r2.winnerName).toBe('Cy');
    expect(await scoresByName(game)).toMatchObject({ Ben: 1, Cy: 1 });

    await endGame(game);
  });

  test('3 players: minimum table plays a round', async ({ newGame }) => {
    const game = newGame('voting');
    await game.createRoom();
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await startGame(game);
    const r1 = await playVotingRound(game, 1, { Ava: 'Ben', Cy: 'Ben', Ben: 'Cy' });
    expect(r1.winnerName).toBe('Ben');
  });
});
