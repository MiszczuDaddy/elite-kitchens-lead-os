'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { canView, isActiveViewer, snapshot, lead, quote } = require('../lib/businessOverview');
const at = (iso) => ({ toMillis: () => Date.parse(iso) });
const auth = (token = {}) => ({ uid: 'viewer', token: { email_verified: true, email: 'viewer@example.test',
  firebase: { sign_in_provider: 'google.com' }, ...token } });

test('viewer must be the configured Firebase UID and a verified Google identity, never staff', () => {
  assert.equal(canView(auth(), 'viewer'), true);
  assert.equal(canView(auth(), ''), false);
  assert.equal(canView(auth(), 'other'), false);
  assert.equal(canView(null, 'viewer'), false);
  assert.equal(canView(auth({ staff: true }), 'viewer'), false);
  assert.equal(canView(auth(), 'viewer', ' staff@example.test , Viewer@Example.Test '), false);
  assert.equal(canView(auth({ email_verified: false }), 'viewer'), false);
  assert.equal(canView(auth({ firebase: { sign_in_provider: 'password' } }), 'viewer'), false);
});

test('a disabled, deleted or revoked viewer cannot refresh even with a previously valid token', () => {
  const record = { email: 'viewer@example.test', emailVerified: true, tokensValidAfterTime: '2026-12-07T10:00:00Z' };
  const token = { email: record.email, auth_time: Date.parse('2026-12-07T10:05:00Z') / 1000 };
  assert.equal(isActiveViewer(record, token), true);
  assert.equal(isActiveViewer(null, token), false);
  assert.equal(isActiveViewer({ ...record, disabled: true }, token), false);
  assert.equal(isActiveViewer({ ...record, tokensValidAfterTime: '2026-12-07T10:10:00Z' }, token), false);
  assert.equal(isActiveViewer(record, { ...token, email: 'other@example.test' }), false);
  assert.equal(isActiveViewer(record, { ...token, auth_time: undefined }), false);
});

test('projections return only expected fields and use the newer reply or relevant quote version', () => {
  assert.deepEqual(lead({ name: 'Fiona', phone: '123456789', lastMessage: 'private', inboxStatus: 'quoted',
    lastInboundAt: at('2026-12-01T10:00:00Z'), emailInboundAt: at('2026-12-02T10:00:00Z') }),
  { customer: 'Fiona', stage: 'quoted', lastReplyAt: '2026-12-02T10:00:00.000Z', updatedAt: null, project: null, area: null, budget: null,
    lastWhatsAppFrom: null, consultation: null, latestQuote: null, nextVisit: null });
  assert.equal(lead({ name: '+353123456789' }).customer, null);
  const fields = { ref: 'EK-0121', customerName: 'Fiona', summary: { dearest: { incVat: 19000 } },
    sent: { summary: { dearest: { incVat: 17000 } } }, acceptedOption: { incVat: 15000 }, phone: '123456789', notes: 'private' };
  assert.deepEqual(quote({ ...fields, status: 'sent' }),
    { customer: 'Fiona', ref: 'EK-0121', status: 'sent', totalInclVat: 17000, sentAt: null });
  assert.equal(quote({ ...fields, status: 'accepted' }).totalInclVat, 15000);
  assert.equal(quote({ ...fields, status: 'draft' }).totalInclVat, 19000);
});

