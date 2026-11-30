import { test as base } from '@playwright/test';
import { Game } from './game';
import type { GameMode } from './admin';

/**
 * `newGame(mode)` gives a test a fresh Game. After the test, every game's
 * browsers are checked for uncaught errors / console.error, then the host
 * account and its rooms are deleted from the test project.
 */
export const test = base.extend<{ newGame: (mode: GameMode) => Game }>({
  newGame: async ({ browser }, use) => {
    const games: Game[] = [];
    await use((mode) => {
      const g = new Game(browser, mode);
      games.push(g);
      return g;
    });
    try {
      for (const g of games) g.assertNoProblems();
    } finally {
      for (const g of games) await g.cleanup();
    }
  },
});

export { expect } from '@playwright/test';
