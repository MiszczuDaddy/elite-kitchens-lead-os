'use strict';
// Elite Kitchens Lead OS: inbox UI (Phase 2, milestone 1).
// Reads Firestore directly (staff-only rules); every write and every WhatsApp call goes through Cloud Functions.

const $ = (id) => document.getElementById(id);
const auth = firebase.auth();
const db = firebase.firestore();
const fns = firebase.app().functions('europe-west1');
const call = (name) => fns.httpsCallable(name);

const TZ = 'Europe/Dublin';
const INBOX_STATUSES = { inbox: 'New lead', booked: 'Booked', quoted: 'Quoted', won: 'Won', closed: 'Closed' };
const inboxStatus = (c) => Object.hasOwn(INBOX_STATUSES, c.inboxStatus) ? c.inboxStatus : 'inbox';
const filterLabel = (f) => (f === 'noreply' ? 'No reply' : INBOX_STATUSES[f]);       // the status tabs, plus "No reply" (leads who never wrote back: not a stage, so it is not in INBOX_STATUSES)
const statusRequests = new Map();
const statusErrors = new Map();

const S = {
  convs: [],            // conversation docs {id, ...data}
  selected: null,       // selected conversation id (phone digits)
  msgs: [],             // messages of the selected conversation
  query: '',
  statusFilter: 'inbox',
  pending: [],          // messages being sent (optimistic)
  snapSeq: 0,
  markingRead: new Set(),
  unsubList: null,
  unsubMsgs: null,
  unsubContact: null,
  contact: null,        // contacts/{phone} of the selected conversation
  dirty: false,         // unsaved edits in the details form
  listLoaded: false,
  live: [],             // the live list: the 300 newest conversations (S.convs is this, plus the one open customer if they are older)
  extra: null, unsubExtra: null,   // an older customer opened from the search, watched on their own while open
  dirState: 'idle', dirItems: [], dirMap: null, dirAt: 0, dirTotal: 0, dirTruncated: false, dirError: '',   // every customer, fetched once when first needed (the All tab, or the first word typed)
  shownCount: 100,      // how many rows of the All tab / a search are drawn (Show more adds 100)
  attach: null,         // file chosen to send: { file, kind, mime, url }
};

// ---------- helpers ----------
const ms = (ts) => (ts && typeof ts.toMillis === 'function' ? ts.toMillis() : null);
const errText = (e) => (e && e.message) || String(e);
const digits = (s) => String(s || '').replace(/\D/g, '');

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function formatPhone(d) {
  d = digits(d);
  if (d.startsWith('353') && d.length >= 11) return `+353 ${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8)}`;
  return d ? '+' + d : '';
}

// Irish national format (089 123 4567) -> 353891234567; anything else just keeps its digits.
function normalizePhoneInput(raw) {
  let d = digits(raw);
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = '353' + d.slice(1);
  return d;
}

const displayName = (c) => c.name || formatPhone(c.id);
function initials(c) {
  const n = (c.name || '').trim();
  if (n) {
    const p = n.split(/\s+/);
    return ((p[0][0] || '') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
  }
  return digits(c.id).slice(-2);
}

const isUnread = (c) => {
  if (typeof c.unreadCount === 'number') return c.unreadCount > 0;    // maintained by the server once a conversation has new activity
  const inb = ms(c.lastInboundAt);
  if (!inb) return false;
  const read = ms(c.lastReadAt);
  return !read || inb > read;
};
const windowOpen = (c) => WindowState.isOpen(c, Date.now());      // the 24-hour rule is shared with the server (window-state.js)

const dayKey = (d) => d.toLocaleDateString('en-CA', { timeZone: TZ });
const hhmm = (d) => d.toLocaleTimeString('en-IE', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ });

function listTime(t) {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  if (dayKey(d) === dayKey(now)) return hhmm(d);
  const y = new Date(now.getTime() - 86400000);
  if (dayKey(d) === dayKey(y)) return 'Yesterday';
  if (now - d < 6 * 86400000) return d.toLocaleDateString('en-IE', { weekday: 'short', timeZone: TZ });
  return d.toLocaleDateString('en-IE', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: TZ });
}

function dayLabel(d) {
  const now = new Date();
  if (dayKey(d) === dayKey(now)) return 'Today';
  if (dayKey(d) === dayKey(new Date(now.getTime() - 86400000))) return 'Yesterday';
  const sameYear = d.toLocaleDateString('en-IE', { year: 'numeric', timeZone: TZ }) === now.toLocaleDateString('en-IE', { year: 'numeric', timeZone: TZ });
  return d.toLocaleDateString('en-IE', { weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), timeZone: TZ });
}

const PLACEHOLDERS = { '[image]': '📷 Photo', '[document]': '📄 Document', '[video]': '🎥 Video', '[audio]': '🎤 Voice message', '[sticker]': 'Sticker' };
const TYPE_ICON = { image: '📷 ', video: '🎥 ', audio: '🎤 ', document: '📄 ' };
function previewOf(c) {
  if (c.lastEmailAt && ms(c.lastEmailAt) >= ms(c.updatedAt)) return '\u2709 ' + (c.lastEmailDir === 'out' ? 'You: ' : '') + (c.lastEmailSubject || 'Email');          // the newest thing in this chat is an email
  let t = String(c.lastMessage || '').replace(/^\[template:[^\]]*\]\s*/, '');
  if (PLACEHOLDERS[t]) t = PLACEHOLDERS[t];
  else if (TYPE_ICON[c.lastMessageType]) t = TYPE_ICON[c.lastMessageType] + t;
  return (c.lastMessageDirection === 'out' && t ? 'You: ' : '') + t;
}

const MEDIA_LABEL = { image: ['📷', 'Photo'], document: ['📄', 'Document'], video: ['🎥', 'Video'], audio: ['🎤', 'Voice message'], sticker: ['🙂', 'Sticker'] };

function banner(text) {
  const b = $('banner');
  b.textContent = text || '';
  b.hidden = !text;
}

const messageDrafts = new Map();
const contactDrafts = new Map();
function rememberDrafts() {
  if (!S.selected) return;
  if ($('text').value) messageDrafts.set(S.selected, $('text').value);
  else messageDrafts.delete(S.selected);
  if (S.dirty) contactDrafts.set(S.selected, Object.fromEntries(DETAIL_FIELDS.map(k => [k, $('d-'+k).value])));
}

const selectedConv = () => S.convs.find((c) => c.id === S.selected) || null;

// ---------- auth ----------
$('signin').onclick = () => {
  $('loginmsg').textContent = '';
  auth.signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch((e) => { $('loginmsg').textContent = errText(e); });
};
const doSignOut = () => auth.signOut();
$('signout').onclick = doSignOut;
$('signout-m').onclick = doSignOut;
$('login-signout').onclick = doSignOut;

// Staff access EXPIRES (audit finding 5). claimAccess gives a claim that lasts about 12 hours and refuses anyone who is no longer allowed. While this
// window stays open the claim is renewed every 30 minutes (and when the tab comes back to the front after a while), so a person who is still
// allowed never notices; a person who has been removed is signed out at the next renewal, and Firestore and Storage refuse them once the claim
// has expired in any case. A hiccup (offline) just tries again later: the current claim stays valid until it expires.
const ACCESS_RENEW_MS = 30 * 60 * 1000;
let accessTimer = null, lastAccessAt = 0;
async function renewAccess() {
  const user = auth.currentUser; if (!user) return;
  try { await call('claimAccess')(); await user.getIdToken(true); lastAccessAt = Date.now(); }
  catch (e) {
    if (e && e.code === 'functions/permission-denied') { stopAccessRenewal(); $('loginmsg').textContent = `${user.email} is no longer authorised for Elite Kitchens.`; await doSignOut(); }
  }
}
function stopAccessRenewal() { if (accessTimer) { clearInterval(accessTimer); accessTimer = null; } }
function startAccessRenewal() { stopAccessRenewal(); lastAccessAt = Date.now(); accessTimer = setInterval(renewAccess, ACCESS_RENEW_MS); }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && accessTimer && Date.now() - lastAccessAt > 15 * 60 * 1000) renewAccess(); });

// ---------- opening ----------
// The page starts on "Opening Elite OS…" (#boot), never on the sign-in page (owner's report, 27 Oct 2026: "it keeps making me log in every time I open it on my phone"). Firebase keeps the
// person signed in on this device and says who it is a moment after the page loads; the server then renews their staff access (claimAccess, which takes several seconds when it has been
// idle). The sign-in page used to be on screen during all of that, so it looked like being signed out. Now: nobody signed in -> the sign-in page; signed in -> the opening screen until the
// access is renewed, then the app. Nothing is shown before the server has said yes, exactly as before. A connection problem keeps the person signed in and tries again by itself; only a
// refusal (not on the staff list) shows "not authorised", and a session that has ended (Firebase refuses the account) signs out to the sign-in page.
const BOOT_RETRY_MS = [2000, 4000, 8000, 15000, 30000];
const RETRYABLE = new Set(['functions/unavailable', 'functions/deadline-exceeded', 'functions/internal', 'functions/unknown', 'functions/resource-exhausted', 'functions/aborted', 'functions/cancelled',
  'auth/network-request-failed', 'auth/internal-error', 'auth/too-many-requests', 'auth/timeout']);
const SESSION_ENDED = new Set(['functions/unauthenticated', 'auth/user-disabled', 'auth/user-token-expired', 'auth/invalid-user-token', 'auth/user-not-found']);
let bootGen = 0, bootTimer = null, bootRetry = null, authReported = false;
function showScreen(which) { $('boot').hidden = which !== 'boot'; $('login').hidden = which !== 'login'; $('app').hidden = which !== 'app'; }
function bootMessage(text, { trouble = false } = {}) { showScreen('boot'); $('boot-msg').textContent = text; $('boot-retry').hidden = !trouble; $('boot-signout').hidden = !trouble; }
const retryNow = () => { if (bootRetry) { const r = bootRetry; bootRetry = null; clearTimeout(bootTimer); r(); } };
$('boot-retry').onclick = () => { if (!authReported) { location.reload(); return; } bootMessage('Opening Elite OS…'); retryNow(); };
$('boot-signout').onclick = doSignOut;
window.addEventListener('online', retryNow);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') retryNow(); });
// Firebase not answering at all (no connection while the page was loading): say so after a while; Try again reloads the page.
setTimeout(() => { if (!authReported) bootMessage('This is taking longer than usual. Check your connection.', { trouble: true }); }, 20000);

auth.onAuthStateChanged(async (user) => {
  authReported = true;
  stopListening();
  $('login-signout').hidden = true;
  const gen = ++bootGen; clearTimeout(bootTimer); bootRetry = null;
  if (!user) {
    stopAccessRenewal();
    if (window.ASSIST) ASSIST.forget();            // Phase 9: a signed-out browser keeps no conversation
    showScreen('login');
    return;
  }
  bootMessage('Opening Elite OS…');
  openApp(user, gen, 0);
});

