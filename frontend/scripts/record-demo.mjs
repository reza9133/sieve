#!/usr/bin/env node
/**
 * Records the in-site demo video from the real, built site running on its sample data.
 *
 *   npm run build
 *   CHROME_PATH=/path/to/chrome-or-chromium npm run demo:record
 *   npm run build            # again, so the new files in public/demo/ are copied into dist/
 *
 * Output (public/demo/): sieve-demo.mp4, sieve-demo-poster.jpg, sieve-demo.vtt, chapters.json.
 * Needs: a Chrome/Chromium binary (CHROME_PATH), ffmpeg with libx264 on PATH, and a built dist/.
 * Nothing leaves your machine: the site runs on `?sample=1` data and a stub wallet that refuses
 * to sign, so no request reaches Studionet and no transaction is sent.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(root, 'public', 'demo');
const PORT = Number(process.env.DEMO_PORT ?? 4179);
const BASE = process.env.BASE_URL ?? `http://localhost:${PORT}`;
const W = 1280;
const H = 720;
const FUNDER_POOL = '0x5a1e5000000000000000000000000000000000a1';
const FUNDER_SUSPECT = '0x5a1e5000000000000000000000000000000000a3';
const BIDDER = '0xb1d0000000000000000000000000000000000005'; // "cedar" in the sample data
const CHAIN_ID_HEX = '0xf22f'; // Studionet (61999)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (message) => {
  console.error(`record-demo: ${message}`);
  process.exit(1);
};

const chromePath =
  process.env.CHROME_PATH ??
  ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
if (!chromePath) fail('set CHROME_PATH to a Chrome or Chromium binary.');
if (spawnSync('ffmpeg', ['-version']).status !== 0) fail('ffmpeg is not on PATH.');
if (!process.env.BASE_URL && !existsSync(join(root, 'dist', 'index.html'))) fail('run `npm run build` first.');

/* ---------------------------------------------------------------------------- server */
let server;
if (!process.env.BASE_URL) {
  server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: root, stdio: 'ignore', detached: false });
  for (let i = 0; i < 40; i += 1) {
    try {
      if ((await fetch(BASE)).ok) break;
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
}

/* ---------------------------------------------------------------------------- browser */
const extraArgs = process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(' ') : [];
const browser = await puppeteer.launch({
  executablePath: chromePath,
  headless: 'shell',
  defaultViewport: { width: W, height: H, deviceScaleFactor: 1 },
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--force-color-profile=srgb', ...extraArgs],
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.warn('page error:', e.message));

// A stub EIP-6963 wallet: connects, reports Studionet, and refuses to sign anything.
await page.evaluateOnNewDocument(
  (account, chainId) => {
    const provider = {
      request: async ({ method }) => {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
        if (method === 'eth_chainId') return chainId;
        if (method === 'wallet_requestPermissions' || method === 'wallet_switchEthereumChain' || method === 'wallet_revokePermissions') return null;
        const error = new Error('Demo wallet: this recording never signs.');
        error.code = 4001;
        throw error;
      },
      on() {},
      removeListener() {},
    };
    const icon =
      'data:image/svg+xml;base64,' +
      btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#5b3fd6"/><circle cx="16" cy="16" r="6" fill="#fff"/></svg>');
    const detail = Object.freeze({ info: { uuid: 'demo-wallet', name: 'Demo wallet', icon, rdns: 'org.sieve.demo' }, provider });
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
    window.addEventListener('eip6963:requestProvider', announce);
    announce();

    // Caption bar and a visible cursor, drawn into the page so they are part of the recording.
    const install = () => {
      if (document.getElementById('demo-caption')) return;
      const style = document.createElement('style');
      style.textContent = `
        #demo-caption{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483647;max-width:min(1040px,92vw);
          padding:12px 22px;border-radius:14px;background:rgba(8,11,22,.9);color:#fff;font:600 19px/1.35 "Instrument Sans Variable",system-ui,sans-serif;
          text-align:center;box-shadow:0 10px 40px rgba(0,0,0,.35);transition:opacity .25s;pointer-events:none}
        #demo-cursor{position:fixed;z-index:2147483647;width:22px;height:22px;margin:-4px 0 0 -4px;border-radius:50%;pointer-events:none;
          background:rgba(91,63,214,.35);border:2px solid #5b3fd6;transition:transform .08s}
        #demo-cursor.down{transform:scale(.7);background:rgba(91,63,214,.7)}`;
      document.head.appendChild(style);
      const cap = document.createElement('div');
      cap.id = 'demo-caption';
      cap.style.opacity = '0';
      const cur = document.createElement('div');
      cur.id = 'demo-cursor';
      cur.style.left = '-50px';
      document.body.append(cap, cur);
      window.addEventListener('mousemove', (e) => {
        cur.style.left = `${e.clientX}px`;
        cur.style.top = `${e.clientY}px`;
      });
      window.addEventListener('mousedown', () => cur.classList.add('down'));
      window.addEventListener('mouseup', () => cur.classList.remove('down'));
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
    else install();
  },
  BIDDER,
  CHAIN_ID_HEX,
);

/* ------------------------------------------------------------------- frame capture (CDP) */
const frames = [];
const cdp = await page.createCDPSession();
cdp.on('Page.screencastFrame', async ({ data, sessionId }) => {
  frames.push({ at: Date.now(), data });
  try {
    await cdp.send('Page.screencastFrameAck', { sessionId });
  } catch {
    /* session closing */
  }
});

/* ---------------------------------------------------------------------------- helpers */
const chapters = [];
let t0 = 0;
async function caption(text) {
  await page.evaluate((t) => {
    const el = document.getElementById('demo-caption');
    if (!el) return;
    el.textContent = t;
    el.style.opacity = t ? '1' : '0';
  }, text);
}
async function chapter(id, title, text) {
  chapters.push({ id, start: Math.max(0, (Date.now() - t0) / 1000), title, caption: text });
  await caption(text);
}
async function find(selector, text) {
  const handle = await page.evaluateHandle(
    (sel, wanted) => {
      const norm = (s) => s.replace(/\s+/g, ' ').trim().toLowerCase();
      return [...document.querySelectorAll(sel)].find((el) => norm(el.textContent ?? '').includes(wanted.toLowerCase())) ?? null;
    },
    selector,
    text,
  );
  const el = handle.asElement();
  if (!el) throw new Error(`not found: ${selector} containing "${text}"`);
  return el;
}
async function moveTo(el) {
  await el.evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await sleep(150);
  const box = await el.boundingBox();
  if (!box) throw new Error('element has no box');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
}
async function click(text, selector = 'a,button,[role="tab"],summary,label') {
  const el = await find(selector, text);
  await moveTo(el);
  await sleep(250);
  await page.mouse.down();
  await sleep(70);
  await page.mouse.up();
  await sleep(700);
}
async function type(label, value, card) {
  // `card` is the heading of the tool card to search in, because several cards share labels.
  const handle = await page.evaluateHandle(
    (wanted, heading) => {
      const scope = heading
        ? [...document.querySelectorAll('section')].find((sec) => (sec.querySelector('h2')?.textContent ?? '').trim().toLowerCase() === heading.toLowerCase()) ?? document
        : document;
      const labelEl = [...scope.querySelectorAll('label')].find((l) => (l.textContent ?? '').trim().toLowerCase().startsWith(wanted.toLowerCase()));
      return labelEl ? document.getElementById(labelEl.htmlFor) ?? labelEl.querySelector('input') : null;
    },
    label,
    card ?? '',
  );
  const el = handle.asElement();
  if (!el) throw new Error(`no input labelled "${label}"${card ? ` in "${card}"` : ''}`);
  await moveTo(el);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.type(value, { delay: 24 });
  await sleep(250);
}
async function scrollTo(y, ms = 1400) {
  await page.evaluate((top) => window.scrollTo({ top, behavior: 'smooth' }), y);
  await sleep(ms);
}
async function goto(path) {
  await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
  await sleep(1400);
}
async function hold(ms) {
  await sleep(Math.round(ms * 0.62));
}

/* ------------------------------------------------------------------------------ script */
// Each chapter first navigates, then sets its caption, so the words always match what is on screen.
await page.goto(`${BASE}/?sample=1`, { waitUntil: 'load' });
await sleep(2500); // let the 3D hero settle before the first frame
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 72, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
await sleep(400);
t0 = Date.now();

await chapter('intro', 'Sealed bids in, the lowest compliant price out', 'Sieve runs sealed-bid reverse auctions on GenLayer. This is v0.2.0, shown on sample data.');
await hold(5200);
await scrollTo(760);
await chapter('new', 'What is new in v0.2.0', 'A public tender index, on-chain track records, amendable sealed bids and fences a proposal cannot forge.');
await hold(5600);
await scrollTo(0, 900);

await click('Find a tender', 'nav a');
await chapter('index', 'Browse every tender on chain', 'Every tender on the contract is listed, newest first. No funder address needed.');
await hold(3200);
await click('Finalized', 'button');
await hold(1800);
await click('All', 'button[aria-pressed]');
await hold(1000);

await click('Community pool roof renovation', 'a');
await chapter('finalized', 'Read a finalized tender', 'One read loads the tender, all six bids and the ranking. The funder’s record sits right below.');
await hold(3000);
await scrollTo(620, 1400);
await hold(2400);

await click('Bids', '[role="tab"]');
await chapter('bids', 'Sealed bids, screened by validators', 'Each bid is screened against the committed requirements. An instruction hidden in a proposal is flagged and ignored.');
await hold(1800);
await scrollTo(430, 1200);
await hold(2800);
await scrollTo(900, 1200);
await hold(3000);

await scrollTo(0, 600);
await click('Ranking', '[role="tab"]');
await chapter('settlement', 'Deterministic settlement', 'The lowest compliant price wins. Unrevealed and disqualified bonds go to the funder. Nothing else decides.');
await hold(2600);
await click('Settlement', '[role="tab"]');
await hold(3600);

await click('Find a tender', 'nav a');
await hold(900);
await click('Canteen supplies, one year', 'a');
await hold(1200);
await scrollTo(1100, 1400);
await chapter('record', 'A funder’s track record', 'The contract counts it: three of this funder’s four sealed bids were never revealed, the footprint of slot crowding.');
await hold(6200);

await click('Find a tender', 'nav a');
await hold(900);
await click('Footbridge repainting, east canal', 'a');
await hold(1200);
await click('Bids', '[role="tab"]');
await chapter('sealed', 'Prices stay sealed until the reveal', 'This tender is still taking bids. Prices are hidden, and one bidder amended its commitment before the deadline.');
await hold(4600);

await scrollTo(0, 600);
await click('Connect wallet', 'button');
await chapter('connect', 'Connect a wallet', 'Connecting is optional for reading. A bidder who sealed a bid gets an Amend action.');
await hold(1700);
await click('Demo wallet', 'button');
await hold(1500);
await page.keyboard.press('Escape');
await hold(600);
await scrollTo(380, 1100);
await hold(2600);

await click('Amend my bid', 'a');
await chapter('amend', 'Amend a sealed bid', 'Mistyped a URL or hash? Replace the commitment before bidding closes. The slot and the bond stay.');
await hold(2000);
await type('Your price', '26');
await type('Proposal URL', 'https://example.org/bids/bridge-paint/cedar-fixed.md');
await type('Proposal SHA-256', `0x${'4b'.repeat(32)}`);
await hold(1400);
await scrollTo(800, 1200);
await hold(3800);
await scrollTo(1500, 1200);
await hold(3400);

await click('Tools', 'nav a');
await hold(1000);
const fenceCard = await find('h2', 'Prompt fence tag');
await moveTo(fenceCard);
await chapter('fence', 'Fences a proposal cannot forge', 'Validators see each document inside a fence tagged with a hash of the documents themselves. A document cannot contain its own hash.');
await type('Requirements SHA-256', `0x${'11'.repeat(32)}`, 'Prompt fence tag');
await type('Proposal SHA-256', `0x${'22'.repeat(32)}`, 'Prompt fence tag');
await hold(4400);

const lookupCard = await find('h2', 'Track record lookup');
await moveTo(lookupCard);
await chapter('lookup', 'Look up any address', 'Paste an address to see what the contract has counted for it, as a funder and as a bidder.');
await type('Address', FUNDER_SUSPECT, 'Track record lookup');
await click('Look up', 'button[type="submit"]');
await hold(4600);

await click('Contract', 'nav a');
await hold(1200);
await scrollTo(520, 1300);
await chapter('contract', 'Version, features and source hash', 'The contract advertises its version and features, and the page shows the SHA-256 of the source to compare.');
await hold(4200);

await click('Sieve', 'header a[aria-label="Sieve home"]');
await chapter('outro', 'Sieve v0.2.0', 'Tender index. Track records. Amendable bids. Unforgeable fences. Tested end to end on GenLayer Studionet.');
await hold(5200);
await caption('');
await sleep(500);
const endAt = Date.now();

await cdp.send('Page.stopScreencast');
await browser.close();
server?.kill();

/* ----------------------------------------------------------------------------- encode */
if (frames.length < 20) fail(`only ${frames.length} frames were captured.`);
mkdirSync(OUT, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'sieve-demo-'));
const list = [];
frames.forEach((frame, i) => {
  const name = join(work, `${String(i).padStart(6, '0')}.jpg`);
  writeFileSync(name, Buffer.from(frame.data, 'base64'));
  const next = frames[i + 1]?.at ?? endAt;
  list.push(`file '${name}'`, `duration ${Math.max(0.02, (next - frame.at) / 1000).toFixed(3)}`);
});
list.push(`file '${join(work, `${String(frames.length - 1).padStart(6, '0')}.jpg`)}'`);
writeFileSync(join(work, 'frames.txt'), list.join('\n'));

const mp4 = join(OUT, 'sieve-demo.mp4');
const encode = spawnSync(
  'ffmpeg',
  ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(work, 'frames.txt'), '-vf', 'fps=24,scale=1280:720,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '28', '-movflags', '+faststart', '-an', mp4],
  { stdio: 'inherit' },
);
if (encode.status !== 0) fail('ffmpeg failed.');
const posterIndex = frames.findIndex((f) => f.at - t0 > 1500) || 0;
writeFileSync(join(OUT, 'sieve-demo-poster.jpg'), Buffer.from(frames[Math.max(0, posterIndex)].data, 'base64'));

const duration = (endAt - t0) / 1000;
writeFileSync(join(OUT, 'chapters.json'), `${JSON.stringify({ duration: Number(duration.toFixed(2)), chapters: chapters.map((c) => ({ ...c, start: Number(c.start.toFixed(2)) })) }, null, 2)}\n`);
const stamp = (s) => {
  const ms = Math.round(s * 1000);
  const pad = (n, l = 2) => String(n).padStart(l, '0');
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
};
const vtt = ['WEBVTT', ''];
chapters.forEach((c, i) => {
  vtt.push(`${stamp(c.start)} --> ${stamp(chapters[i + 1]?.start ?? duration)}`, c.caption, '');
});
writeFileSync(join(OUT, 'sieve-demo.vtt'), vtt.join('\n'));
rmSync(work, { recursive: true, force: true });
console.log(`recorded ${frames.length} frames, ${duration.toFixed(1)} s, ${chapters.length} chapters -> ${OUT}`);
