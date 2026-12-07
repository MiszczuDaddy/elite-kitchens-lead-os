'use strict';

(() => {
  const app = firebase.initializeApp(firebase.app().options, 'business-overview');
  const auth = app.auth();
  const readOverview = app.functions('europe-west1').httpsCallable('businessOverview', { timeout: 20000 });
  const $ = (id) => document.getElementById(id);
  const main = $('overview'), status = $('status'), signIn = $('sign-in'), reload = $('refresh'), signOut = $('sign-out');
  const date = new Intl.DateTimeFormat('en-IE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Dublin' });
  const euro = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });
  const stages = { inbox: 'New lead', booked: 'Booked', quoted: 'Quoted', won: 'Won', closed: 'Closed' };
  const cellDate = (value) => value ? date.format(new Date(value)) : '—';
  let request = 0;

  function element(tag, value) {
    const node = document.createElement(tag);
    if (value != null) node.textContent = value;
    return node;
  }
  function section(title, cols, rows, truncated) {
    const s = element('section'), scroller = element('div'), t = element('table'), head = t.createTHead().insertRow();
    scroller.className = 'scroll';
    s.append(element('h2', title));
    cols.forEach((value) => { const th = element('th', value); th.scope = 'col'; head.append(th); });
    const body = t.createTBody();
    rows.forEach((row) => {
      const tr = body.insertRow();
      row.forEach((value) => tr.append(element('td', value ?? '—')));
    });
    if (rows.length) { scroller.append(t); s.append(scroller); }
    else s.append(element('p', 'No records in this view.'));
    if (truncated) s.append(element('p', 'Only the most relevant records in this limited view are shown.'));
    return s;
  }

  async function load() {
    const id = ++request;
    main.replaceChildren();
    main.hidden = true;
    reload.disabled = true;
    status.textContent = 'Reading Elite OS…';
    try {
      const { data } = await readOverview({});
      if (id !== request || !auth.currentUser) return;
      main.replaceChildren(
        section('Customers (most recent activity)', ['Customer', 'Stage', 'Project', 'Area', 'Budget', 'Last WhatsApp from', 'Last customer reply', 'Consultation',
          'Newest quote', 'Next visit'],
          data.leads.map((r) => [r.customer, stages[r.stage], r.project, r.area, r.budget, r.lastWhatsAppFrom, cellDate(r.lastReplyAt), r.consultation,
            r.latestQuote ? [r.latestQuote.ref, r.latestQuote.status, r.latestQuote.totalInclVat == null ? null : euro.format(r.latestQuote.totalInclVat)]
              .filter(Boolean).join(' · ') : null,
            r.nextVisit ? [r.nextVisit.type, cellDate(r.nextVisit.start)].filter(Boolean).join(' · ') : null]), data.truncated.leads),
        section('Recent quotes', ['Customer', 'Quote', 'Status', 'Total incl. VAT¹', 'Sent'],
          data.quotes.map((r) => [r.customer, r.ref, r.status, r.totalInclVat == null ? null : euro.format(r.totalInclVat), cellDate(r.sentAt)]), data.truncated.quotes),
        section('Upcoming bookings', ['Customer', 'Starts', 'Ends'],
          data.bookings.map((r) => [r.customer, cellDate(r.start), cellDate(r.end)]), data.truncated.bookings),
        element('p', '¹ Accepted option for accepted quotes; otherwise the highest option shown on the relevant version.')
      );
      status.textContent = 'Read at ' + cellDate(data.asOf) + ' (Irish time). Up to ' + data.limit + ' records per section.';
      main.hidden = false;
    } catch (error) {
      if (id !== request) return;
      status.textContent = error?.code === 'functions/permission-denied'
        ? 'This Google account hasn’t been approved for the overview.'
        : 'Elite OS could not load the overview. Try refreshing.';
    } finally {
      if (id === request) reload.disabled = false;
    }
  }

  signIn.addEventListener('click', async () => {
    signIn.disabled = true;
    try {
      await auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL);
      await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
    } catch {
      status.textContent = 'Google sign-in did not finish. Please try again.';
    } finally {
      signIn.disabled = false;
    }
  });
  reload.addEventListener('click', load);
  signOut.addEventListener('click', () => auth.signOut().catch(() => { status.textContent = 'Sign-out failed. Try again.'; }));
  auth.onAuthStateChanged((user) => {
    request++;
    main.replaceChildren();
    main.hidden = true;
    signIn.hidden = !!user;
    reload.hidden = signOut.hidden = !user;
    if (user) void load();
    else status.textContent = 'Sign in with the separate Google account approved for this view.';
  });
})();