async function openApp(user, gen, attempt) {
  try {
    if (window.PUSH && PUSH.ready) await PUSH.ready();      // Phase 8: sets up notifications first (they make every function call ask for a token); never fails, never waits long
    await call('claimAccess')();          // server checks the allowlist and sets the staff claim
    await user.getIdToken(true);          // pick up the new claim
  } catch (e) {
    if (gen !== bootGen) return;          // signed out, or another account, meanwhile
    const code = (e && e.code) || '';
    if (SESSION_ENDED.has(code)) { $('loginmsg').textContent = 'Please sign in again.'; await doSignOut(); return; }
    if (RETRYABLE.has(code) || !code) {   // the connection or the server, not the person: stay signed in and try again by itself (Try again does it at once)
      bootMessage('Can\'t reach Elite OS right now. Trying again…', { trouble: true });
      bootRetry = () => { if (gen === bootGen) { bootMessage('Opening Elite OS…'); openApp(user, gen, attempt + 1); } };
      bootTimer = setTimeout(retryNow, BOOT_RETRY_MS[Math.min(attempt, BOOT_RETRY_MS.length - 1)]);
      return;
    }
    $('loginmsg').textContent = `${user.email} is not authorised. ${errText(e)}`;
    showScreen('login'); $('login-signout').hidden = false;
    return;
  }
  if (gen !== bootGen) return;
  showScreen('app');
  startAccessRenewal();
  watchList();
  if (window.CONSULT) CONSULT.start();                // Phase 9 R2b: consultation requests waiting for a booking
  if (window.ATTN) ATTN.start();                      // Phase 10: problems, failed alerts and rejected leads ("Needs attention")
  if (window.TODAY) TODAY.start();                    // Phase 11: the Today tab, and the screen Elite OS opens on
  if (!location.hash && window.TODAY) history.replaceState(null, '', location.pathname + location.search + '#today');
  routeFromHash();
  if (window.PUSH) PUSH.start();                    // Phase 8: keeps this device's notification address fresh; opens the chat a clicked notification was about
}

function stopListening() {
  statusRequests.clear(); statusErrors.clear(); S.statusFilter = 'inbox';
  resetAssets(); closeLightbox(); urlCache.clear();
  messageDrafts.clear(); contactDrafts.clear(); $('text').value = '';
  clearAttachment();
  if (S.unsubList) { S.unsubList(); S.unsubList = null; }
  if (S.unsubMsgs) { S.unsubMsgs(); S.unsubMsgs = null; }
  if (S.unsubContact) { S.unsubContact(); S.unsubContact = null; }
  if (window.PIPE) PIPE.stop();
  if (window.APPT) APPT.stop();
  if (window.QUOTES) QUOTES.stop();
  if (window.PROJ) PROJ.stop();
  if (window.ASSIST) ASSIST.stop();
  if (window.REPLY) REPLY.stop();
  if (window.EMAILBOX) EMAILBOX.onSelect(null);
  if (window.CONSULT) CONSULT.stop();
  if (window.ATTN) ATTN.stop();
  if (window.TODAY) TODAY.stop();
  if (window.PUSH) PUSH.stop();
  S.contact = null; S.dirty = false;
  if (S.unsubExtra) { S.unsubExtra(); S.unsubExtra = null; }
  S.convs = []; S.live = []; S.extra = null; S.dirState = 'idle'; S.dirItems = []; S.dirMap = null; S.query = ''; S.shownCount = 100; S.selected = null; S.msgs = []; S.pending = []; S.listLoaded = false;
}

// ---------- conversation list ----------
function watchList() {
  S.unsubList = db.collection('conversations').orderBy('updatedAt', 'desc').limit(300).onSnapshot((snap) => {
    S.live = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    S.convs = withExtra(S.live);
    S.listLoaded = true;
    syncExtra();
    renderList();
    renderThreadHeader();
    renderDetails(false);          // keeps the stage dates line current when the stage changes
    updateComposer();
    if (window.QUOTES && QUOTES.convChanged) QUOTES.convChanged();      // the quote Send dialog follows the customer's WhatsApp window live
    maybeMarkRead();
  }, (e) => { $('list-empty').hidden = false; $('list-empty').textContent = 'Cannot load conversations: ' + errText(e); });
}

function matchesQuery(c, q) {
  if (!q) return true;
  if (displayName(c).toLowerCase().includes(q)) return true;
  if (String(c.location || '').toLowerCase().includes(q)) return true;
  if (String(c.projectType || '').toLowerCase().includes(q)) return true;
  const d = digits(q);
  if (!d) return false;
  return c.id.includes(d) || (d.startsWith('0') && c.id.includes(d.slice(1)));
}

// ---- Phase 13 (replaced): the "All" tab and the search across EVERY customer (docs/INBOX_ALL_AND_SEARCH.md) ----
// The live list above holds the 300 newest chats. The directory is one compact row per customer, fetched once when it is first needed (the All tab, or the first word typed), so everyone can be found.
// withExtra / syncExtra: a customer opened from the search who is not among the 300 is watched on their own and joins S.convs while open, so every part of the screen works for them.
const withExtra = (list) => (S.extra && S.selected === S.extra.id && !list.some((c) => c.id === S.extra.id) ? [...list, S.extra] : list);
function syncExtra() {
  const id = S.selected, need = !!id && S.listLoaded && !S.live.some((c) => c.id === id);
  if (!need) {
    if (S.unsubExtra) { S.unsubExtra(); S.unsubExtra = null; }
    if (S.extra) { S.extra = null; S.convs = S.live; }
    return;
  }
  if (S.extra && S.extra.id === id) return;
  if (S.unsubExtra) S.unsubExtra();
  const seed = S.dirMap && S.dirMap.get(id);                                      // what the directory already knows (name, town, stage) shows at once; the real record replaces it a moment later
  S.extra = seed ? { ...seed } : null; S.convs = withExtra(S.live);
  S.unsubExtra = db.collection('conversations').doc(id).onSnapshot((d) => {
    if (S.selected !== id) return;
    S.extra = d.exists ? { id, ...d.data() } : null; S.convs = withExtra(S.live);
    renderList(); renderThreadHeader(); renderDetails(false); updateComposer();
    if (window.QUOTES && QUOTES.convChanged) QUOTES.convChanged();
    maybeMarkRead();
  }, () => { /* the chat itself shows its own error */ });
}
async function ensureDirectory(force) {
  if (S.dirState === 'loading') return;
  if (!force && S.dirState === 'ready' && Date.now() - S.dirAt < 10 * 60000) return;
  S.dirState = 'loading'; renderList();
  try {
    const r = (await call('customerDirectory')({})).data;
    S.dirItems = InboxSearch.fromRows(r.rows); S.dirMap = InboxSearch.index(S.dirItems); S.dirTruncated = !!r.truncated; S.dirTotal = r.total || S.dirItems.length; S.dirAt = Date.now(); S.dirState = 'ready';
  } catch (e) { S.dirState = 'error'; S.dirError = errText(e); }
  renderList();
}
const PAGE = 100;
const listScroller = () => (getComputedStyle($('list')).overflowY === 'visible' ? document.querySelector('.list-pane') : $('list'));      // the whole pane scrolls on a phone (the Today card and buttons slide away), the list itself on a desktop
function renderList() {
  const q = S.query.trim().toLowerCase();
  const allTab = S.statusFilter === 'all';
  const stage = allTab ? 'All' : filterLabel(S.statusFilter);
  const noReply = S.statusFilter === 'noreply' && !q;
  const list = $('list');
  const scroller = listScroller(), keep = scroller.scrollTop;
  const consultOnly = !!(window.CONSULT && CONSULT.filter && CONSULT.count());       // Phase 9 R2b: only the customers waiting for you to book a consultation
  let shown, more = 0, note = '';
  if (!consultOnly && (allTab || q)) {
    const dir = S.dirState === 'ready', all = q ? InboxSearch.search(S.convs, dir ? S.dirItems : [], S.dirMap, S.query) : InboxSearch.union(S.convs, dir ? S.dirItems : [], S.dirMap);
    shown = all.slice(0, S.shownCount); more = all.length - shown.length;
    if (S.dirState === 'loading') note = q ? 'Searching the latest chats while every customer loads…' : 'Loading every customer…';
    else if (S.dirState === 'error') note = 'Could not load the older customers (' + S.dirError + '). Showing the latest 300 chats. Press the All tab again to retry.';
    else if (dir) note = (S.dirTruncated ? 'Showing the ' + S.dirTotal.toLocaleString('en-IE') + ' most recent customers. ' : '') + (q ? all.length.toLocaleString('en-IE') + ' found' : all.length.toLocaleString('en-IE') + ' customers');
  } else if (noReply && !consultOnly) {
    shown = noReplyRows();
    note = NR.error ? 'Could not check every lead (' + NR.error + '). Press the No reply tab again to retry.' : NR.busy ? 'Checking which leads have not replied…' : shown.length + (shown.length === 1 ? ' lead has' : ' leads have') + ' never replied. Oldest first.';
  } else shown = S.convs.filter((c) => consultOnly ? CONSULT.has(c) && (!q || matchesQuery(c, q)) : q ? matchesQuery(c, q) : inboxStatus(c) === S.statusFilter);
  const kids = shown.map(convItem);
  if (more > 0) { const b = el('button', 'list-more', `Show ${Math.min(PAGE, more)} more (${more.toLocaleString('en-IE')} left)`); b.type = 'button'; b.onclick = () => { S.shownCount += PAGE; renderList(); }; kids.push(b); }
  list.replaceChildren(...kids);
  scroller.scrollTop = keep;
  const ln = $('list-note'); ln.hidden = !note; ln.textContent = note;

  const empty = $('list-empty');
  if (!S.listLoaded) { empty.hidden = true; }
  else if (!S.convs.length && !(S.dirItems && S.dirItems.length)) { empty.hidden = false; empty.textContent = 'No conversations yet. New WhatsApp messages will appear here.'; }
  else if (!shown.length) { empty.hidden = false; empty.textContent = S.dirState === 'loading' ? 'Searching…' : q ? 'No conversations match your search across the stages. Try another name, phone number, email or town.' : allTab ? 'No customers yet.' : noReply ? (NR.busy ? 'Checking…' : 'Every lead has replied, or been moved on.') : 'No conversations marked ' + stage + '. Choose another stage to see more.'; }
  else empty.hidden = true;

  const n = S.convs.filter(isUnread).length;
  $('total-unread').hidden = !n; $('total-unread').textContent = n;
  $('rail-badge').hidden = !n; $('rail-badge').textContent = n > 9 ? '9+' : n;
  if (window.CONSULT) CONSULT.render();
  if (window.FOLLOWUP) FOLLOWUP.render();
  if (window.REPLY && REPLY.drawRecep) REPLY.drawRecep();
  document.title = (n ? `(${n}) ` : '') + 'Inbox · Elite Kitchens';
  for (const button of $('status-filters').querySelectorAll('button')) {
    const status = button.dataset.status;
    const unread = S.convs.filter(c => (status === 'all' || inboxStatus(c) === status) && isUnread(c)).length;
    button.setAttribute('aria-pressed', String(status === S.statusFilter));
    button.setAttribute('aria-label', (status === 'all' ? 'All conversations' : filterLabel(status)) + (unread ? ', ' + unread + ' unread conversation' + (unread === 1 ? '' : 's') : ''));
    button.querySelector('.status-unread').hidden = !unread;
  }
}


// The ⭐ beside a customer who wants the kitchen as soon as possible (from the lead form's answer in their Notes: functions/lib/asap.js). Used by the Inbox, Today and the Pipeline.
function asapStar() { const s = el('span', 'asap-star', '\u2B50'); s.title = 'Wants it as soon as possible (from the lead form)'; s.setAttribute('role', 'img'); s.setAttribute('aria-label', 'Wants it as soon as possible'); return s; }

