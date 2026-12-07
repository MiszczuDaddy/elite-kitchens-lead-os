'use strict';
// The read-only business overview page (docs/BUSINESS_OVERVIEW.md), in a real browser. The page's own script is real; only Firebase is
// replaced by a small stand-in (signed in or out, and what the function answers), so this needs no emulator:
//   NODE_PATH=/opt/node22/lib/node_modules node test-ui/business-overview.e2e.js
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const PUBLIC = path.join(__dirname, '..', 'public');
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
let step = 0;
const ok = (m) => console.log(`ok ${++step} ${m}`);

const ANSWER = {
  asOf: '2026-12-07T10:00:00.000Z', limit: 80,
  leads: [
    { customer: 'Fiona Byrne', stage: 'quoted', lastReplyAt: '2026-12-05T09:00:00.000Z', updatedAt: null, project: 'Full kitchen renovation', area: 'Swords',
      budget: '€15,000–€20,000', lastWhatsAppFrom: 'customer', consultation: 'waiting to be booked',
      latestQuote: { ref: 'EK-0121', status: 'sent', totalInclVat: 17000, sentAt: '2026-12-01T10:00:00.000Z' }, nextVisit: { type: 'Consultation', start: '2026-12-10T09:00:00.000Z' } },
    { customer: '<img src=x onerror="window.__xss=1">', stage: 'inbox', lastReplyAt: null, updatedAt: null, project: null, area: null, budget: null,
      lastWhatsAppFrom: 'you', consultation: null, latestQuote: null, nextVisit: null },
  ],
  quotes: [{ customer: 'Fiona Byrne', ref: 'EK-0121', status: 'sent', totalInclVat: 17000, sentAt: '2026-12-01T10:00:00.000Z' }],
  bookings: [{ customer: 'Fiona Byrne', start: '2026-12-10T09:00:00.000Z', end: null }],
  truncated: { leads: false, quotes: false, bookings: false },
};

// The stand-in for the Firebase SDK, installed before the page's own script runs. window.__mode: 'out' | 'in' | 'denied' | 'broken'.
const STAND_IN = () => {
  let listener = null, user = null;
  const calls = { function: 0, signIn: 0, signOut: 0 };
  window.__calls = calls;
  const auth = {
    get currentUser() { return user; },
    onAuthStateChanged(cb) { listener = cb; setTimeout(() => cb(user), 0); return () => {}; },
    setPersistence: async () => {},
    signInWithPopup: async () => { calls.signIn++; user = { uid: 'viewer' }; listener(user); },
    signOut: async () => { calls.signOut++; user = null; listener(null); },
  };
  const app = {
    auth: () => auth,
    functions: (region) => ({ httpsCallable: (name) => async () => {
      calls.function++; calls.name = name; calls.region = region;
      const mode = window.__mode;
      if (mode === 'denied') { const e = new Error('denied'); e.code = 'functions/permission-denied'; throw e; }
      if (mode === 'broken') throw new Error('boom');
      return { data: window.__answer };
    } }),
  };
  window.firebase = Object.assign({}, { app: () => ({ options: {} }), initializeApp: () => app });
  window.firebase.auth = { Auth: { Persistence: { LOCAL: 'local' } }, GoogleAuthProvider: function GoogleAuthProvider() {} };
  window.__signedIn = () => { user = { uid: 'viewer' }; listener && listener(user); };
};

