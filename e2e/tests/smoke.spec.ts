import { test, expect } from '../support/fixtures';
import { STEP_TIMEOUT } from '../support/game';

test.describe('smoke', () => {
  test('host creates a room and three players join', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom(['judge', 'voting', 'forgery', 'duel']);
    for (const name of ['Ava', 'Ben', 'Cy']) await game.join(name);
    await expect(game.host.page.getByRole('button', { name: 'OPEN THE DOORS' })).toBeEnabled({ timeout: STEP_TIMEOUT });
  });

  // The free-access code unlocks only Judge and Voting.
  test('host with only Judge + Voting unlocked can create a Judge game', async ({ newGame }) => {
    const game = newGame('judge');
    await game.createRoom(['judge', 'voting']);
    expect(game.code).toMatch(/^[A-Z0-9]+$/);
  });

  test('host with only Judge + Voting sees Forgery as locked (BUG-020)', async ({ newGame }) => {
    const game = newGame('voting');
    await game.createRoom(['judge', 'voting']);
    // Back to the picker from the lobby isn't needed: open a second tab on it.
    const page = await game.host.context.newPage();
    game.watch('HOST-2', page);
    await page.goto('/?mode=host');
    await page.getByText('Forgery Mode', { exact: true }).click();
    await expect(page.getByRole('button', { name: /Unlock Everything/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Create .* Game$/ })).toHaveCount(0);
    await page.getByText('Voting Mode', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Create Voting Game' })).toBeVisible();
  });
});