function convItem(c) {
  const unread = isUnread(c);
  const item = el('div', 'conv' + (unread ? ' unread' : '') + (c.id === S.selected ? ' sel' : ''));
  item.setAttribute('role', 'listitem'); item.tabIndex = 0; item.dataset.phone = c.id;
  if (c.id === S.selected) item.setAttribute('aria-current', 'true');
  item.setAttribute('aria-label', displayName(c) + (c.asap === true ? ', wants it as soon as possible' : '') + (unread ? ', unread messages' : '') + '. Open conversation');
  item.append(el('div', 'avatar', initials(c)));
  const body = el('div', 'conv-body');
  const top = el('div', 'conv-top');
  top.append(el('div', 'conv-name', displayName(c)));
  if (c.asap === true) top.append(asapStar());
  top.append(el('div', 'conv-time', listTime(ms(c.updatedAt))));
  body.append(top);
  const nrMode = S.statusFilter === 'noreply' && !S.query.trim();
  const tag = nrMode ? [(NoReply.ageText(NoReply.ageDays(c, Date.now())) || 'New') + ', no reply', window.FOLLOWUP ? FOLLOWUP.emailedText(c) : '', c.projectType, c.location].filter(Boolean).join(' · ')
    : [(S.query.trim() || S.statusFilter === 'all') ? INBOX_STATUSES[inboxStatus(c)] : '', c.projectType, c.location].filter(Boolean).join(' · ');
  if (tag) body.append(el('div', 'conv-sub', tag));
  if (window.CONSULT && CONSULT.has(c)) body.append(el('div', 'conv-consult', 'Needs booking'));
  if (dncOf(c)) body.append(el('div', 'conv-dnc', 'Do not contact'));                                                  // Phase 10
  if (c.receptionist && c.receptionist.notifyFailed) body.append(el('div', 'conv-alert', 'Alert did not reach your phone'));   // Phase 10: see Needs attention
  const prev = el('div', 'conv-prev');
  prev.append(el('span', 't', previewOf(c) || (nrMode ? 'No message has been sent to them yet' : (c.fromDirectory && c.email) || ' ')));
  if (unread) {
    if (typeof c.unreadCount === 'number' && c.unreadCount > 0) { const b = el('span', 'badge', c.unreadCount > 99 ? '99+' : String(c.unreadCount)); b.title = c.unreadCount + ' unread'; prev.append(b); }
    else { const d = el('span', 'dot'); d.title = 'Unread'; prev.append(d); }
  }
  body.append(prev);
  item.append(body);
  const tel = nrMode ? NoReply.callHref(c.id) : null;
  if (nrMode && window.FOLLOWUP && FOLLOWUP.canEmail(c)) { const mail = el('button', 'conv-mail', 'Email'); mail.type = 'button'; mail.setAttribute('aria-label', 'Email ' + displayName(c)); mail.onclick = (e) => { e.stopPropagation(); FOLLOWUP.openOne(c.id); }; item.append(mail); }
  if (tel) { const call = el('a', 'conv-call', 'Call'); call.href = tel; call.setAttribute('aria-label', 'Call ' + displayName(c)); call.onclick = (e) => e.stopPropagation(); item.append(call); }       // a tap on Call rings them; it does not open the chat
  const open = () => openConversation(c.id);
  item.onclick = open;
  item.onkeydown = (e) => { if (e.target.closest && e.target.closest('.conv-call, .conv-mail')) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
  return item;
}

// ---------- the "No reply" tab: leads who never wrote back ----------
// The live list holds the 300 newest chats, so the older ones are read once when the tab is pressed: every chat whose last message is ours. A lead whose record lacks "they wrote" is then
// confirmed against the chat's own messages (older records may not have it), one tiny read each, and remembered for the session.
const NR = { extra: [], checked: new Map(), busy: false, error: '' };
const noReplyRows = () => NoReply.rows(S.convs, NR.extra, NR.checked);
async function loadNoReply() {
  if (NR.busy) return;
  NR.busy = true; NR.error = ''; renderList();
  ensureDirectory();                                                                    // the customers' email addresses (for the Email button) come with it
  try {
    NR.extra = (await db.collection('conversations').where('lastMessageDirection', '==', 'out').limit(2000).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
    renderList();
    const todo = noReplyRows().map((c) => c.id).filter((id) => !NR.checked.has(id));
    for (let i = 0; i < todo.length; i += 8) {
      await Promise.all(todo.slice(i, i + 8).map(async (id) => { const m = await db.collection('conversations').doc(id).collection('messages').where('direction', '==', 'in').limit(1).get(); NR.checked.set(id, !m.empty); }));
      if (S.statusFilter === 'noreply') renderList();
    }
  } catch (e) { NR.error = errText(e); }
  NR.busy = false; renderList();
}

$('search').addEventListener('input', (e) => { S.query = e.target.value; S.shownCount = 100; if (S.query.trim()) ensureDirectory(); renderList(); });
$('status-filters').addEventListener('click', e => {
  const button = e.target.closest('button[data-status]');
  if (!button) return;
  S.statusFilter = button.dataset.status;
  S.shownCount = 100; if (S.statusFilter === 'all') ensureDirectory(); if (S.statusFilter === 'noreply') loadNoReply();
  listScroller().scrollTop = 0;
  renderList();
});

$('conversation-status').addEventListener('change', async e => {
  const phone = S.selected, status = e.target.value;
  if (!phone || statusRequests.has(phone) || !Object.hasOwn(INBOX_STATUSES, status)) return;
  const request = { status };
  statusRequests.set(phone, request); statusErrors.delete(phone); renderConversationStatus();
  try {
    const res = await call('setConversationStatus')({ phone, status });
    if (statusRequests.get(phone) !== request) return; // signed out while saving
    if (res && res.data && res.data.corrected) toast('Corrected: the move to ' + CRM.LABELS[res.data.undone] + ' was undone and will not be counted.');
    const conversation = S.convs.find(c => c.id === phone);
    if (conversation) conversation.inboxStatus = status; // server-confirmed; no optimistic filter move
  } catch (err) {
    if (statusRequests.get(phone) !== request) return;
    statusErrors.set(phone, 'Could not confirm the status change. Please try again.');
  } finally {
    if (statusRequests.get(phone) === request) {
      statusRequests.delete(phone); renderList(); renderConversationStatus();
    }
  }
});

function renderConversationStatus() {
  const c = selectedConv(), pending = statusRequests.get(S.selected), error = statusErrors.get(S.selected);
  $('conversation-status').value = pending ? pending.status : inboxStatus(c || {});
  $('conversation-status').closest('.conversation-state').dataset.status = $('conversation-status').value;   // stage colour for the dot and tint
  $('conversation-status').disabled = !c || !!pending;
  const feedback = $('status-feedback');
  feedback.hidden = !pending && !error;
  feedback.classList.toggle('error', !!error);
  feedback.textContent = pending ? 'Updating status…' : error || '';
}

// ---------- routing ----------
function routeFromHash() {
  // Quotes (Phase 6): #quotes, #quotes/<id>, #quotes/settings. Leaving a quote with unsaved changes asks first.
  if (window.QUOTES && !QUOTES.mayLeave(location.hash)) return;
  if (window.PROJ && !PROJ.mayLeave(location.hash)) return;           // Phase 7: leaving a project with unsaved notes asks first
  // Emails (14 Nov 2026): #emails, the list of every email in and out. Like the other screens it closes whatever is open before it shows, and any other address closes it.
  if (window.EMAILS) {
    if (EMAILS.handles(location.hash)) {
      if (S.selected) closeConversation(true);
      if (window.TODAY) TODAY.fromToday = false;
      for (const m of [window.TODAY, window.PIPE, window.APPT, window.QUOTES, window.PROJ, window.ASSIST]) if (m && m.active) m.hide();
      EMAILS.show(); return;
    }
    if (EMAILS.active) EMAILS.hide();
  }
  // Today (Phase 11): the screen Elite OS opens on. Any other address closes it first. This comes AFTER the two "unsaved changes" questions above: going to Today must ask them too
  // (review of 18 Oct 2026: it used to close a quote or project with unsaved edits without asking).
  if (window.TODAY) {
    if (!/^#c\/\d+$/.test(location.hash)) TODAY.fromToday = false;
    if (TODAY.handles(location.hash)) {
      if (S.selected) closeConversation(true);
      for (const m of [window.PIPE, window.APPT, window.QUOTES, window.PROJ, window.ASSIST]) if (m && m.active) m.hide();
      TODAY.show(); return;
    }
    if (TODAY.active) TODAY.hide();
  }
  // Assistant (Phase 9): #assistant
  if (window.ASSIST && ASSIST.handles(location.hash)) {
    if (S.selected) closeConversation(true);
    if (window.PIPE && PIPE.active) PIPE.hide();
    if (window.APPT && APPT.active) APPT.hide();
    if (window.QUOTES && QUOTES.active) QUOTES.hide();
    if (window.PROJ && PROJ.active) PROJ.hide();
    ASSIST.show(); return;
  }
  if (window.ASSIST && ASSIST.active) ASSIST.hide();
  if (window.QUOTES && QUOTES.handles(location.hash)) {
    if (S.selected) closeConversation(true);
    if (window.PIPE && PIPE.active) PIPE.hide();
    if (window.APPT && APPT.active) APPT.hide();
    if (window.PROJ && PROJ.active) PROJ.hide();
    QUOTES.show(location.hash); return;
  }
  if (window.QUOTES && QUOTES.active) QUOTES.hide();
  // Projects (Phase 7): #projects, #projects/<id>
  if (window.PROJ && PROJ.handles(location.hash)) {
    if (S.selected) closeConversation(true);
    if (window.PIPE && PIPE.active) PIPE.hide();
    if (window.APPT && APPT.active) APPT.hide();
    PROJ.show(location.hash); return;
  }
  if (window.PROJ && PROJ.active) PROJ.hide();
  if (location.hash === '#appointments' && window.APPT) { if (S.selected) closeConversation(true); if (window.PIPE && PIPE.active) PIPE.hide(); APPT.show(); return; }
  if (window.APPT && APPT.active) APPT.hide();
  if (location.hash === '#pipeline' && window.APPT) APPT.origin = false;
  if (location.hash === '#pipeline' && window.PIPE) { if (S.selected) closeConversation(true); PIPE.show(); return; }
  if (window.PIPE && PIPE.active) PIPE.hide();
  const m = /^#c\/(\d+)$/.exec(location.hash);
  if (m) openConversation(m[1], true); else closeConversation(true);
}
window.addEventListener('hashchange', routeFromHash);

function setView() { $('app').dataset.view = window.EMAILS && EMAILS.active ? 'emails' : window.TODAY && TODAY.active ? 'today' : window.ASSIST && ASSIST.active ? 'assistant' : window.PROJ && PROJ.active ? 'projects' : window.QUOTES && QUOTES.active ? 'quotes' : window.APPT && APPT.active ? 'appointments' : window.PIPE && PIPE.active ? 'pipeline' : S.selected ? 'thread' : 'list'; }

function closeConversation(fromHash) {
  rememberDrafts();
  resetAssets(); closeLightbox();
  if (S.unsubMsgs) { S.unsubMsgs(); S.unsubMsgs = null; }
  clearAttachment();
  S.selected = null; S.msgs = []; S.pending = [];
  syncExtra();
  if (window.REPLY) REPLY.onSelect(null);
  if (window.EMAILBOX) EMAILBOX.onSelect(null);
  watchContact(null);
  $('thread').hidden = true; $('thread-empty').hidden = false;
  if (!fromHash && location.hash) history.replaceState(null, '', location.pathname + location.search);
  setView(); renderList();
}
$('back').onclick = () => {
  if (window.TODAY && TODAY.fromToday) { TODAY.fromToday = false; location.hash = '#today'; return; }          // came from Today: go back to it
  if (window.QUOTES && QUOTES.backTo) { const h = QUOTES.backTo; QUOTES.backTo = null; location.hash = h; return; }   // came from a quote: go back to it
  if (window.PROJ && PROJ.backTo) { const h = PROJ.backTo; PROJ.backTo = null; location.hash = h; return; }          // came from a project: go back to it
  if (window.APPT && APPT.origin) { APPT.origin = false; location.hash = '#appointments'; return; }   // came from Appointments: go back to it
  if (window.PIPE && PIPE.origin) { PIPE.origin = false; location.hash = '#pipeline'; return; }   // came from the pipeline: go back to it
  closeConversation(false);
};

function openConversation(id, fromHash) {
  if (!id) return;
  if (S.selected === id) { setView(); return; }
  if (!fromHash && window.PIPE) PIPE.origin = false;      // opened from the Inbox list, not from the pipeline
  if (!fromHash && window.APPT) APPT.origin = false;
  if (!fromHash && window.QUOTES) QUOTES.backTo = null;
  if (!fromHash && window.PROJ) PROJ.backTo = null;
  rememberDrafts();
  if (S.unsubMsgs) { S.unsubMsgs(); S.unsubMsgs = null; }
  clearAttachment();
  S.selected = id; S.msgs = []; S.pending = []; banner('');
  syncExtra();                                                      // an older customer (not among the 300 newest) is watched on their own while open
  if (window.REPLY) REPLY.onSelect(id);                // Phase 9 R1: the Suggest reply button follows the open chat
  if (window.EMAILBOX) EMAILBOX.onSelect(id);            // the chat's emails and the Email button follow the open chat
  $('text').value = messageDrafts.get(id) || ''; $('text').style.height = 'auto';
  if (!fromHash) history.replaceState(null, '', '#c/' + id);
  $('thread').hidden = false; $('thread-empty').hidden = true;
  $('msgs').replaceChildren();
  renderThreadHeader(); updateComposer(); setView(); renderList();
  resetAssets();
  setProfileTab("details");
  watchContact(id);
  S.firstRender = true;
  S.unsubMsgs = db.collection('conversations').doc(id).collection('messages').orderBy('createdAt').limitToLast(500).onSnapshot((snap) => {
    S.msgs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    S.snapSeq++;
    S.pending = S.pending.filter((p) => !p.done);
    renderMessages();
    if (window.CONSULT) CONSULT.render();            // the card's latest-messages excerpt follows the chat
    renderAssets();
    updateComposer();               // a Reopen template's delivery status arrives as a message update
    maybeMarkRead();
  }, (e) => banner('Cannot load messages: ' + errText(e)));
  maybeMarkRead();
  $('text').focus({ preventScroll: true });
}

// ---------- thread ----------
function renderThreadHeader() {
  if (!S.selected) return;
  renderConversationStatus();
  const c = selectedConv() || { id: S.selected };
  $('t-avatar').textContent = initials(c);
  $('profile-avatar').textContent = initials(c);
  $('profile-name').textContent = displayName(c);
  $('t-name').textContent = displayName(c);
  $('t-phone').textContent = c.name ? formatPhone(c.id) + (c.location ? ' · ' + c.location : '') : '';
}

function statusNode(m) {
  const s = m.status;
  if (m.state === 'sending') return el('span', 'tick', 'Sending…');
  if (s === 'failed') return el('span', 'tick', 'Failed');
  if (s === 'read') { const n = el('span', 'tick read', '✓✓'); n.title = 'Read'; return n; }
  if (s === 'delivered') { const n = el('span', 'tick', '✓✓'); n.title = 'Delivered'; return n; }
  if (s === 'sent') { const n = el('span', 'tick', '✓'); n.title = 'Sent'; return n; }
  return null;
}

// ---------- media (files live in private storage; the browser only ever gets short-lived signed links) ----------
const SIZE = (n) => { n = Number(n); if (!n) return ''; if (n < 1024) return n + ' B'; if (n < 1048576) return Math.round(n / 1024) + ' KB'; return (n / 1048576).toFixed(1) + ' MB'; };
const urlCache = new Map();        // "phone/msgId/dl" -> { url, exp }
const urlInflight = new Map();
let active = 0; const waiting = [];
function limited(fn) { return new Promise((res, rej) => { const run = () => { active++; fn().then(res, rej).finally(() => { active--; const n = waiting.shift(); if (n) n(); }); }; active < 4 ? run() : waiting.push(run); }); }

function cachedUrl(phone, id, dl) {
  const c = urlCache.get(`${phone}/${id}/${dl ? 1 : 0}`);
  return c && c.exp > Date.now() + 30000 ? c.url : null;
}
function loadUrl(phone, id, dl) {
  const hit = cachedUrl(phone, id, dl);
  if (hit) return Promise.resolve(hit);
  const key = `${phone}/${id}/${dl ? 1 : 0}`;
  if (!urlInflight.has(key)) {
    urlInflight.set(key, limited(() => call('mediaUrl')({ phone, id, download: !!dl })).then((r) => {
      urlCache.set(key, { url: r.data.url, exp: Date.now() + 9 * 60 * 1000 });
      return r.data.url;
    }).finally(() => urlInflight.delete(key)));
  }
  return urlInflight.get(key);
}

// Fetch a media link only when its element scrolls into view.
const io = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { io.unobserve(e.target); const f = e.target._load; if (f) f(); }
}, { root: $('msgs'), rootMargin: '1000px' }) : null;
function whenVisible(host, fn) { host._load = fn; if (io) io.observe(host); else fn(); }

function fileIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k,v] of Object.entries({viewBox:'0 0 24 24',width:'24',height:'24',fill:'none',stroke:'currentColor','stroke-width':'1.5','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) svg.setAttribute(k,v);
  const path = document.createElementNS(ns,'path'); path.setAttribute('d','M14 3H5v18h14V8l-5-5Zm0 0v5h5M8 12h8M8 16h6'); svg.append(path); return svg;
}

function chip(icon, text) { const c = el('div', 'media-status'); c.append(el('span', null, icon), el('span', null, text)); return c; }

function saveAs(url, name) { const a = document.createElement('a'); a.href = url; a.download = name || 'file'; a.rel = 'noopener'; document.body.append(a); a.click(); a.remove(); }
async function downloadMedia(phone, m) {
  try { saveAs(await loadUrl(phone, m.id, true), (m.media && m.media.filename) || 'file'); } catch (e) { banner('Could not download: ' + errText(e)); }
}

// Safety net: if the automatic download at arrival failed or never finished, fetch it in the background (once per page load,
// only when it scrolls into view) instead of waiting for a click. WhatsApp keeps media for about 30 days.
const autoTried = new Set();
function autoRetryWanted(m) {
  const md = m.media || {}, age = Date.now() - (ms(m.createdAt) || Date.now());
  if (!(md.waMediaId || md.id) || age > 29 * 86400000) return false;
  return (md.status === 'failed' && age > 20000) || (md.status === 'pending' && age > 90000) || !md.status;   // !status = a message stored before automatic downloads existed
}
function autoRetry(phone, id) {
  const k = phone + '/' + id;
  if (autoTried.has(k)) return;
  autoTried.add(k);
  limited(() => call('retryMedia')({ phone, id })).catch(() => {});
}

function mediaBlock(m, type) {
  const [icon, label] = MEDIA_LABEL[type];
  const box = el('div', 'media-box');
  const md = m.media || {};
  const phone = S.selected, id = m.id;
  if (m.attach) { box.append(chip(icon, `${m.attach.name} · ${m.progress != null ? 'Uploading ' + m.progress + '%' : 'Sending…'}`)); return box; }
  if (md.status === 'expired') { box.append(chip(icon, `${md.filename || label} · removed after the retention period`)); return box; }
  if (md.status !== 'stored' && autoRetryWanted(m)) whenVisible(box, () => autoRetry(phone, id));
  if (md.status === 'pending') { box.append(chip(icon, `${label} · downloading…`)); return box; }
  if (md.status !== 'stored' || !md.storagePath) {
    const c = chip(icon, `${md.filename || label} · ${md.status === 'failed' ? "couldn't be downloaded" : 'not downloaded yet'}`);
    const btn = el('button', 'linkbtn', 'Retry'); btn.type = 'button';
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = 'Retrying…';
      try { const r = await call('retryMedia')({ phone, id }); if (r.data.status !== 'stored') { btn.disabled = false; btn.textContent = 'Retry'; banner('Still could not download: ' + (r.data.error || 'unknown error')); } }
      catch (e) { btn.disabled = false; btn.textContent = 'Retry'; banner('Retry failed: ' + errText(e)); }
    };
    c.append(btn); box.append(c);
    if (md.error) box.append(el('div', 'media-err', md.error));
    return box;
  }
  if (type === 'image' || type === 'sticker') {
    const img = el('img', 'media-img' + (type === 'sticker' ? ' sticker' : '')); img.alt = label; img.loading = 'lazy';
    if (type === 'image') { img.onclick = () => openLightbox(phone, m); img.tabIndex = 0; img.setAttribute('role', 'button'); img.setAttribute('aria-label', 'Open photo'); img.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openLightbox(phone, m); } }; }
    const set = (u) => { img.src = u; };
    const hit = cachedUrl(phone, id, false);
    if (hit) set(hit); else whenVisible(img, () => loadUrl(phone, id, false).then(set).catch(() => { img.replaceWith(chip(icon, `${label} · couldn't load`)); }));
    box.append(img);
  } else if (type === 'video') {
    const v = el('video', 'media-video'); v.controls = true; v.preload = 'metadata'; v.playsInline = true;
    const hit = cachedUrl(phone, id, false);
    if (hit) v.src = hit; else whenVisible(v, () => loadUrl(phone, id, false).then((u) => { v.src = u; }).catch(() => v.replaceWith(chip(icon, `${label} · couldn't load`))));
    box.append(v);
  } else if (type === 'audio') {
    if (md.voice) box.append(el('div', 'voice-label', '🎤 Voice message'));
    const a = el('audio', 'media-audio'); a.controls = true; a.preload = 'none';
    const fallback = () => { const c = chip('🎤', "This browser can't play this audio"); const b = el('button', 'linkbtn', 'Download'); b.type = 'button'; b.onclick = () => downloadMedia(phone, m); c.append(b); a.replaceWith(c); };
    a.addEventListener('error', fallback);
    const hit = cachedUrl(phone, id, false);
    if (hit) a.src = hit; else whenVisible(a, () => loadUrl(phone, id, false).then((u) => { a.src = u; }).catch(fallback));
    box.append(a);
  } else {   // document
    const card = el('div', 'doc-card');
    const fileMark = el('div', 'doc-icon'); fileMark.append(fileIcon()); card.append(fileMark);
    const main = el('div', 'doc-main');
    main.append(el('div', 'doc-name', md.filename || label), el('div', 'doc-sub', [SIZE(md.size), (md.mimeType || '').split('/').pop().toUpperCase()].filter(Boolean).join(' · ')));
    const act = el('div', 'doc-actions');
    const open = el('a', null, 'Open'); open.target = '_blank'; open.rel = 'noopener'; open.href = '#';
    open.onclick = async (e) => {
      const hit = cachedUrl(phone, id, false);
      if (hit) { open.href = hit; return; }
      e.preventDefault();
      try { const u = await loadUrl(phone, id, false); window.open(u, '_blank', 'noopener'); } catch (err) { banner('Could not open: ' + errText(err)); }
    };
    const dl = el('button', 'linkbtn', 'Download'); dl.type = 'button'; dl.onclick = () => downloadMedia(phone, m);
    act.append(open, dl); main.append(act); card.append(main); box.append(card);
  }
  return box;
}

