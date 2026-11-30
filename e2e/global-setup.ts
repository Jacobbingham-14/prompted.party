import { deflateSync } from 'node:zlib';
import { chromium, type FullConfig } from '@playwright/test';
import { admin, PLACEHOLDER_IMAGE_PATHS } from './support/admin';

// Solid-colour PNGs that stand in for AI images. Tests fake the
// generate-image edge function to return these, so no Replicate calls (and
// no cost) happen during e2e runs.
const COLOURS: [number, number, number][] = [
  [230, 80, 80],
  [80, 160, 230],
  [90, 200, 120],
  [240, 200, 60],
  [170, 100, 220],
  [60, 60, 60],
];

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function solidPng([r, g, b]: [number, number, number], size = 64): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(size).fill([r, g, b]).flat())]);
  const raw = Buffer.concat(Array(size).fill(row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export default async function globalSetup(config: FullConfig) {
  for (let i = 0; i < PLACEHOLDER_IMAGE_PATHS.length; i++) {
    const { error } = await admin.storage
      .from('game-images')
      .upload(PLACEHOLDER_IMAGE_PATHS[i], solidPng(COLOURS[i]), { contentType: 'image/png', upsert: true });
    if (error) throw error;
  }

  // Leftovers from a crashed earlier run.
  const { data } = await admin.auth.admin.listUsers({ perPage: 1000 });
  for (const user of data?.users ?? []) {
    if (user.email?.startsWith('e2e-host-')) {
      await admin.from('rooms').delete().eq('host_id', user.id);
      await admin.auth.admin.deleteUser(user.id);
    }
  }

  // Warm up the dev server: Vite compiles each page on first load, which can
  // take longer than the 10s step budget and fail whichever test runs first.
  const baseURL = config.projects[0]?.use?.baseURL;
  if (baseURL) {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    for (const path of ['/', '/join', '/play', '/auth']) {
      await page.goto(baseURL + path, { waitUntil: 'networkidle' }).catch(() => {});
    }
    await browser.close();
  }
}
