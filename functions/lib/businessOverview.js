'use strict';

const { budgetOf } = require('./aiSummary');

const LIMIT = 80;
const BATCH = 20;                                   // customers looked up at once (two small reads each)
const VISIT_TYPES = { consultation: 'Consultation', site_visit: 'Site visit', installation: 'Installation', other: 'Other' };
const STAGES = new Set(['inbox', 'booked', 'quoted', 'won', 'closed']);
const QUOTE_STAGES = new Set(['draft', 'sent', 'accepted', 'declined']);
const millis = (value) => {
  const ms = typeof value?.toMillis === 'function' ? value.toMillis() : 0;
  return Number.isFinite(ms) && ms > 0 && ms < 8.64e15 ? ms : null;
};
const iso = (ms) => ms ? new Date(ms).toISOString() : null;
const date = (value) => iso(millis(value));
const name = (value) => {
  const s = typeof value === 'string' ? value.trim() : '';
  return /\p{L}/u.test(s) && !s.includes('@') && !/\d{6}/.test(s) ? s.slice(0, 100) : null;
};
const money = (value) => Number.isFinite(value) && value >= 0 ? value : null;
// Short free text a customer or Thomas typed (project, area). Only plain words pass: anything that looks like contact details, a web
// address or markup is dropped, so what reaches the viewer is a label, never a message.
const plain = (value, max = 60) => {
  const s = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!s || s.length > max || !/\p{L}/u.test(s) || !/^[\p{L}\p{N} .,&'’()/+–-]+$/u.test(s)) return null;
  if (/https?|www\.|\b\w+\.(?:com|ie|net|org|co|io|uk)\b/i.test(s) || /\d{6}/.test(s.replace(/[ ()+-]/g, ''))) return null;
  return s;
};
// An area ("Swords", "Dublin 15"), never an address: no house numbers, Eircodes or street names.
const STREET = /\b(?:road|rd|street|st|avenue|ave|lane|drive|close|terrace|grove|court|crescent|gardens|heights|lawn|rise|view|park|green|walk|way|place|square)\b/i;
const EIRCODE = /\b[A-Z]\d{2}\s?[0-9A-Z]{4}\b/i;
const DUBLIN_N = /\bdublin\s?\d{1,2}w?\b/gi;
const project = (value) => { const s = plain(value, 60); return s && !STREET.test(s) && !EIRCODE.test(s) ? s : null; };
const area = (value) => {
  const s = project(value), rest = s && s.replace(DUBLIN_N, '');
  return s && !EIRCODE.test(rest) && !/\d/.test(rest) ? s : null;
};
const budget = (value) => { const b = budgetOf(value); return b.parsed ? b.text : null; };   // only a figure that was read cleanly, never the raw words

function canView(auth, allowedUid, staffEmails = '') {
  const token = auth?.token;
  const email = typeof token?.email === 'string' ? token.email.toLowerCase().trim() : '';
  return !!(allowedUid && auth?.uid === allowedUid && email &&
    token.email_verified === true && token.firebase?.sign_in_provider === 'google.com' &&
    token.staff !== true &&
    !staffEmails.split(',').some((item) => item.trim().toLowerCase() === email));
}

function isActiveViewer(viewer, token) {
  const validAfter = viewer?.tokensValidAfterTime == null ? 0 : Date.parse(viewer.tokensValidAfterTime);
  return !!(viewer && !viewer.disabled && viewer.emailVerified === true &&
    viewer.email === token.email && Number.isFinite(validAfter) &&
    Number.isInteger(token.auth_time) && token.auth_time * 1000 >= validAfter);
}

function lead(c, more = {}) {
  const ct = more.contact || {};
  return {
    customer: name(c.name),
    stage: STAGES.has(c.inboxStatus) ? c.inboxStatus : 'inbox',
    lastReplyAt: iso(Math.max(millis(c.lastInboundAt) || 0, millis(c.emailInboundAt) || 0)),
    updatedAt: date(c.updatedAt),
    project: project(ct.projectType ?? c.projectType),
    area: area(ct.location ?? c.location),
    budget: budget(ct.budget),
    lastWhatsAppFrom: c.lastMessageDirection === 'in' ? 'customer' : c.lastMessageDirection === 'out' ? 'you' : null,
    consultation: c.consult?.needsBooking === true ? 'waiting to be booked' : null,
    latestQuote: more.latestQuote || null,
    nextVisit: more.nextVisit || null,
  };
}
function quote(q) {
  const status = QUOTE_STAGES.has(q.status) ? q.status : 'unknown';
  const summary = status === 'draft' ? q.summary : q.sent?.summary;
  return {
    customer: name(q.customerName),
    ref: /^(?:EK|TEST)-\d{1,12}$/i.test(q.ref || '') ? q.ref : null,
    status,
    totalInclVat: status === 'accepted' ? money(q.acceptedOption?.incVat) : money(summary?.dearest?.incVat),
    sentAt: date(q.sentAt),
  };
}
function booking(a) {
  return {
    customer: name(a.customerName),
    start: date(a.start),
    end: date(a.end),
  };
}

// The newest quote, and the next scheduled visit, of one customer. Both are looked up by the customer's phone number, which is used here
// only to find the records and is never part of the answer.
function latestQuote(docs) {
  const rows = docs.map((d) => d.data()).sort((a, b) => (millis(b.updatedAt) || 0) - (millis(a.updatedAt) || 0));
  if (!rows.length) return null;
  const { ref, status, totalInclVat, sentAt } = quote(rows[0]);
  return { ref, status, totalInclVat, sentAt };
}
function nextVisit(docs, now) {
  const rows = docs.map((d) => d.data()).filter((a) => a.status === 'scheduled' && (millis(a.start) || 0) >= now.getTime())
    .sort((a, b) => millis(a.start) - millis(b.start));
  return rows.length ? { type: VISIT_TYPES[rows[0].type] || null, start: date(rows[0].start) } : null;
}
async function customers(db, docs, now) {
  const ids = docs.map((d) => d.id);
  const contacts = ids.length ? await db.getAll(...ids.map((id) => db.doc('contacts/' + id)), { fieldMask: ['projectType', 'location', 'budget'] }) : [];
  const out = [];
  for (let i = 0; i < docs.length; i += BATCH) {
    out.push(...await Promise.all(docs.slice(i, i + BATCH).map(async (d, k) => {
      const id = d.id;
      const [qs, as] = await Promise.all([
        db.collection('quotes').where('phone', '==', id)
          .select('ref', 'status', 'sentAt', 'updatedAt', 'summary.dearest.incVat', 'sent.summary.dearest.incVat', 'acceptedOption.incVat').get(),
        db.collection('appointments').where('phone', '==', id).select('start', 'status', 'type').get(),
      ]);
      const ct = contacts[i + k];
      return lead(d.data(), { contact: ct && ct.exists ? ct.data() : null, latestQuote: latestQuote(qs.docs), nextVisit: nextVisit(as.docs, now) });
    })));
  }
  return out;
}

async function snapshot(db, now = new Date()) {
  const [leads, quotes, bookings] = await Promise.all([
    db.collection('conversations').orderBy('updatedAt', 'desc')
      .select('name', 'inboxStatus', 'lastInboundAt', 'emailInboundAt', 'updatedAt', 'lastMessageDirection', 'projectType', 'location', 'consult.needsBooking')
      .limit(LIMIT + 1).get(),
    db.collection('quotes').orderBy('updatedAt', 'desc')
      .select('customerName', 'ref', 'status', 'sentAt', 'summary.dearest.incVat',
        'sent.summary.dearest.incVat', 'acceptedOption.incVat').limit(LIMIT + 1).get(),
    db.collection('appointments').where('start', '>=', now).orderBy('start', 'asc')
      .select('customerName', 'start', 'end', 'status').limit(LIMIT + 1).get(),
  ]);
  const rows = (snap) => snap.docs.slice(0, LIMIT).map((doc) => doc.data());
  const people = await customers(db, leads.docs.slice(0, LIMIT), now);
  return {
    asOf: now.toISOString(),
    limit: LIMIT,
    leads: people,
    quotes: rows(quotes).map(quote),
    bookings: rows(bookings).filter((a) => a.status === 'scheduled').map(booking),
    truncated: { leads: leads.docs.length > LIMIT, quotes: quotes.docs.length > LIMIT, bookings: bookings.docs.length > LIMIT },
  };
}

module.exports = { canView, isActiveViewer, snapshot, lead, quote, booking };