$('lb-close').onclick = closeLightbox;
$('lightbox').addEventListener('click', (e) => { if (e.target === $('lightbox')) closeLightbox(); });


// ---------- message bubbles ----------
const timeOf = (m) => { const t = m.createdAt && m.createdAt.toDate ? m.createdAt.toDate() : (m.at ? new Date(m.at) : null); return t ? hhmm(t) : ''; };

function buildBubble(m) {
  const out = m.direction === 'out';
  if (m.type === 'email') {                                   // an email in the chat (docs/EMAIL_INBOX.md): its subject, what they wrote, and a link to Gmail when there are attachments
    const e = el('div', 'm em ' + (out ? 'out' : 'in'));
    e.append(el('div', 'em-head', (out ? (m.kind === 'gmail' ? '\u2709 You emailed from Gmail' : m.kind === 'assistant' ? '\u2709 You emailed (written by the Assistant)' : '\u2709 You emailed') : '\u2709 Email') + ' \u00b7 ' + (m.subject || '(no subject)')));
    if (m.body) e.append(el('div', 'body', m.body));
    if (m.attachments && m.attachments.length) { const a = el('a', 'em-att', '\ud83d\udcce ' + m.attachments.map((x) => x.name).join(', ') + ' (open in Gmail)'); a.href = 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(m.gmailId || ''); a.target = '_blank'; a.rel = 'noopener'; e.append(a); }
    const meta = el('div', 'meta'); meta.append(el('span', null, timeOf(m) + (out && m.confirmed === false ? ' \u00b7 not confirmed: check Gmail' : ''))); e.append(meta);
    if (m.replyable && window.EMAILBOX) { const r = el('button', 'btn btn-primary btn-sm em-reply', 'Reply by email'); r.type = 'button'; r.onclick = () => EMAILBOX.open(); e.append(r); }          // under the newest email from them that has not been answered
    return e;
  }
  const b = el('div', 'm ' + (out ? 'out' : 'in') + (m.status === 'failed' ? ' failed' : ''));
  const type = m.type || 'text';
  const isMedia = !!MEDIA_LABEL[type];
  if (isMedia) {
    if (m.media || m.attach) b.append(mediaBlock(m, type));
    else { const [icon, label] = MEDIA_LABEL[type]; b.append(chip(icon, label)); }
  }
  if (m.quote && m.quote.ref) {                               // a quote sent from Elite OS (Phase 6.1): labelled, and a link to the quote
    const a = el('a', 'quote-chip', `Quote ${m.quote.ref} v${m.quote.version}`); a.href = '#quotes/' + m.quote.id; a.title = 'Open the quote';
    b.append(a);
  }
  const placeholder = /^\[[a-z]+\]$/.test(m.body || '');
  if (m.body && !(isMedia && placeholder)) b.append(el('div', 'body', m.body));
  if (out && m.auto) b.append(el('div', 'auto-tag', 'Receptionist'));                      // Phase 9 R3: sent by the automatic receptionist, not by a person
  const meta = el('div', 'meta');
  meta.append(el('span', null, timeOf(m)), el('span', 'tickwrap'));
  b.append(meta);
  if (m.error) b.append(el('div', 'err', m.error));
  patchTick(b, m);
  return b;
}
function patchTick(b, m) {
  const w = b.querySelector('.tickwrap'); if (!w) return;
  w.replaceChildren();
  if (m.direction === 'out') { const n = statusNode(m); if (n) w.append(n); }
  b.classList.toggle('failed', m.status === 'failed');
}

