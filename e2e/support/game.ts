import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { PROJECT_REF } from './env';
import { createHost, deleteHost, getRoomByCode, placeholderImageUrl, type GameMode, type TestHost } from './admin';

/**
 * "Stuck screen" budget: every step in a game must reach the next expected
 * screen within this long, or the test fails as stuck.
 */
export const STEP_TIMEOUT = 10_000;

/**
 * Console errors the app is known to log during normal play and that are
 * not bugs. Keep this list short and explain each entry.
 */
const IGNORED_CONSOLE_ERRORS: RegExp[] = [
  // Chromium logs these for fonts/QR images blocked offline etc.; not app errors.
  /Failed to load resource: net::ERR_(ABORTED|BLOCKED_BY_CLIENT)/,
];

export interface Seat {
  name: string;
  context: BrowserContext;
  page: Page;
}

export interface Problem {
  who: string;
  kind: 'console.error' | 'pageerror';
  text: string;
}

/**
 * One game: a host browser plus N player browsers, each in its own browser
 * context (separate localStorage = separate player identity).
 */
export class Game {
  host!: Seat;
  players: Seat[] = [];
  code = '';
  roomId = '';
  problems: Problem[] = [];
  private testHost!: TestHost;
  private imageCounter = 0;

  constructor(
    private browser: Browser,
    public mode: GameMode,
  ) {}

  /** Starts watching a page for uncaught errors and console.error calls. */
  watch(who: string, page: Page) {
    page.on('pageerror', (err) => this.problems.push({ who, kind: 'pageerror', text: err.message }));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      if (IGNORED_CONSOLE_ERRORS.some((re) => re.test(text))) return;
      this.problems.push({ who, kind: 'console.error', text });
    });
  }

  /** Fakes the paid image generator with placeholder images in the test bucket. */
  private async fakeImageGeneration(context: BrowserContext) {
    await context.route('**/functions/v1/generate-image', async (route) => {
      if (route.request().method() === 'OPTIONS') {
        return route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-headers': '*',
            'access-control-allow-methods': 'POST, OPTIONS',
          },
        });
      }
      // Mirror the real function's input validation (generate-image/index.ts).
      const body = route.request().postDataJSON() ?? {};
      if (typeof body.prompt !== 'string' || !body.prompt || body.prompt.length > 500) {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify({ error: 'Prompt must be 1-500 characters' }),
        });
      }
      const url = placeholderImageUrl(this.imageCounter++);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ output: url, remaining: 999 }),
      });
    });
  }

  async newSeat(name: string, init?: (context: BrowserContext) => Promise<void>): Promise<Seat> {
    const context = await this.browser.newContext();
    await this.fakeImageGeneration(context);
    if (init) await init(context);
    const page = await context.newPage();
    this.watch(name, page);
    return { name, context, page };
  }

  /** Creates a signed-in host, opens the mode picker and creates a room. */
  async createRoom(
    modes: GameMode[] = ['judge', 'voting'],
    hostInit?: (context: BrowserContext) => Promise<void>,
  ) {
    this.testHost = await createHost(modes);
    const session = this.testHost.session;
    this.host = await this.newSeat('HOST', async (context) => {
      if (hostInit) await hostInit(context);
      await context.addInitScript(
        ({ key, value }) => {
          if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
        },
        { key: `sb-${PROJECT_REF}-auth-token`, value: JSON.stringify(session) },
      );
    });

    const page = this.host.page;
    await page.goto('/?mode=host');
    const title = { judge: 'Judge Mode', voting: 'Voting Mode', forgery: 'Forgery Mode', duel: 'Prompt Duel' }[this.mode];
    await page.getByText(title, { exact: true }).click();
    await page.getByRole('button', { name: /^Create .* Game$/ }).click();
    await page.waitForURL('**/play?mode=host', { timeout: STEP_TIMEOUT });

    const codeEl = page.locator('[aria-label^="Room code "]').first();
    await expect(codeEl).toBeVisible({ timeout: STEP_TIMEOUT });
    this.code = (await codeEl.getAttribute('aria-label'))!.replace('Room code ', '').trim();
    this.roomId = (await getRoomByCode(this.code)).id;
  }

  /** A player joins through the /join page in their own browser. */
  async join(name: string): Promise<Seat> {
    const seat = await this.newSeat(name);
    await seat.page.goto(`/join?code=${this.code}`);
    await seat.page.getByPlaceholder('e.g. Vincent van No').fill(name);
    await seat.page.getByRole('button', { name: /Enter the gallery/ }).click();
    await seat.page.waitForURL('**/play', { timeout: STEP_TIMEOUT });
    this.players.push(seat);
    // Host lobby shows the new artist.
    await expect(this.host.page.getByText(name, { exact: true }).first()).toBeVisible({ timeout: STEP_TIMEOUT });
    return seat;
  }

  seat(name: string): Seat {
    const s = this.players.find((p) => p.name === name);
    if (!s) throw new Error(`No player named ${name}`);
    return s;
  }

  /** Player generates a (fake) image for their prompt and submits it. */
  async submitImage(seat: Seat, prompt = 'a cat wearing a tiny hat') {
    // The assigned prompt opens in a dialog first.
    const accept = seat.page.getByRole('button', { name: 'Accept the commission' });
    await expect(accept).toBeVisible({ timeout: STEP_TIMEOUT });
    await accept.click();
    const box = seat.page.getByPlaceholder('Describe what you want to create...');
    await expect(box).toBeVisible({ timeout: STEP_TIMEOUT });
    await box.fill(prompt);
    await box.press('Enter');
    const submit = seat.page.getByRole('button', { name: 'Submit', exact: true }).last();
    await expect(submit).toBeVisible({ timeout: STEP_TIMEOUT });
    await submit.click();
  }

  /** Fails the test if any browser logged an uncaught error or console.error. */
  assertNoProblems() {
    expect(this.problems, `Browser errors:\n${this.problems.map((p) => `[${p.who}] ${p.kind}: ${p.text}`).join('\n')}`)
      .toEqual([]);
  }

  async cleanup() {
    for (const s of [this.host, ...this.players]) await s?.context.close().catch(() => {});
    if (this.testHost) await deleteHost(this.testHost).catch(() => {});
  }
}