test('the customer summary is made of labels and figures only, never a message, address or contact detail', () => {
  const l = lead({ name: 'Fiona', lastMessageDirection: 'in', consult: { needsBooking: true }, lastMessage: 'private words', phone: '353861234567' },
    { contact: { projectType: 'Full kitchen renovation', location: 'Swords', budget: '€15,000 - €20,000', notes: 'private', email: 'a@b.ie', address: '1 Main St' } });
  assert.deepEqual(l, { customer: 'Fiona', stage: 'inbox', lastReplyAt: null, updatedAt: null, project: 'Full kitchen renovation', area: 'Swords',
    budget: '€15,000–€20,000', lastWhatsAppFrom: 'customer', consultation: 'waiting to be booked', latestQuote: null, nextVisit: null });
  assert.equal(lead({ lastMessageDirection: 'out' }).lastWhatsAppFrom, 'you');
  const area = (v) => lead({}, { contact: { location: v } }).area, proj = (v) => lead({}, { contact: { projectType: v } }).project;
  assert.equal(area('Dublin 15'), 'Dublin 15');
  for (const bad of ['12 Main Street', 'Main Street, Swords', 'K67 X123', 'Swords 0861234567', 'me@x.ie', 'https://x.com', '<img src=x onerror=1>', 'x'.repeat(61), '']) {
    assert.equal(area(bad), null, 'area ' + bad);
    assert.equal(proj(bad), null, 'project ' + bad);
  }
  assert.equal(proj('Kitchen + utility room'), 'Kitchen + utility room');
  assert.equal(lead({}, { contact: { budget: 'depends, ring me on 0861234567' } }).budget, null);   // an unread budget is left out, not quoted
  assert.equal(lead({ projectType: 'Utility room' }, { contact: null }).project, 'Utility room');   // falls back to the conversation's own copy
});

// A small stand-in for Firestore: collections of {id, data}, equality filters, projections, the single batched contact read.
function fakeDb(sources, log = []) {
  const docsOf = (name, q) => (sources[name] || []).filter((d) => !q.where || q.where[1] !== '==' || d.data[q.where[0]] === q.where[2]);   // only equality is applied; the date range is asserted separately
  const db = {
    getAll: async (...args) => {
      const options = args.pop(); log.push({ getAll: args.map((r) => r.path), options });
      return args.map((r) => { const d = (sources.contacts || []).find((x) => 'contacts/' + x.id === r.path); return { exists: !!d, data: () => d && d.data }; });
    },
    doc: (path) => ({ path }),
    collection(source) {
      assert.ok(Object.hasOwn(sources, source), 'unexpected collection ' + source);
      const q = { source };
      log.push(q);
      const query = {
        where: (...a) => { q.where = a; return query; },
        orderBy: (...a) => { q.sort = a; return query; },
        select: (...a) => { q.fields = a; return query; },
        limit: (n) => { q.limit = n; return query; },
        get: async () => ({ docs: docsOf(source, q).slice(0, q.limit || Infinity).map((d) => ({ id: d.id || 'private', data: () => d.data })) }),
      };
      return query;
    },
  };
  return db;
}

test('every query is finite and projected; responses omit record IDs, numbers and stale cancelled visits', async () => {
  const sources = {
    conversations: Array.from({ length: 81 }, (_, i) => ({ id: '3538600000' + i, data: { name: 'Buyer' } })),
    quotes: [{ id: 'q1', data: { status: 'draft', phone: '35386000000', ref: 'EK-0001' } }],
    appointments: [{ id: 'a1', data: { status: 'cancelled' } }, { id: 'a2', data: { status: 'scheduled', customerName: 'Buyer',
      start: at('2026-12-12T10:00:00Z'), notes: 'private' } }],
    contacts: [],
  };
  const log = [];
  const now = new Date('2026-12-07T10:00:00Z');
  const view = await snapshot(fakeDb(sources, log), now);
  assert.equal(view.leads.length, 80);
  assert.deepEqual(view.truncated, { leads: true, quotes: false, bookings: false });
  assert.deepEqual(view.bookings, [{ customer: 'Buyer', start: '2026-12-12T10:00:00.000Z', end: null }]);
  const bookingQuery = log.find((q) => q.source === 'appointments' && q.sort);
  assert.deepEqual(bookingQuery.where, ['start', '>=', now]);
  const queries = log.filter((q) => q.source);
  assert.ok(queries.every((q) => q.fields && q.fields.length && !q.fields.some((f) => /phone$|notes|body|address|lastMessage$/.test(f))), 'a read selects a field it should not');
  assert.ok(queries.filter((q) => q.sort).every((q) => q.limit === 81));
  assert.equal(log.filter((q) => q.getAll).length, 1, 'contacts are read in one batch');
  assert.deepEqual(log.find((q) => q.getAll).options, { fieldMask: ['projectType', 'location', 'budget'] });
  assert.doesNotMatch(JSON.stringify(view), /private|3538600|35386000000/);
});