// Keep each message's element between renders (a playing voice note must not restart when a new message arrives).
const nodeCache = new Map();
let cacheFor = null;
const sigOf = (m) => { const d = m.media || null; return JSON.stringify([m.body, m.type, m.error, m.state, m.progress, d && [d.status, d.storagePath, d.error, d.filename], m.quote && [m.quote.ref, m.quote.version], m.auto === true, m.replyable === true]); };

function renderMessages() {
  const box = $('msgs');
  if (cacheFor !== S.selected) { nodeCache.clear(); cacheFor = S.selected; }
  const atBottom = S.firstRender || box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const mails = window.EMAILBOX ? EMAILBOX.items(S.selected) : [], at = (m) => ms(m.createdAt) || m.at || 0;
  const base = mails.length ? [...S.msgs, ...mails].sort((a, b) => at(a) - at(b)) : S.msgs;          // emails are shown in time order with the WhatsApp messages
  const all = [...base, ...S.pending.map((p) => ({ direction: 'out', type: p.attach ? p.kind : 'text', body: p.body, at: p.at, state: 'sending', attach: p.attach, progress: p.progress }))];
  const nodes = [], seen = new Set();
  let lastDay = null;
  for (const m of all) {
    const key = m.id ? 'm:' + m.id : 'p:' + m.at;
    const sig = sigOf(m), tick = (m.status || '') + '|' + (m.state || '');
    let c = nodeCache.get(key);
    if (!c || c.sig !== sig) { c = { el: buildBubble(m), sig, tick }; nodeCache.set(key, c); }
    else if (c.tick !== tick) { patchTick(c.el, m); c.tick = tick; }
    seen.add(key);
    const d = m.createdAt && m.createdAt.toDate ? m.createdAt.toDate() : new Date(m.at || Date.now());
    const k = dayKey(d);
    if (k !== lastDay) { nodes.push(el('div', 'day', dayLabel(d))); lastDay = k; }
    nodes.push(c.el);
  }
  for (const k of [...nodeCache.keys()]) if (!seen.has(k)) nodeCache.delete(k);
  box.replaceChildren(...nodes);
  if (atBottom) box.scrollTop = box.scrollHeight;
  S.firstRender = false;
}

// The 24-hour window and Reopen conversation (Phase 6.1 M1). open: normal messages. awaiting: a Reopen template was sent and the
// customer has not replied, so messaging stays OFF. closed: Reopen (once per 24 hours). The state comes from window-state.js, the
// same rule the server enforces; the screen never implies the chat is open before the customer's reply.
function windowInfo(c, msg) {                       // msg: the Reopen template's stored message, when the caller already has it
  const w = msg !== undefined ? msg : (c && c.reopen && c.reopen.wamid && c.id === S.selected ? S.msgs.find((m) => m.id === c.reopen.wamid) : null);    // its delivery status
  return WindowState.windowStatus(c, Date.now(), w || null);
}
const whenText = (t) => { const d = new Date(t); return dayKey(d) === dayKey(new Date()) ? hhmm(d) : dayLabel(d) + ' at ' + hhmm(d); };
const DELIVERY = { sending: 'sending…', sent: 'sent', delivered: 'delivered', read: 'read', unsure: 'not confirmed: check this chat before trying again' };
function windowNote(c, w) {
  const name = c.name || 'the customer', r = w.reopen;
  if (w.state === 'awaiting') return `Template sent ${whenText(r.at)} (${DELIVERY[r.kind]}). Waiting for ${name} to reply. You can't send normal messages until they do.`;
  let t = `${ms(c.lastInboundAt) ? `More than 24 hours since ${name} last messaged.` : `${name} hasn't messaged yet.`} WhatsApp only allows an approved template until they reply.`;
  if (r && r.kind === 'refused') t += ` The last attempt did not go through: ${r.error || 'WhatsApp refused it.'}${w.canReopen ? '' : ` You can try again after ${whenText(w.nextReopenAt)}.`}`;
  else if (r && r.kind === 'undelivered') t += ` WhatsApp could not deliver the template sent ${whenText(r.at)}${r.error ? ` (${r.error})` : ''}.${w.canReopen ? '' : ` You can try again after ${whenText(w.nextReopenAt)}.`}`;
  else if (r) t += ` The template sent ${whenText(r.at)} got no reply.`;
  return t;
}
// Phase 10: "do not contact". The server refuses every send to such a customer; the screen says why and switches the message box off.
const dncOf = (c) => !!(c && c.doNotContact && c.doNotContact.on === true);
function updateComposer() {
  if (!S.selected) return;
  const c = selectedConv();
  const w = c ? windowInfo(c) : null;
  const dnc = dncOf(c);
  const open = !!w && w.state === 'open' && !dnc;
  $('composer').classList.toggle('disabled', !open);
  $('text').disabled = !open; $('send').disabled = !open; $('attach-btn').disabled = !open;
  $('dnc-note').hidden = !dnc;
  if (dnc) $('dnc-text').textContent = AttentionModel.dncText(c.doNotContact, Date.now());
  $('window-note').hidden = open || !c || dnc;
  if (c && !open && !dnc) {
    $('window-text').textContent = windowNote(c, w);
    $('tpl-btn').hidden = !(w.state === 'closed' && w.canReopen);
  }
  $('text').placeholder = dnc ? 'This customer asked not to be contacted' : open ? 'Type a message…' : w && w.state === 'awaiting' ? `Waiting for ${c.name || 'the customer'} to reply…` : 'Replies are disabled until the customer messages again';
  // the customer's details: the same switch, with who set it and why
  $('dnc-state').textContent = dnc ? AttentionModel.dncText(c.doNotContact, Date.now()) : 'Messages to this customer are allowed.';
  $('dnc-state').classList.toggle('on', dnc);
  $('dnc-btn').textContent = dnc ? 'Allow contact again…' : 'Do not contact…';
  if (S.dncShown !== dnc) { S.dncShown = dnc; if (window.REPLY && REPLY.render) REPLY.render(); }       // "Suggest reply" goes away for them
}
// The "do not contact" dialog: switch it on (with an optional note) or off (after confirming). The server checks it on every send.
const dncDlg = $('dnc-dlg');
let dncWant = null;                                             // { phone, on } while the dialog is open
function openDnc(on) {
  const c = selectedConv(); if (!c) return;
  dncWant = { phone: c.id, on };
  $('dnc-title').textContent = on ? 'Do not contact' : 'Allow contact again';
  $('dnc-hint').textContent = on
    ? `${c.name || 'This customer'} will get no more messages, files, templates or quotes from Elite OS, by anyone, until someone allows contact again. Their own messages still arrive.`
    : `Only do this if ${c.name || 'the customer'} has asked to hear from you again. Messages, templates and quotes to them will be allowed again.`;
  $('dnc-note-label').hidden = !on; $('dnc-note-in').value = '';
  $('dnc-go').textContent = on ? 'Do not contact' : 'Allow contact'; $('dnc-go').className = 'btn ' + (on ? 'btn-danger' : 'btn-primary');
  $('dnc-err').textContent = ''; $('dnc-go').disabled = false;
  if (typeof dncDlg.showModal === 'function') dncDlg.showModal(); else dncDlg.setAttribute('open', '');
}
$('dnc-btn').onclick = () => openDnc(!dncOf(selectedConv()));
$('dnc-allow').onclick = () => openDnc(false);
$('dnc-cancel').onclick = () => dncDlg.close();
$('dnc-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = dncWant; if (!d) return;
  $('dnc-go').disabled = true; $('dnc-err').textContent = '';
  try {
    await call('setDoNotContact')({ phone: d.phone, on: d.on, ...(d.on && $('dnc-note-in').value.trim() ? { note: $('dnc-note-in').value.trim() } : {}) });
    dncDlg.close();
  } catch (err) { $('dnc-err').textContent = errText(err); $('dnc-go').disabled = false; }
});
setInterval(() => { if (S.selected) updateComposer(); }, 60000);          // a window closing, or a Reopen's day running out, while the chat is open

// composer: Enter sends, Shift+Enter = new line
const ta = $('text');
ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'; });
ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); } });
// The chat gets shorter when the phone keyboard opens (or the window or the typing box changes size): a chat that was at its newest message stays there, so you can see what you answer.
let msgsAtBottom = true;
$('msgs').addEventListener('scroll', () => { const b = $('msgs'); msgsAtBottom = b.scrollHeight - b.scrollTop - b.clientHeight < 80; }, { passive: true });
if (window.ResizeObserver) new ResizeObserver(() => { const b = $('msgs'); if (msgsAtBottom) b.scrollTop = b.scrollHeight; }).observe($('msgs'));

const finishPending = (p, phone) => {
  if (S.snapSeq > p.seq) S.pending = S.pending.filter((x) => x !== p); else p.done = true;   // drop it now if the real message already arrived
  if (S.selected === phone) renderMessages();
};

