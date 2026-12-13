// 13 Dec 2026, a real chat (names changed): the customer answered our welcome with "I do not have any kitchen at all." and the automatic receptionist replied "Lovely, a new kitchen sounds great. Would you
// like us to call out and have a look at your space?" (the project in that line is read from the lead form, not from what she said). A customer who says they have no kitchen or house, that they never
// enquired, or that it is the wrong number now gets NOTHING sent: the chat is handed to the owner at once, with a push and the reason, and the receptionist stays out. Real Firestore emulator; the
// "model" and "WhatsApp" are fakes. The rule itself is unit tested in ai-schedule.test.js.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const ai = require('../lib/ai');
const REC = require('../lib/aiReceptionist');

initializeApp({ projectId: 'demo-leados' });
const db = getFirestore();
const PROJECT = 'demo-leados', OWNERS = 'thomas@example.com', actor = { kind: 'staff', id: 'thomas@example.com' };
const NOW = Date.UTC(2026, 9, 13, 10, 0), ts = (ms) => Timestamp.fromMillis(ms);       // 11:00 in Ireland
const PH = '353871110031', USAGE = { input: 3000, output: 200, cacheRead: 0, cacheWrite: 0 };
const fake = (r) => { const m = { name: 'fake', calls: [], async complete() { m.calls.push(1); return { text: '', toolCalls: [], stopReason: 'end_turn', usage: USAGE, ...r }; } }; return m; };
// the model's labels for this kind of message, as the live receptionist produced them: a new enquiry, project opener chosen
const decision = (over = {}) => ({ toolCalls: [{ id: 'd1', name: 'reply_decision', input: { reply: '', intent: 'new_enquiry', wantsConsultation: false, ack: 'project', schedule: { preference: null, opener: '' }, newFacts: [], handover: { needed: false, reason: null }, ...over } }], stopReason: 'tool_use' });
const fakeWa = () => { const w = { sent: [], async sendText(to, body) { w.sent.push({ to, body }); return 'wamid.AUTO' + w.sent.length; } }; return w; };
const fakePush = () => { const p = { events: [], async notify(ev) { p.events.push(ev); } }; return p; };
const checked = () => db.doc('aiSettings/modelCheck').set(Object.fromEntries(Object.entries(ai.MODELS).map(([k, m]) => [k, { id: m.id, ok: true, name: m.label, lifecycle: 'active', at: ts(NOW) }])));
const on = async () => { await checked(); await db.doc('aiSettings/current').set({ enabled: true, customerDataApproved: true, replyAssistant: true, autoReply: true, monthlyCapEur: 15, dailyCapEur: 2 }); };
const rec = async () => (await db.doc('conversations/' + PH).get()).data().receptionist;
const deps = (model, wa, push) => ({ db, wa, model, owners: OWNERS, push });
// a lead from the form (project "Kitchen"), our welcome template sent, then the customer's reply
async function chat(body) {
  await db.doc('contacts/' + PH).set({ phone: PH, name: 'Anne O Mahony', projectType: 'Kitchen', createdAt: ts(NOW - 9e8) });
  await db.doc('conversations/' + PH).set({ phone: PH, name: 'Anne O Mahony', inboxStatus: 'inbox', createdAt: ts(NOW - 9e8), updatedAt: ts(NOW - 1e6), lastMessageDirection: 'out', lastMessageType: 'template' });
  await db.collection(`conversations/${PH}/messages`).add({ direction: 'out', type: 'template', body: '[template: welcoming_message_v_2_] Hi Anne, thanks for your enquiry with Elite Kitchens. Would you like us to arrange a free home consultation to go through your ideas?', createdAt: ts(NOW - 900e3) });
  await ai.setReceptionist({ db, owners: OWNERS }, actor, { phone: PH, on: true }, { nowMs: NOW - 600e3 });
  await db.collection(`conversations/${PH}/messages`).add({ direction: 'in', type: 'text', body, createdAt: ts(NOW - 120e3) });
  await db.doc('conversations/' + PH).update({ lastInboundAt: ts(NOW - 120e3), lastMessageDirection: 'in' });
}
beforeEach(async () => { await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' }); await on(); });

test('LIVE 13 Dec: "I do not have any kitchen at all." gets NO reply: the owner is told at once, the reason is shown, and the receptionist stays out', async () => {
  await chat('I do not have any kitchen at all .');
  const w = fakeWa(), p = fakePush();
  assert.equal(await REC.processChat(deps(fake(decision()), w, p), PH, NOW), 'handed_over');
  assert.equal(w.sent.length, 0, 'nothing is said to the customer');
  assert.deepEqual(p.events.map((e) => [e.kind, e.phone]), [['handover', PH]], 'the owner is told, once');
  assert.match((await rec()).paused, /no kitchen or house: may not be a real lead/, 'the reason is on the chat');
  // her next message ("I do not have any house") is not answered either: the chat is the owner's now
  await db.collection(`conversations/${PH}/messages`).add({ direction: 'in', type: 'text', body: 'I do not have any house', createdAt: ts(NOW + 60e3) });
  await db.doc('conversations/' + PH).update({ lastInboundAt: ts(NOW + 60e3), lastMessageDirection: 'in' });
  assert.equal(await REC.processChat(deps(fake(decision()), w, p), PH, NOW + 200e3), 'paused');
  assert.equal(w.sent.length, 0);
});

test('never enquired and wrong number are handed over in silence too', async () => {
  for (const [said, why] of [['I did not enquire about anything', /did not enquire/], ['Sorry, wrong number', /wrong number or wrong person/]]) {
    await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' }); await on();
    await chat(said);
    const w = fakeWa(), p = fakePush();
    assert.equal(await REC.processChat(deps(fake(decision()), w, p), PH, NOW), 'handed_over', said); assert.equal(w.sent.length, 0, said); assert.equal(p.events.length, 1, said); assert.match((await rec()).paused, why, said);
  }
});

test('the same chat with an ordinary reply is answered as before: the project line and the offer of a visit', async () => {
  await chat('Hi, I want a new kitchen, shaker style');
  const w = fakeWa(), p = fakePush();
  await REC.processChat(deps(fake(decision()), w, p), PH, NOW);
  assert.equal(w.sent.length, 1); assert.match(w.sent[0].body, /Lovely, a new kitchen sounds great/); assert.match(w.sent[0].body, /call out and have a look at your space/); assert.equal(p.events.length, 0);
});
