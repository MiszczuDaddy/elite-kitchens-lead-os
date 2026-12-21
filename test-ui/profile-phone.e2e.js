'use strict';
// The customer profile's phone number has a Copy button and a Call link beside it (the owner, 21 Dec 2026). Real page, real emulators; a phone-size run checks tap targets and layout.
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const { chromium } = require('playwright');
const fnRequire = require('module').createRequire(path.join(__dirname, '..', 'functions', 'package.json'));
const { initializeApp } = fnRequire('firebase-admin/app');
const { getAuth } = fnRequire('firebase-admin/auth');
const { getFirestore, Timestamp } = fnRequire('firebase-admin/firestore');
const ROOT = path.join(__dirname, '..');
const SHOTS = process.env.SHOTS_DIR || path.join(__dirname, 'shots'); fs.mkdirSync(SHOTS, { recursive: true });
let n = 0; const ok = (m) => console.log(`  PASS ${++n}. ${m}`);
const cfgJs = `firebase.initializeApp({apiKey:'fake',projectId:'demo-leados',authDomain:'localhost',storageBucket:'demo-leados.firebasestorage.app'});
firebase.auth().useEmulator('http://127.0.0.1:9099',{disableWarnings:true});
firebase.firestore().useEmulator('127.0.0.1',8085);
firebase.app().functions('europe-west1').useEmulator('127.0.0.1',5001);
firebase.storage().useEmulator('127.0.0.1',9199);`;
const web = http.createServer((req, res) => {
  const u = req.url.split('?')[0]; let f;
  if (u === '/__/firebase/init.js') { res.setHeader('content-type', 'text/javascript'); return res.end(cfgJs); }
  const m = /^\/__\/firebase\/[\d.]+\/(.+)$/.exec(u);
  f = m ? path.join(ROOT, 'node_modules/firebase', m[1]) : path.join(ROOT, 'public', u === '/' ? 'index.html' : u);
  fs.readFile(f, (e, d) => { if (e) { res.statusCode = 404; return res.end('nf'); }
    res.setHeader('content-type', { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' }[path.extname(f)] || 'application/octet-stream'); res.end(d); });
}).listen(5056);
const DAY = 86400000, ago = (d) => Timestamp.fromMillis(Date.now() - d * DAY);
const A = '353857393860', B = '353860456566';

(async () => {
  initializeApp({ projectId: 'demo-leados' });
  const db = getFirestore();
  for (const [id, name] of [[A, 'F Mir'], [B, 'Anne O Mahony']]) {
    await db.doc('conversations/' + id).set({ phone: id, name, createdAt: ago(5), updatedAt: ago(1), lastMessage: 'Hi', unreadCount: 0 });
    await db.doc('contacts/' + id).set({ phone: id, name, createdAt: ago(5) });
  }
  const u = await getAuth().createUser({ email: 'staff@test.dev', emailVerified: true });
  const token = await getAuth().createCustomToken(u.uid);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' });
  try {
    console.log('PROFILE PHONE E2E: real page + emulators');
    // ---- desktop ----
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:5056' });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.goto('http://127.0.0.1:5056/');
    await page.evaluate((t) => firebase.auth().signInWithCustomToken(t), token);
    await page.waitForSelector('#app:not([hidden])'); await page.evaluate(() => { if (location.hash === '#today') location.hash = ''; });
    await page.locator(`.conv[data-phone="${A}"]`).click(); await page.waitForSelector('#details:not([hidden])');
    await page.waitForFunction(() => document.getElementById('d-phone').textContent.trim() !== '');
    assert.equal((await page.innerText('#d-phone')).replace(/\s/g, ''), '+353857393860');
    assert.equal(await page.locator('#d-phone-copy').isVisible(), true); assert.equal(await page.locator('#d-phone-call').isVisible(), true);
    assert.equal((await page.innerText('#d-phone-copy')).trim(), 'Copy'); assert.equal((await page.innerText('#d-phone-call')).trim(), 'Call');
    ok('the profile shows the number with a Copy button and a Call link beside it');

    assert.equal(await page.getAttribute('#d-phone-call', 'href'), 'tel:+353857393860');
    ok('Call is a tel: link with the full international number (+353857393860), so a phone opens its dialler');

    await page.click('#d-phone-copy');
    await page.waitForFunction(() => document.getElementById('d-phone-copy').textContent === 'Copied');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '+353857393860');
    ok('Copy puts +353857393860 on the clipboard and the button says Copied');
    await page.waitForFunction(() => document.getElementById('d-phone-copy').textContent === 'Copy', null, { timeout: 5000 });
    ok('the button goes back to Copy by itself');

    // the older copy path (no clipboard API) still works
    await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('blocked')) }, configurable: true }); });
    await page.evaluate(() => navigator.clipboard.writeText && 0);
    await page.evaluate(() => { window.__exec = []; const o = document.execCommand.bind(document); document.execCommand = (c) => { window.__exec.push(c); return o(c); }; });
    await page.click('#d-phone-copy');
    await page.waitForFunction(() => document.getElementById('d-phone-copy').textContent === 'Copied' || document.getElementById('d-phone-copy').textContent === 'Not copied');
    assert.equal(await page.evaluate(() => window.__exec.includes('copy')), true, 'it fell back to the older way');
    ok('if the clipboard is blocked, Copy falls back to the older way instead of doing nothing');

    // another customer: the link follows the customer, and nothing is left over from the first
    await page.locator(`.conv[data-phone="${B}"]`).click();
    await page.waitForFunction((p) => document.getElementById('d-phone-call').getAttribute('href') === p, 'tel:+353860456566');
    assert.equal((await page.innerText('#d-phone')).replace(/\s/g, ''), '+353860456566');
    ok('opening another customer changes the number and the Call link with it');
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    await page.screenshot({ path: path.join(SHOTS, 'profile-phone-desktop.png') });
    await ctx.close();

    // ---- phone ----
    const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await mctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:5056' });
    const mp = await mctx.newPage();
    await mp.goto('http://127.0.0.1:5056/');
    await mp.evaluate((t) => firebase.auth().signInWithCustomToken(t), token);
    await mp.waitForSelector('#app:not([hidden])'); await mp.evaluate(() => { if (location.hash === '#today') location.hash = ''; });
    await mp.waitForSelector('.conv'); await mp.locator(`.conv[data-phone="${A}"]`).tap();
    await mp.waitForSelector('#thread:not([hidden])'); await mp.tap('#details-btn'); await mp.waitForSelector('#details:not([hidden])');
    await mp.waitForFunction(() => document.getElementById('d-phone').textContent.trim() !== '');
    const m = await mp.evaluate(() => { const r = (id) => document.getElementById(id).getBoundingClientRect();
      return { copy: r('d-phone-copy'), call: r('d-phone-call'), num: r('d-phone'), doc: document.documentElement.scrollWidth, vw: window.innerWidth }; });
    assert.ok(m.copy.height >= 44 && m.call.height >= 44, 'tap targets are at least 44px tall: ' + JSON.stringify([m.copy.height, m.call.height]));
    assert.ok(m.copy.width >= 44 && m.call.width >= 44);
    assert.ok(Math.abs((m.copy.top + m.copy.height / 2) - (m.num.top + m.num.height / 2)) < 30, 'the buttons sit on the same line as the number');
    assert.ok(m.doc <= m.vw + 1, 'no sideways scrolling'); assert.ok(m.call.right <= m.vw && m.copy.left >= m.num.right - 1, 'nothing runs off the screen or over the number');
    await mp.tap('#d-phone-copy'); await mp.waitForFunction(() => document.getElementById('d-phone-copy').textContent === 'Copied');
    assert.equal(await mp.evaluate(() => navigator.clipboard.readText()), '+353857393860');
    await mp.screenshot({ path: path.join(SHOTS, 'profile-phone-mobile.png') });
    ok('on a phone: both buttons are 44px tall, on the same line as the number, nothing overflows, and Copy works by touch');
    await mctx.close();
    console.log(`ALL ${n} CHECKS PASSED`);
  } finally { await browser.close(); web.close(); }
})().catch((e) => { console.error('FAILED:', e && e.stack || e); process.exit(1); });