// Persist BEFORE dispatch. Pending requests may be retried with the same ID, even after reload or a lost
// response. Unknown provider outcomes need a decision. Neither state expires while it is unresolved.
const newRid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
const UNRES_KEY = 'ek-unresolved-sends';
const unresolvedMem = new Map();
function unresolvedLoad() {
  const o = JSON.parse(sessionStorage.getItem(UNRES_KEY) || '{}');
  if (!o || typeof o !== 'object' || Array.isArray(o) || Object.values(o).some((v) => !v || typeof v.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(v.requestId) || (v.state !== undefined && !['pending', 'unknown'].includes(v.state)))) throw new Error('Invalid saved send state.');
  return o;
}
const unresolved = {
  get(k) { try { return unresolvedMem.get(k) || unresolvedLoad()[k] || null; } catch (e) { return unresolvedMem.get(k) || null; } },
  set(k, requestId, state = 'unknown') {
    const v = { requestId, state, at: Date.now() };
    try { const o = unresolvedLoad(); o[k] = v; sessionStorage.setItem(UNRES_KEY, JSON.stringify(o)); }
    catch (e) { throw new Error('Cannot save the send request in this tab. Nothing new was sent. Enable browser storage and try again.'); }
    unresolvedMem.set(k, v); return v;
  },
  clear(k, requestId) {
    // A late response must not clear a newer request for the same message. A failed storage write keeps the hold.
    try {
      const o = unresolvedLoad(), v = unresolvedMem.get(k) || o[k];
      if (requestId && v && v.requestId !== requestId) return false;
      delete o[k]; sessionStorage.setItem(UNRES_KEY, JSON.stringify(o)); unresolvedMem.delete(k); return true;
    } catch (e) { return false; }
  },
};
const sendKey = (phone, key) => phone + '|' + key;
const needsDecision = (phone, key) => { const v = unresolved.get(sendKey(phone, key)); return v && v.state !== 'pending'; };
function requestFor(phone, key) {
  const k = sendKey(phone, key), held = unresolved.get(k);
  if (held) return held.requestId;
  const id = newRid(); unresolved.set(k, id, 'pending'); return id;
}
const reasonOf = (err) => (err && err.details && err.details.reason) || null;
const uncertain = (err) => !!err && (reasonOf(err) === 'not_confirmed' || (err.code === 'functions/unavailable' && reasonOf(err) !== 'refused' && reasonOf(err) !== 'in_progress'));
// Auth/validation errors on a retry do not prove the PREVIOUS dispatch sent nothing.
const definiteRefusal = (err) => reasonOf(err) === 'refused';
async function dispatchMessage(method, phone, key, data) {
  const k = sendKey(phone, key), requestId = requestFor(phone, key); // storage failure stops BEFORE the callable
  try {
    const result = await call(method)({ ...data, phone, requestId });
    unresolved.clear(k, requestId); return result;
  } catch (err) {
    if (definiteRefusal(err)) unresolved.clear(k, requestId);
    else if (uncertain(err) && unresolved.get(k)?.requestId === requestId) {
      // Keep the pre-dispatch record even if storage becomes unavailable while the call is in flight.
      unresolvedMem.set(k, { requestId, state: 'unknown', at: Date.now() });
      try { unresolved.set(k, requestId); } catch (e) { /* persisted pending ID still prevents a duplicate after reload */ }
    }
    // Transport errors and in-progress answers keep the persisted pending ID for a safe retry.
    throw err;
  }
}
const UNCONFIRMED = 'We could not confirm that WhatsApp sent this. Check the chat on your phone before doing anything else: Elite OS will not send it a second time by itself.';
// The decision a person takes before a genuinely new attempt. The buttons send nothing themselves.
function decision(box, text, onArrived, onNotArrived) {
  box.replaceChildren(document.createTextNode(text + ' '));
  const a = el('button', 'linkbtn', 'It arrived'); a.type = 'button'; a.dataset.decision = 'arrived'; a.onclick = onArrived;
  const n = el('button', 'linkbtn', 'It did not arrive: I will send it again'); n.type = 'button'; n.dataset.decision = 'not_arrived'; n.onclick = onNotArrived;
  box.append(a, ' · ', n); box.hidden = false;
}
function textDecision(phone, body) {
  const k = sendKey(phone, body);
  decision($('banner'), UNCONFIRMED,
    () => { unresolved.clear(k); if (ta.value.trim() === body) { ta.value = ''; ta.style.height = 'auto'; } banner(''); },        // it arrived: nothing more to do
    () => { unresolved.clear(k); ta.value = body; banner(''); ta.focus(); });                                                        // it did not arrive: the words are here; the next Send is a NEW request
}
function mediaDecision(phone, mkey) {
  const k = sendKey(phone, mkey);
  decision($('banner'), UNCONFIRMED,
    () => { unresolved.clear(k); clearAttachment(); ta.value = ''; ta.style.height = 'auto'; banner(''); },                          // it arrived
    () => { unresolved.clear(k); banner(''); ta.focus(); });                                                                         // it did not arrive: the file is still here; the next Send is a NEW request
}
function startDecision(phone, name) {
  const k = sendKey(phone, 'start|' + name);
  decision($('n-err'), UNCONFIRMED,
    () => { unresolved.clear(k); dlg.close(); openConversation(phone); },                                                           // it arrived: carry on in the conversation
    () => { unresolved.clear(k); $('n-err').textContent = ''; });                                                                    // it did not arrive: pressing Start again is a NEW request
  $('n-go').disabled = false;
}

$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const phone = S.selected;
  if (!phone) return;
  const c = selectedConv();
  if (!c || !windowOpen(c)) return;
  const body = ta.value.trim();
  if (S.attach) return sendAttachment(phone, body);
  if (!body) return;
  if (needsDecision(phone, body)) { textDecision(phone, body); return; }                    // an earlier send of exactly this was never confirmed: decide first
  banner('');
  const p = { body, at: Date.now(), seq: S.snapSeq, done: false };
  S.pending.push(p);
  ta.value = ''; ta.style.height = 'auto';
  renderMessages();
  try {
    await dispatchMessage('sendReply', phone, body, { body });
    finishPending(p, phone);
  } catch (err) {
    S.pending = S.pending.filter((x) => x !== p);
    // Meta rejections are recorded as a failed message by the server; other errors leave nothing behind, so keep the text.
    if (S.selected === phone) {
      if (uncertain(err)) { ta.value = body; textDecision(phone, body); }                            // not confirmed: the words stay, and a person decides before anything is sent again
      else { if (err && err.code !== 'functions/unavailable') ta.value = body; banner('Message not sent: ' + errText(err)); }
      renderMessages();
    }
  }
});

// ---------- attachments (same limits WhatsApp enforces; the server re-checks everything) ----------
const MB = 1024 * 1024;
const SEND_RULES = {
  image: { mimes: ['image/jpeg', 'image/png'], max: 5 * MB, hint: 'Photos must be JPG or PNG and under 5 MB.' },
  video: { mimes: ['video/mp4', 'video/3gpp'], max: 16 * MB, hint: 'Videos must be MP4 and under 16 MB.' },
  audio: { mimes: ['audio/aac', 'audio/mp4', 'audio/mpeg', 'audio/amr', 'audio/ogg'], max: 16 * MB, hint: 'Audio must be under 16 MB.' },
  document: { mimes: ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'text/plain'],
    max: 100 * MB, hint: 'Documents must be under 100 MB.' },
};
const EXT_MIME = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', mp4: 'video/mp4', '3gp': 'video/3gpp', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', amr: 'audio/amr', ogg: 'audio/ogg', opus: 'audio/ogg' };

function classify(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const mime = (file.type || EXT_MIME[ext] || '').toLowerCase().split(';')[0];
  for (const [kind, r] of Object.entries(SEND_RULES)) {
    if (!r.mimes.includes(mime)) continue;
    if (file.size > r.max) throw new Error(`That file is too large. ${r.hint}`);
    return { kind, mime };
  }
  throw new Error("WhatsApp can't send that file type. Use JPG/PNG photos, MP4 video, audio, or PDF/Word/Excel/PowerPoint/text documents.");
}

function clearAttachment() {
  if (S.attach && S.attach.url) URL.revokeObjectURL(S.attach.url);
  S.attach = null; $('attach-bar').hidden = true; $('attach-thumb').replaceChildren(); $('file').value = '';
}
function chooseFile(file) {
  if (!file || !S.selected) return;
  const c = selectedConv();
  if (!c || !windowOpen(c)) { banner('Attachments can only be sent while the 24-hour window is open.'); return; }
  let k;
  try { k = classify(file); } catch (e) { banner(e.message); return; }
  banner(''); clearAttachment();
  S.attach = { file, kind: k.kind, mime: k.mime, url: k.kind === 'image' ? URL.createObjectURL(file) : null };
  const th = $('attach-thumb');
  if (S.attach.url) { const i = el('img'); i.alt = ''; i.src = S.attach.url; th.append(i); } else th.textContent = { video: '🎥', audio: '🎤', document: '📄' }[k.kind];
  $('attach-name').textContent = file.name;
  $('attach-sub').textContent = `${SIZE(file.size)} · add a caption below, then press Send`;
  $('attach-bar').hidden = false;
  ta.focus();
}
$('attach-btn').onclick = () => $('file').click();
$('file').addEventListener('change', (e) => { const f = e.target.files && e.target.files[0]; if (f) chooseFile(f); });
$('attach-x').onclick = clearAttachment;
ta.addEventListener('paste', (e) => { const f = e.clipboardData && e.clipboardData.files && e.clipboardData.files[0]; if (f) { e.preventDefault(); chooseFile(f); } });
const thread = $('thread');
['dragenter', 'dragover'].forEach((ev) => thread.addEventListener(ev, (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); thread.classList.add('dropping'); } }));
['dragleave', 'drop'].forEach((ev) => thread.addEventListener(ev, (e) => { if (ev === 'dragleave' && thread.contains(e.relatedTarget)) return; thread.classList.remove('dropping'); }));
thread.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) chooseFile(f); });

async function sendAttachment(phone, caption) {
  const att = S.attach, user = auth.currentUser;
  if (!att || !user) return;
  const mkey = `${att.file.name}|${att.file.size}|${caption}`;
  if (needsDecision(phone, mkey)) { mediaDecision(phone, mkey); return; }               // an earlier send of exactly this file was never confirmed: decide first
  banner('');
  const p = { body: caption, at: Date.now(), seq: S.snapSeq, done: false, attach: { name: att.file.name }, kind: att.kind, progress: 0 };
  S.pending.push(p);
  const keep = { file: att.file, kind: att.kind, mime: att.mime };
  clearAttachment(); ta.value = ''; ta.style.height = 'auto';
  renderMessages();
  const path = `uploads/${user.uid}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${att.file.name.replace(/[^\w.\-]/g, '_')}`;
  try {
    const task = firebase.storage().ref(path).put(att.file, { contentType: att.mime });
    task.on('state_changed', (s) => { p.progress = Math.round(100 * s.bytesTransferred / Math.max(1, s.totalBytes)); if (S.selected === phone) renderMessages(); });
    await task;
    p.progress = null; if (S.selected === phone) renderMessages();        // uploaded; now handing it to WhatsApp
    await dispatchMessage('sendMedia', phone, mkey, { uploadPath: path, caption, filename: att.file.name });
    finishPending(p, phone);
  } catch (err) {
    S.pending = S.pending.filter((x) => x !== p);
    if (S.selected === phone) {                                              // put everything back so nothing is lost
      if (uncertain(err) || !(err && err.code === 'functions/unavailable')) { S.attach = { ...keep, url: keep.kind === 'image' ? URL.createObjectURL(keep.file) : null }; $('attach-bar').hidden = false;
        $('attach-thumb').replaceChildren(); if (S.attach.url) { const i = el('img'); i.alt = ''; i.src = S.attach.url; $('attach-thumb').append(i); } else $('attach-thumb').textContent = { video: '🎥', audio: '🎤', document: '📄' }[keep.kind];
        $('attach-name').textContent = keep.file.name; $('attach-sub').textContent = SIZE(keep.file.size); ta.value = caption; }
      if (uncertain(err)) mediaDecision(phone, mkey); else banner('File not sent: ' + errText(err));
      renderMessages();
    }
  }
}

// ---------- unread ----------
function maybeMarkRead() {
  const c = selectedConv();
  if (!c || !isUnread(c)) return;
  if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
  if (S.markingRead.has(c.id)) return;
  S.markingRead.add(c.id);
  call('markRead')({ phone: c.id })
    .catch(() => {})
    .finally(() => setTimeout(() => S.markingRead.delete(c.id), 1500));
}
window.addEventListener('focus', maybeMarkRead);
document.addEventListener('visibilitychange', maybeMarkRead);

