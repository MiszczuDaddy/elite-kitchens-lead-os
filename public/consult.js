'use strict';
// Elite Kitchens Lead OS: consultation requests waiting for a person (Phase 9 R2b, docs/AI.md). When the consultation flow has handed a customer over, this shows
//   * a card at the top of that customer's chat: what days and times they prefer (real dates), their own words, the latest messages, and two buttons,
//   * a "Needs booking" count on the Inbox (a filter above the list, and a badge on the Inbox item on wide screens),
//   * the "Book appointment" button, which opens the EXISTING booking form with this customer selected.
// It books nothing, sends nothing and confirms nothing: you choose the time and press Book in the normal form. The card goes away by itself once the customer has an appointment
// still to come, or when you press "Not needed". Everything shown is drawn as plain text. Loaded after app.js (shares its helpers). If anything here fails, the inbox works as before.
window.CONSULT = (() => {
  const M = window.ConsultModel;
  const C = { booked: null, unsub: null, filter: false, busy: false, error: '', openFor: null };          // openFor: the customer whose Details are open (every other customer's card starts closed)
  const today = () => dayKey(new Date());
  const reqOf = (conv) => M.requestOf(conv, C.booked, today());
  const has = (conv) => !!reqOf(conv);
  const count = () => M.countOf(S.convs, C.booked, today());

  // Appointments still to come, for every customer: one small listener (a plain range on `start`, so no extra index). Until it has answered, no card is shown.
  function start() {
    if (C.unsub) return;
    const from = firebase.firestore.Timestamp.fromMillis(Date.now() - 8 * 60 * 60000);       // appointments last at most eight hours
    C.unsub = db.collection('appointments').where('start', '>=', from).orderBy('start').limit(400).onSnapshot((snap) => {
      C.booked = M.bookedPhones(snap.docs.map((d) => d.data()), Date.now()); render(); if (window.renderList) renderList();
    }, () => { if (C.unsub) { C.unsub(); C.unsub = null; } C.booked = null; render(); });
  }
  function stop() { if (C.unsub) { C.unsub(); C.unsub = null; } C.booked = null; C.filter = false; C.error = ''; C.busy = false; render(); }

  function render() {
    const n = count(), bar = $('consult-bar'), btn = $('consult-filter'), badge = $('consult-badge');
    if (!n) C.filter = false;                                                // nothing left to show: back to the normal list
    bar.hidden = !n; $('consult-count').textContent = n; btn.setAttribute('aria-pressed', String(C.filter));
    badge.hidden = !n; badge.textContent = n > 9 ? '9+' : n;
    drawCard();
  }
  // MINIMAL (27 Nov 2026): a request is one short block: what they asked for (their preferred days and times, two lines at most), Book appointment, Not needed and a "More" link. Everything else (since when, the
  // project and place, their own words, the latest messages, the reassurance that nothing is booked) is behind "More", closed until asked for. On a phone it is about 100px tall instead of up to 42% of the screen.
  function drawCard() {
    const box = $('consult-card'), conv = S.selected ? S.convs.find((c) => c.id === S.selected) : null, r = conv ? reqOf(conv) : null;
    if (!r) { box.hidden = true; box.replaceChildren(); C.error = ''; return; }
    const line = el('div', 'consult-line'); line.append(el('strong', 'consult-title', 'Consultation'), document.createTextNode(' '), el('span', 'consult-pref-text', r.noPreference ? 'no day or time given' : r.text));
    const bar = el('div', 'consult-actions'), book = el('button', 'btn btn-primary btn-sm', 'Book appointment'), no = el('button', 'btn btn-ghost btn-sm', 'Not needed'), more = el('button', 'consult-more', C.openFor === r.phone ? 'Less' : 'More');
    book.type = no.type = more.type = 'button'; book.disabled = !window.APPT || !APPT.openBook; no.disabled = C.busy;
    const isOpen = C.openFor === r.phone; more.setAttribute('aria-expanded', String(isOpen)); more.setAttribute('aria-controls', 'consult-detail');
    book.onclick = () => { if (window.APPT && APPT.openBook) APPT.openBook(r.phone, r.bookOn, r.bookAt); };
    no.onclick = () => dismiss(r.phone);
    more.onclick = () => { C.openFor = isOpen ? null : r.phone; drawCard(); };
    bar.append(book, no, more);
    const parts = [line, bar];
    if (C.error) parts.splice(1, 0, el('p', 'reply-err', C.error));
    if (isOpen) {
      const d = el('div', 'consult-detail'); d.id = 'consult-detail';
      const facts = [conv.projectType, conv.location].filter(Boolean).join(' · ');
      d.append(el('div', 'consult-meta', 'Waiting for you to book' + (r.since ? ' since ' + listTime(r.since) : '')));
      if (facts) d.append(el('div', 'consult-meta', facts));
      d.append(el('div', 'reply-label', 'Preferred days and times'), el('div', 'consult-pref-text', r.noPreference ? 'None given. They did not say when suits, so please get in touch to arrange a time.' : r.text));
      if (!r.noPreference && r.customerWords) d.append(el('div', 'consult-meta', 'Their words: "' + r.customerWords + '"'));
      const rows = M.excerpt(S.msgs, 4), msgs = el('div', 'consult-msgs'); msgs.append(el('div', 'reply-label', 'Latest messages'));
      if (rows.length) for (const m of rows) msgs.append(el('div', 'consult-msg' + (m.mine ? ' mine' : ''), (m.mine ? 'You: ' : 'Customer: ') + m.text)); else msgs.append(el('div', 'consult-meta', 'No messages loaded yet.'));
      d.append(msgs, el('p', 'consult-note', 'Nothing is booked or confirmed yet. You choose the time; the customer hears nothing until you message them.'));
      parts.push(d);
    }
    box.classList.toggle('open', isOpen); box.replaceChildren(...parts);
    box.hidden = false;
  }
  async function dismiss(phone) {
    if (C.busy) return;
    C.busy = true; C.error = ''; drawCard();
    try { await call('aiDismissConsult')({ phone }); } catch (e) { C.error = (e && e.message ? e.message : 'Could not clear this.').replace(/^(functions\/)?[\w-]+:\s*/, '').slice(0, 200); }
    C.busy = false; drawCard();                                              // the card itself goes when the conversation list updates
  }
  $('consult-filter').onclick = () => { C.filter = !C.filter; (typeof listScroller === 'function' ? listScroller() : $('list')).scrollTop = 0; if (window.renderList) renderList(); render(); };
  return Object.assign(C, { start, stop, render, has, count });
})();