test("each customer row carries that customer's newest quote and next scheduled visit, found by phone but never shown", async () => {
  const sources = {
    conversations: [
      { id: '353861111111', data: { name: 'Fiona Byrne', inboxStatus: 'quoted', lastMessageDirection: 'in', lastInboundAt: at('2026-12-05T09:00:00Z'),
        consult: { needsBooking: true }, projectType: 'Utility room', lastMessage: 'secret message' } },
      { id: '353862222222', data: { name: 'Pat', inboxStatus: 'inbox', lastMessageDirection: 'out' } },
    ],
    contacts: [{ id: '353861111111', data: { projectType: 'Full kitchen renovation', location: 'Swords', budget: '15-20k', notes: 'secret note', address: '1 Hidden Road' } }],
    quotes: [
      { id: 'a', data: { phone: '353861111111', ref: 'EK-0100', status: 'declined', updatedAt: at('2026-10-01T10:00:00Z'), sent: { summary: { dearest: { incVat: 9000 } } } } },
      { id: 'b', data: { phone: '353861111111', ref: 'EK-0121', status: 'sent', updatedAt: at('2026-12-01T10:00:00Z'), sentAt: at('2026-12-01T10:00:00Z'),
        sent: { summary: { dearest: { incVat: 17000 } } } } },
      { id: 'c', data: { phone: '353862222222', ref: 'EK-0130', status: 'draft', updatedAt: at('2026-12-02T10:00:00Z') } },
    ],
    appointments: [
      { id: 'x', data: { phone: '353861111111', status: 'scheduled', type: 'site_visit', start: at('2026-12-20T10:00:00Z') } },
      { id: 'y', data: { phone: '353861111111', status: 'scheduled', type: 'consultation', start: at('2026-12-10T09:00:00Z') } },
      { id: 'z', data: { phone: '353861111111', status: 'cancelled', type: 'consultation', start: at('2026-12-08T09:00:00Z') } },
      { id: 'p', data: { phone: '353861111111', status: 'scheduled', type: 'consultation', start: at('2026-11-01T09:00:00Z') } },
    ],
  };
  const view = await snapshot(fakeDb(sources), new Date('2026-12-07T10:00:00Z'));
  const [fiona, pat] = view.leads;
  assert.deepEqual(fiona, { customer: 'Fiona Byrne', stage: 'quoted', lastReplyAt: '2026-12-05T09:00:00.000Z', updatedAt: null,
    project: 'Full kitchen renovation', area: 'Swords', budget: '€15,000–€20,000', lastWhatsAppFrom: 'customer', consultation: 'waiting to be booked',
    latestQuote: { ref: 'EK-0121', status: 'sent', totalInclVat: 17000, sentAt: '2026-12-01T10:00:00.000Z' },
    nextVisit: { type: 'Consultation', start: '2026-12-10T09:00:00.000Z' } });
  assert.deepEqual(pat, { customer: 'Pat', stage: 'inbox', lastReplyAt: null, updatedAt: null, project: null, area: null, budget: null,
    lastWhatsAppFrom: 'you', consultation: null, latestQuote: { ref: 'EK-0130', status: 'draft', totalInclVat: null, sentAt: null }, nextVisit: null });
  assert.doesNotMatch(JSON.stringify(view), /secret|Hidden|35386|1111111|2222222/);
});