// ---------- new conversation / template ----------
const dlg = $('new-dlg');
function openNewDialog(phone, name) {
  $('n-phone').value = phone ? '+' + digits(phone) : '';
  $('n-name').value = name || '';
  $('n-err').textContent = '';
  $('n-go').disabled = false;
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  (phone && name ? $('n-go') : (phone ? $('n-name') : $('n-phone'))).focus();
}
$('new-btn').onclick = () => openNewDialog();
// ---------- Reopen conversation (Phase 6.1 M1): a confirmation that shows exactly what will be sent ----------
const rdlg = $('reopen-dlg');
let reopenDlg = null;                                           // { phone, requestId, working } while the dialog is open
const reopenRequestId = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12));
function openReopen(phone, msg) {                    // phone: any customer (the quote Send dialog uses this too); none = the open chat
  const c = phone ? S.convs.find((x) => x.id === phone) : selectedConv(); if (!c) return;
  const w = windowInfo(c, msg);
  if (w.state !== 'closed' || !w.canReopen) { updateComposer(); return; }
  reopenDlg = { phone: c.id, requestId: reopenRequestId(), working: false };      // one request id per dialog: a double click sends once
  const who = c.name || formatPhone(c.id);
  $('reopen-who').textContent = `This sends WhatsApp's approved template to ${who}:`;
  $('reopen-text').textContent = WindowState.reopenText(WindowState.firstName(c.name));
  $('reopen-note').textContent = `Sending it does not reopen normal messaging. You can message ${c.name || 'them'} normally only after they reply.`;
  $('reopen-err').textContent = ''; $('reopen-go').disabled = false; $('reopen-cancel').disabled = false; $('reopen-cancel').textContent = 'Cancel';
  if (typeof rdlg.showModal === 'function') rdlg.showModal(); else rdlg.setAttribute('open', '');
  $('reopen-go').focus();
}
$('tpl-btn').onclick = () => openReopen();
window.openReopenFor = (phone, msg) => openReopen(phone, msg === undefined ? null : msg);
$('reopen-cancel').onclick = () => { if (!reopenDlg || !reopenDlg.working) rdlg.close(); };
rdlg.addEventListener('cancel', (e) => { if (reopenDlg && reopenDlg.working) e.preventDefault(); });
rdlg.addEventListener('close', () => { reopenDlg = null; });
$('reopen-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = reopenDlg; if (!d || d.working) return;
  d.working = true; $('reopen-go').disabled = true; $('reopen-cancel').disabled = true; $('reopen-err').textContent = '';
  try {
    await call('reopenConversation')({ phone: d.phone, requestId: d.requestId });
    rdlg.close();                                               // the chat now shows "waiting for the customer to reply"
  } catch (err) {
    $('reopen-err').textContent = errText(err);                 // no retry from here: the chat shows what happened and offers Reopen again only when it is allowed
    $('reopen-cancel').textContent = 'Close';
  } finally { d.working = false; $('reopen-cancel').disabled = false; }
});
$('n-cancel').onclick = () => dlg.close();
$('new-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const phone = normalizePhoneInput($('n-phone').value);
  const name = $('n-name').value.trim();
  if (needsDecision(phone, 'start|' + name)) { startDecision(phone, name); return; }       // an earlier start was never confirmed: decide first
  $('n-err').textContent = '';
  $('n-go').disabled = true;
  try {
    const r = await dispatchMessage('startConversation', phone, 'start|' + name, { name });          // one request = one conversation start (second audit, finding 6)
    dlg.close();
    openConversation(r.data.phone);
  } catch (err) {
    if (uncertain(err)) startDecision(phone, name); else $('n-err').textContent = errText(err);
    $('n-go').disabled = false;
  }
});

// ---------- add a customer without messaging (Phase 6) ----------
// Phone, email and walk-in enquiries: the customer is added as a New lead and nothing is sent to them. If the number is already
// a customer they are opened instead. onDone(phone, existing) lets Quotes carry on, e.g. by creating their quote.
const custDlg = $('cust-dlg');
let custDone = null;
function openAddCustomer(prefill = {}, onDone = null) {
  custDone = onDone;
  $('c-phone').value = prefill.phone || ''; $('c-name').value = prefill.name || '';
  for (const k of ['email', 'address', 'location', 'source']) $('c-' + k).value = prefill[k] || '';           // Phase 10: a rejected Meta lead comes with its email, area and source
  $('c-err').textContent = ''; $('c-go').disabled = false;
  if (typeof custDlg.showModal === 'function') custDlg.showModal(); else custDlg.setAttribute('open', '');
  (prefill.phone ? (prefill.name ? $('c-email') : $('c-name')) : $('c-phone')).focus();
}
$('n-nomsg').onclick = () => { const phone = $('n-phone').value, name = $('n-name').value; dlg.close(); openAddCustomer({ phone, name }); };
$('c-cancel').onclick = () => { custDlg.close(); custDone = null; };
$('cust-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = { phone: $('c-phone').value, name: $('c-name').value };
  for (const k of ['email', 'address', 'location', 'source']) if ($('c-' + k).value.trim()) data[k] = $('c-' + k).value;
  $('c-err').textContent = ''; $('c-go').disabled = true;
  try {
    const r = (await call('createCustomer')(data)).data;
    custDlg.close();
    const done = custDone; custDone = null;
    if (done) { done(r.phone, r.existing); return; }
    if (r.existing) toast('That number is already a customer: opening them. Nothing was changed.');
    openConversation(r.phone);
  } catch (err) { $('c-err').textContent = errText(err); $('c-go').disabled = false; }
});

// ---------- customer details panel ----------
const DETAIL_FIELDS = ['name', 'email', 'location', 'address', 'projectType', 'budget', 'quoteValue', 'source', 'notes'];
const detailsEl = () => $('details');
function detailsPref() { try { return localStorage.getItem('ek.details'); } catch (e) { return null; } }
function setDetailsPref(v) { try { localStorage.setItem('ek.details', v); } catch (e) { /* private mode */ } }
function detailsOpen() { return !detailsEl().hidden; }

function setDetailsOpen(open, remember) {
  detailsEl().hidden = !open || !S.selected;
  $('app').classList.toggle('has-details', open && !!S.selected);
  $('details-btn').setAttribute('aria-expanded', String(open && !!S.selected));
  $('profile-trigger').setAttribute('aria-expanded', String(open && !!S.selected));
  syncProfileOverlay();
  if (open && window.innerWidth < 1280) $('details-close').focus();
  if (!open && S.selected) $('profile-trigger').focus({preventScroll:true});
  if (remember) setDetailsPref(open ? 'open' : 'closed');
  if (open) { renderDetails(false); renderAssets(); }
}
$('details-btn').onclick = () => setDetailsOpen(!detailsOpen(), true);
$('profile-trigger').onclick = () => setDetailsOpen(true, true);
$('details-close').onclick = () => setDetailsOpen(false, true);

function watchContact(id) {
  if (S.unsubContact) { S.unsubContact(); S.unsubContact = null; }
  if (window.APPT) APPT.watchCustomer(id);           // the customer's appointments, shown above the details form
  if (window.QUOTES) QUOTES.watchCustomer(id);       // and their quotes (Phase 6)
  if (window.PROJ) PROJ.watchCustomer(id);           // and their projects (Phase 7)
  S.contact = null; S.dirty = false;
  setDetailMsg('');
  $('profile-body').scrollTop = 0;
  if (!id) { setDetailsOpen(false, false); return; }
  // Wide screens: default open (remembered choice wins). Narrow screens: closed until asked for.
  const pref = detailsPref();
  setDetailsOpen(pref ? pref === 'open' && window.innerWidth >= 900 : window.innerWidth >= 1280, false);
  S.unsubContact = db.collection('contacts').doc(id).onSnapshot((d) => {
    S.contact = d.exists ? d.data() : {};
    if (window.EMAILBOX) EMAILBOX.sync();                         // the Email button needs their address
    renderDetails(false);
  }, () => {});
}

// The customer's number, in the form a dialler or another app understands (+353857393860): a Copy button and a Call link (tel:) beside it on the profile. Both read S.selected at the moment they are used.
const phoneDigits = () => (/^\d{9,15}$/.test(String(S.selected || '')) ? String(S.selected) : '');
function renderPhoneActions() {
  const d = phoneDigits(), call = $('d-phone-call'), copy = $('d-phone-copy');
  if (d) { call.href = 'tel:+' + d; call.hidden = false; } else { call.removeAttribute('href'); call.hidden = true; }
  copy.disabled = !d; copy.textContent = 'Copy';
}
async function copyText(text) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch { /* fall through to the older way */ }
  const t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.appendChild(t); t.select(); t.setSelectionRange(0, text.length);
  let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
  t.remove(); return ok;
}
$('d-phone-copy').addEventListener('click', async () => {
  const d = phoneDigits(), b = $('d-phone-copy'); if (!d) return;
  const ok = await copyText('+' + d);
  b.textContent = ok ? 'Copied' : 'Not copied'; if (!ok) toast('Could not copy. Press and hold the number to copy it.');
  clearTimeout(b.h); b.h = setTimeout(() => { b.textContent = 'Copy'; }, 1800);
});

function renderDetails(force) {
  if (!S.selected || !detailsOpen()) return;
  if (S.dirty && !force) return;              // never overwrite what someone is typing
  const c = S.contact || {}, conv = selectedConv() || {};
  const address = LeadAddress.resolve(c);
  $('d-phone').textContent = formatPhone(S.selected);
  renderPhoneActions();
  for (const k of DETAIL_FIELDS) {
    const v = k === 'name' ? (c.name != null ? c.name : conv.name) : k === 'quoteValue' ? CRM.money(c.quoteValue) : c[k];
    $('d-' + k).value = v || '';
  }
  if (address.source === 'notes') $('d-address').value = address.value;
  $('d-address-help').textContent = address.source === 'notes' ? 'Found in customer notes. Save to use on quotes.' : address.conflict ? 'Different or unclear addresses in notes. Check before saving.' : 'Printed on quotes.';
  // a stored value that is not in the dropdown (e.g. from a future lead import) must still show
  for (const k of ['projectType', 'source']) {
    const sel = $('d-' + k), v = sel.value;
    if (!v && c[k]) { const o = document.createElement('option'); o.textContent = c[k]; sel.append(o); sel.value = c[k]; }
  }
  const made = c.createdAt && c.createdAt.toDate ? c.createdAt.toDate().toLocaleDateString('en-IE', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ }) : null;
  const upd = c.updatedAt && c.updatedAt.toDate ? c.updatedAt.toDate().toLocaleDateString('en-IE', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ }) : null;
  const sd = conv.stageDates || {}, day = (t) => t && t.toDate ? t.toDate().toLocaleDateString('en-IE', { day: 'numeric', month: 'short', timeZone: TZ }) : null;
  const stages = ['booked', 'quoted', 'won', 'closed'].filter((k) => day(sd[k])).map((k) => CRM.LABELS[k] + ' ' + day(sd[k]));
  $('d-meta').textContent = [made && 'Added ' + made, ...stages, upd && 'Updated ' + upd].filter(Boolean).join(' · ');
  const draft = contactDrafts.get(S.selected);
  if (draft) {
    for (const k of DETAIL_FIELDS) $('d-'+k).value = draft[k];
    S.dirty = true; $('d-save').disabled = false; setDetailMsg('Unsaved changes');
  } else {
    S.dirty = false; $('d-save').disabled = address.source !== 'notes';
    // A late snapshot must not erase the confirmation from a completed save.
    if ($('d-msg').textContent !== 'Saved') setDetailMsg('');
  }
}

function setDetailMsg(text, kind) { const m = $('d-msg'); m.textContent = text || ''; m.className = 'd-msg' + (kind ? ' ' + kind : ''); }