(async () => {
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url.startsWith('/__/firebase/')) { res.setHeader('Content-Type', 'text/javascript'); return res.end(''); }
    const file = path.join(PUBLIC, url === '/' ? 'index.html' : url);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) { res.statusCode = 404; return res.end('not found'); }
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'text/html');
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  const open = async (mode, viewport = { width: 1280, height: 900 }) => {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.addInitScript(STAND_IN);
    await page.addInitScript(({ m, a }) => { window.__mode = m; window.__answer = a; }, { m: mode, a: ANSWER });
    await page.goto(base + '/business-overview.html');
    return { page, ctx, errors };
  };
  try {
    // 1. signed out: only the sign-in button; nothing is requested
    {
      const { page, ctx, errors } = await open('out');
      await page.waitForFunction(() => /Sign in with the separate Google account/.test(document.getElementById('status').textContent));
      assert.equal(await page.locator('#sign-in').isVisible(), true);
      assert.equal(await page.locator('#refresh').isVisible(), false);
      assert.equal(await page.locator('#overview').isVisible(), false);
      assert.equal(await page.evaluate(() => window.__calls.function), 0, 'a signed-out visitor triggers no request');
      assert.deepEqual(errors, []);
      ok('signed out: only the Google sign-in button, no request is made');

      // 2. signing in loads the overview, from the right function and region
      await page.click('#sign-in');
      await page.waitForSelector('#overview:not([hidden])');
      const calls = await page.evaluate(() => window.__calls);
      assert.equal(calls.name, 'businessOverview'); assert.equal(calls.region, 'europe-west1'); assert.equal(calls.function, 1);
      const text = await page.locator('body').innerText();
      for (const want of ['Customers (most recent activity)', 'Fiona Byrne', 'Full kitchen renovation', 'Swords', '€15,000–€20,000', 'waiting to be booked',
        'EK-0121 · sent · €17,000.00', 'Consultation ·', 'Recent quotes', 'Upcoming bookings', 'Read at']) assert.ok(text.includes(want), 'missing: ' + want);
      assert.match(text, /Last WhatsApp from/);
      ok('signed in: customer summary, quotes and bookings are shown (newest quote and next visit joined to the customer)');

      // 3. a customer name is only ever text: no element is created from it
      assert.equal(await page.evaluate(() => window.__xss === undefined && !document.querySelector('#overview img')), true, 'a name is never run as markup');
      assert.ok((await page.locator('#overview').innerText()).includes('<img src=x onerror="window.__xss=1">'), 'the odd name is shown as plain text');
      ok('a customer name containing markup is shown as plain text and runs nothing');

      // 4. nothing sensitive is on the page: no phone-like numbers, no addresses, no message text
      assert.doesNotMatch(await page.locator('body').innerText(), /\b\d{9,}\b|\bEircode\b|@/);
      ok('no phone-like numbers or email addresses anywhere on the page');

      // 5. Refresh asks again; sign out hides everything
      await page.click('#refresh');
      await page.waitForFunction(() => window.__calls.function === 2);
      await page.click('#sign-out');
      await page.waitForSelector('#overview', { state: 'hidden' });
      assert.equal(await page.locator('#sign-in').isVisible(), true);
      assert.equal(await page.locator('#overview table').count(), 0, 'signing out removes the data from the page');
      ok('Refresh asks again; signing out removes the data from the page');
      await ctx.close();
    }
    // 6. a signed-in account that is not approved sees a plain message and no data
    {
      const { page, ctx } = await open('denied');
      await page.evaluate(() => window.__signedIn());
      await page.waitForFunction(() => /hasn’t been approved/.test(document.getElementById('status').textContent));
      assert.equal(await page.locator('#overview').isVisible(), false);
      assert.equal(await page.locator('#overview table').count(), 0);
      ok('an account that is not approved is told so, with no data');
      await ctx.close();
    }
    // 7. a failure says so and keeps nothing on screen
    {
      const { page, ctx } = await open('broken');
      await page.evaluate(() => window.__signedIn());
      await page.waitForFunction(() => /could not load the overview/.test(document.getElementById('status').textContent));
      assert.equal(await page.locator('#overview').isVisible(), false);
      assert.equal(await page.locator('#refresh').isEnabled(), true, 'Refresh can be pressed again');
      ok('a failed load says so, shows nothing, and Refresh still works');
      await ctx.close();
    }
    // 8. a phone: the page does not scroll sideways; wide tables scroll inside their own box
    {
      const { page, ctx } = await open('in', { width: 390, height: 844 });
      await page.evaluate(() => window.__signedIn());
      await page.waitForSelector('#overview:not([hidden])');
      const m = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, view: window.innerWidth,
        boxes: [...document.querySelectorAll('.scroll')].map((b) => b.scrollWidth > b.clientWidth) }));
      assert.ok(m.page <= m.view + 1, 'the page itself must not scroll sideways: ' + JSON.stringify(m));
      assert.ok(m.boxes[0], 'the wide customer table scrolls inside its own box');
      await page.screenshot({ path: path.join(SHOTS, 'business-overview-phone.png'), fullPage: false });
      ok('on a phone the page stays inside the screen and the wide table scrolls in its own box');
      await ctx.close();
    }
    {
      const { page, ctx } = await open('in');
      await page.evaluate(() => window.__signedIn());
      await page.waitForSelector('#overview:not([hidden])');
      await page.screenshot({ path: path.join(SHOTS, 'business-overview.png'), fullPage: true });
      await ctx.close();
    }
    console.log(`ALL ${step} CHECKS PASSED`);
  } finally { await browser.close(); server.close(); }
})().catch((e) => { console.error('FAILED:', e && e.stack || e); process.exit(1); });