$('details-form').addEventListener('input', () => { S.dirty = true; $('d-save').disabled = false; setDetailMsg('Unsaved changes'); $('d-email').removeAttribute('aria-invalid'); $('d-quoteValue').removeAttribute('aria-invalid'); });
$('details-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const phone = S.selected;
  if (!phone || (!S.dirty && LeadAddress.resolve(S.contact).source !== 'notes')) return;
  const fields = {};
  for (const k of DETAIL_FIELDS) if (k !== 'quoteValue') fields[k] = $('d-' + k).value;
  const qv = CRM.parseMoney($('d-quoteValue').value), had = (S.contact && S.contact.quoteValue) || null;
  if (Number.isNaN(qv) || (qv !== null && (qv < 1 || qv > 1000000))) {
    $('d-quoteValue').setAttribute('aria-invalid', 'true'); setDetailMsg('Quote value should be a number of euros, e.g. 14500 or €14,500.', 'err'); return;
  }
  if (qv !== had) fields.quoteValue = qv;          // only sent when it changed, so ordinary saves never touch it
  $('d-save').disabled = true; setDetailMsg('Saving…');
  try {
    await call('updateContact')({ phone, fields });
    contactDrafts.delete(phone);
    if (S.selected === phone) { S.dirty = false; setDetailMsg('Saved', 'ok'); setTimeout(() => { if ($('d-msg').textContent === 'Saved') setDetailMsg(''); }, 2500); }
  } catch (err) {
    if (S.selected !== phone) return;
    $('d-save').disabled = false; setDetailMsg(errText(err), 'err');
    $('d-email').setAttribute('aria-invalid', /email/i.test(errText(err)) ? 'true' : 'false');
  }
});

// ---------- data controls: permanently delete a customer ----------
const delDlg = $('del-dlg');
function toast(text) { const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, 8000); }
$('del-btn').onclick = () => {
  if (!S.selected) return;
  const c = selectedConv() || { id: S.selected };
  $('del-text').textContent = `This permanently deletes ${displayName(c)} (${formatPhone(S.selected)}): their details, ${S.msgs.length} message(s), and every photo, video, voice note and document they sent or received. This cannot be undone.`;
  $('del-digits').textContent = S.selected.slice(-4);
  $('del-confirm').value = ''; $('del-err').textContent = ''; $('del-go').disabled = false;
  if (typeof delDlg.showModal === 'function') delDlg.showModal(); else delDlg.setAttribute('open', '');
  $('del-confirm').focus();
};
$('del-cancel').onclick = () => delDlg.close();
$('del-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const phone = S.selected;
  if (!phone) return;
  $('del-err').textContent = ''; $('del-go').disabled = true;
  try {
    const r = await call('deleteCustomer')({ phone, confirm: $('del-confirm').value });
    delDlg.close();
    statusRequests.delete(phone); statusErrors.delete(phone);
    messageDrafts.delete(phone); contactDrafts.delete(phone); S.dirty = false; $('text').value = '';
    closeConversation(false);
    toast(`Customer deleted (${r.data.messages} message(s), ${r.data.files} file(s)).`);
  } catch (err) { $('del-err').textContent = errText(err); $('del-go').disabled = false; }
});

// Customer asset views use the existing message collection and mediaUrl contract.
let profileTab = 'details', olderMessages = [], historyDone = false, historyLoading = false;
const assetNodes = new Map();
function resetAssets() {
  profileTab = 'details'; olderMessages = []; historyDone = false; historyLoading = false;
  assetNodes.clear(); assetObserver.disconnect();
  $('gallery').replaceChildren(); $('documents').replaceChildren();
}
function assetMessages() {
  const map = new Map(olderMessages.map(m => [m.id, m]));
  S.msgs.forEach(m => map.set(m.id, m));
  return [...map.values()].sort((a,b) => (ms(a.createdAt)||0) - (ms(b.createdAt)||0));
}
function setProfileTab(tab) {
  profileTab = tab;
  $('profile-footer').hidden = tab !== 'details';
  $('profile-body').scrollTop = 0;
  ['details','media','documents'].forEach(k => {
    $('tab-'+k).setAttribute('aria-selected', String(k === tab));
    $('tab-'+k).tabIndex = k === tab ? 0 : -1;
    $('panel-'+k).hidden = k !== tab;
  });
  renderAssets();
}
['details','media','documents'].forEach((k,i,keys) => {
  $('tab-'+k).onclick = () => setProfileTab(k);
  $('tab-'+k).onkeydown = e => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
    e.preventDefault();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? 2 : (i + (e.key === 'ArrowRight' ? 1 : 2)) % 3;
    setProfileTab(keys[next]); $('tab-'+keys[next]).focus();
  };
});
const assetObserver = new IntersectionObserver(entries => {
  entries.forEach(e => { if (e.isIntersecting) { assetObserver.unobserve(e.target); e.target._loadAsset(); } });
}, {root: $('details'), rootMargin: '150px'});
function assetDate(m) { return ms(m.createdAt) ? new Date(ms(m.createdAt)).toLocaleDateString('en-IE',{day:'numeric',month:'short',year:'numeric',timeZone:TZ}) : ''; }
function renderAssets() {
  if (!S.selected || !detailsOpen() || profileTab === 'details') return;
  const phone = S.selected, media = profileTab === 'media';
  const box = $(media ? 'gallery' : 'documents');
  const msgs = assetMessages().filter(m => media ? ['image','video'].includes(m.type) : m.type === 'document').reverse();
  const nodes = msgs.map(m => {
    const key = phone+'/'+m.id+'/'+sigOf(m); if (assetNodes.has(key)) return assetNodes.get(key);
    let item;
    if (media && m.media && m.media.status === 'stored' && m.media.storagePath) {
      item = el('button','gallery-item'); item.type = 'button'; item.setAttribute('aria-label', 'Open '+m.type+' from '+assetDate(m));
      const thumb = el(m.type === 'video' ? 'video' : 'img');
      if (m.type === 'video') { thumb.muted = true; thumb.preload = 'metadata'; thumb.playsInline = true; } else thumb.alt = m.body && !/^\[/.test(m.body) ? m.body : 'Customer photo';
      item.append(thumb,el('span',null,(m.type === 'video' ? 'Video · ' : '')+(ms(m.createdAt) ? new Date(ms(m.createdAt)).toLocaleDateString('en-IE',{day:'numeric',month:'short',timeZone:TZ}) : '')));
      item._loadAsset = () => loadUrl(phone,m.id,false).then(u => thumb.src = u).catch(() => { item.textContent = "Couldn't load · click to retry"; });
      item.onclick = () => openLightbox(phone,m);
      assetObserver.observe(item);
    } else {
      item = el('div','asset-document'+(media ? ' asset-unavailable' : '')); item.append(mediaBlock(m,m.type),el('div','asset-date',(m.direction === 'out' ? 'Sent · ' : 'Received · ')+assetDate(m)));
    }
    assetNodes.set(key,item); return item;
  });
  const grouped = []; let previousMonth = '';
  nodes.forEach((node,i) => {
    const month = ms(msgs[i].createdAt) ? new Date(ms(msgs[i].createdAt)).toLocaleDateString('en-IE',{month:'long',year:'numeric',timeZone:TZ}) : 'Date unavailable';
    if (media && month !== previousMonth) { grouped.push(el('h3','asset-month',month)); previousMonth = month; }
    grouped.push(node);
  });
  box.replaceChildren(...(grouped.length ? grouped : [el('p','asset-empty',media ? 'No photos or videos in the loaded messages.' : 'No documents in the loaded messages.')]));
  ['older-media','older-documents'].forEach(id => { $(id).hidden = historyDone || S.msgs.length < 500; $(id).disabled = historyLoading; $(id).textContent = historyLoading ? 'Loading…' : 'Load earlier messages'; });
}
async function loadEarlierAssets() {
  if (historyLoading || !S.selected) return;
  const phone = S.selected, all = assetMessages(), first = all[0]; if (!first || !first.createdAt) return;
  historyLoading = true; renderAssets();
  try {
    const snap = await db.collection('conversations').doc(phone).collection('messages').orderBy('createdAt').endBefore(first.createdAt).limitToLast(500).get();
    if (S.selected !== phone) return;
    olderMessages.push(...snap.docs.map(d => ({id:d.id,...d.data()}))); historyDone = snap.size < 500;
  } catch(e) { toast('Could not load earlier messages: '+errText(e)); }
  finally { historyLoading = false; renderAssets(); }
}
$('older-media').onclick = loadEarlierAssets; $('older-documents').onclick = loadEarlierAssets;
let viewer = null, viewerFocus = null, viewerSeq = 0;
async function openLightbox(phone,m) {
  if ($('lightbox').hidden) viewerFocus = document.activeElement;
  const seq = ++viewerSeq;
  $('details').inert = true; $('app').inert = true;
  const items = assetMessages().filter(x => ['image','video'].includes(x.type) && x.media && x.media.status === 'stored');
  viewer = {phone,m,items};
  $('lightbox').hidden = false; $('lightbox').focus();
  $('lb-img').hidden = true; $('lb-video').hidden = true; $('lb-video').pause();
  $('lb-caption').textContent = 'Loading…';
  const index = items.findIndex(x => x.id === m.id);
  $('lb-prev').disabled = index <= 0; $('lb-next').disabled = index < 0 || index >= items.length-1;
  $('lb-dl').onclick = () => downloadMedia(phone,m);
  try {
    const u = await loadUrl(phone,m.id,false); if (seq !== viewerSeq) return;
    const target = $(m.type === 'video' ? 'lb-video' : 'lb-img'); target.src = u; target.hidden = false;
    $('lb-caption').textContent = [assetDate(m),m.direction === 'out' ? 'Sent' : 'Received', (index+1)+' of '+items.length].join(' · ');
  } catch(e) { if (seq === viewerSeq) $('lb-caption').textContent = 'Could not open media: '+errText(e); }
}
function closeLightbox() {
  viewerSeq++; viewer = null; $('lightbox').hidden = true;
  $('details').inert = false; $('app').inert = false;
  $('lb-video').pause(); $('lb-video').removeAttribute('src'); $('lb-img').removeAttribute('src');
  if (viewerFocus && viewerFocus.isConnected) viewerFocus.focus();
}
function moveViewer(delta) { if (!viewer) return; const i = viewer.items.findIndex(m => m.id === viewer.m.id), m = viewer.items[i+delta]; if(m) openLightbox(viewer.phone,m); }
$('lb-prev').onclick = () => moveViewer(-1); $('lb-next').onclick = () => moveViewer(1);
document.addEventListener('keydown',e => {
  if (!$('lightbox').hidden) {
    if (e.key === 'Escape') { closeLightbox(); return; }
    if(e.key === 'ArrowLeft') moveViewer(-1); if(e.key === 'ArrowRight') moveViewer(1);
    if(e.key === 'Tab') { const controls = [...$('lightbox').querySelectorAll('button:not(:disabled),video:not([hidden])')]; const i = controls.indexOf(document.activeElement); e.preventDefault(); controls[(i+(e.shiftKey ? controls.length-1 : 1))%controls.length].focus(); }
  } else if(e.key === 'Escape' && detailsOpen()) setDetailsOpen(false,true);
});


function syncProfileOverlay() {
  const overlay = detailsOpen() && window.innerWidth < 1280;
  for (const pane of document.querySelectorAll('.rail, .list-pane, .thread-pane')) pane.inert = overlay;
  if (overlay) { detailsEl().setAttribute('role','dialog'); detailsEl().setAttribute('aria-modal','true'); }
  else { detailsEl().removeAttribute('role'); detailsEl().removeAttribute('aria-modal'); }
}
window.addEventListener('resize', syncProfileOverlay);
$('details').addEventListener('keydown', e => {
  if (e.key !== 'Tab' || window.innerWidth >= 1280 || !detailsOpen()) return;
  const focusable = [...detailsEl().querySelectorAll('button:not(:disabled),input,select,textarea,[tabindex="0"],a[href]')].filter(n => n.getClientRects().length && !n.closest('[hidden]'));
  const first = focusable[0], last = focusable[focusable.length-1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
