// Run inside a logged-in Gmail tab:  cdp.mjs ... run <gmail-tab> extract/gmail-northern-bookings.js '{"after":"2026/10/27"}'
// Searches Northern booking-confirmation + e-ticket emails, opens each thread in place (hash routing,
// so this script keeps running), and returns one compact JSON record per booking with every leg's
// times, ticket type, per-ticket price, Unique Ticket Numbers and e-ticket PDF names.
async (arg) => {
  const after = arg?.after;
  if (!after) return { error: 'Pass {"after":"YYYY/MM/DD"} (travel window start minus a few days for advance bookings).' };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(200); } return null; };
  const visible = sel => [...document.querySelectorAll(sel)].filter(e => e.offsetParent);
  const MONTHS = { January: 1, February: 2, March: 3, April: 4, May: 5, June: 6, July: 7, August: 8, September: 9, October: 10, November: 11, December: 12 };
  const iso = (d, mon, y) => `${y}-${String(MONTHS[mon]).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

  // 1. Search (from:Northern matches the sender name; the address differs from the claims mailer).
  const q = `from:Northern (subject:"Your etickets" OR subject:"booking confirmation") after:${after}`;
  location.hash = '#search/' + encodeURIComponent(q);
  // Gmail rewrites the hash (spaces → '+'), so detect the results by content: every visible row matches.
  const isResults = () => { const v = visible('tr.zA'); return v.length && v.every(r => /etickets|booking confirmation/i.test(r.innerText)); };
  if (!await until(isResults, 15000)) {
    return { query: q, bookings: [], note: 'No matching emails (or results did not load). Check the account and date range.' };
  }
  await sleep(800); // let the result list settle
  const rows = visible('tr.zA').map(r => ({
    id: r.querySelector('[data-legacy-thread-id]')?.dataset.legacyThreadId,
    subject: (r.querySelector('.bog') || r).innerText.trim(),
  })).filter(r => r.id);
  const warn = rows.length >= 50 ? 'Gmail shows 50 results per page; some bookings may be on page 2. Narrow "after".' : undefined;

  // 2. Open a thread and return the text of the message containing `marker`. Threads that also hold a
  // forwarded copy collapse the original, so search every message body (hidden ones still have text).
  const read = async (id, marker, wantFiles) => {
    location.hash = '#inbox/' + id;
    await until(() => location.hash.endsWith(id) && document.querySelector('.a3s'), 15000);
    await until(() => [...document.querySelectorAll('.a3s')].some(e => marker.test(e.innerText)), 5000);
    if (wantFiles) await until(() => document.querySelector('[download_url]'), 4000); // chips render late
    await sleep(300);
    const body = [...document.querySelectorAll('.a3s')].filter(e => marker.test(e.innerText)).pop() || visible('.a3s').pop();
    const files = [...new Set([...document.querySelectorAll('[download_url]')]
      .map(e => e.getAttribute('download_url').split(':')[1]).filter(Boolean))];
    return { text: body ? textOf(body).replace(/\u00a0/g, ' ') : '', files };
  };
  // innerText of a collapsed (hidden) message has no line breaks; render a copy off-screen instead.
  const textOf = el => {
    if (el.offsetParent) return el.innerText;
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;left:-99999px;top:0;width:800px';
    const copy = el.cloneNode(true);
    // Gmail hides collapsed/quoted parts via classes; strip them so the copy lays out normally.
    [copy, ...copy.querySelectorAll('[class]')].forEach(n => n.removeAttribute('class'));
    box.appendChild(copy);
    document.body.appendChild(box);
    const t = box.innerText; box.remove(); return t;
  };
  const lines = t => t.split('\n').map(s => s.trim()).filter(Boolean);

  // Booking confirmation: per-direction stops, ticket type, passengers; order details give per-ticket prices.
  const parseBooking = text => {
    const L = lines(text);
    const txDate = text.match(/Transaction Date:\s*\d{1,2} (\w+) (\d{4})/);
    // Year for a heading without one: the booking's year, or the next year if travel month is earlier.
    const yearFor = mon => !txDate ? new Date().getFullYear()
      : Number(txDate[2]) + (MONTHS[mon] < MONTHS[txDate[1]] ? 1 : 0);
    const legs = [];
    let cur = null, inOrder = false, orderDir = null;
    for (let i = 0; i < L.length; i++) {
      const s = L[i];
      // Return trips print "Outbound Wednesday 25 November, 2026"; one-way trips omit the year.
      const head = s.match(/^(Outbound|Return) \w+ (\d{1,2}) (\w+)(?:, (\d{4}))?$/);
      if (head && MONTHS[head[3]] && !inOrder) { cur = { dir: head[1].toLowerCase(), date: iso(head[2], head[3], head[4] || yearFor(head[3])), stops: [], passengers: 0 }; legs.push(cur); continue; }
      if (/^Order details$/.test(s)) { inOrder = true; cur = null; continue; }
      if (inOrder) {
        if (/^(Outbound|Return)$/.test(s)) { orderDir = s.toLowerCase(); continue; }
        const item = s.match(/^(?:(\d+) × )?(Adult|Child) - (.+?)(?: - \[(.+)\])?$/);
        if (item && /^£\d/.test(L[i + 1] || '')) {
          // One-way bookings list the item without an "Outbound" label.
          const leg = orderDir ? legs.find(l => l.dir === orderDir) : legs.length === 1 ? legs[0] : null;
          if (leg) { leg.ticketType = item[3]; leg.railcard = item[4] || null; leg.pricePerTicket = Number(L[i + 1].slice(1)); leg.ticketCount = Number(item[1] || 1); }
          continue;
        }
        const tx = s.match(/^Total amount:\s*£([\d.]+)/); if (tx) legs.total = Number(tx[1]);
        continue;
      }
      if (!cur) { const tx = s.match(/^Transaction ID:$/) && L[i + 1]; if (tx) legs.txId = tx; continue; }
      const stop = s.match(/^(\d{2}:\d{2}) (.+)$/); if (stop) { cur.stops.push({ time: stop[1], station: stop[2] }); continue; }
      const ch = s.match(/(\d+) changes?$/); if (ch) cur.changes = Number(ch[1]);
      const pax = s.match(/^(\d+)x (Adult|Child)$/); if (pax) cur.passengers += Number(pax[1]);
      if (/^m-tickets and etickets/.test(s)) cur = null;
    }
    const txId = (text.match(/Transaction ID:\s*(\d+)/) || [])[1];
    return {
      txId, total: legs.total ?? Number((text.match(/Total amount:\s*£([\d.]+)/) || [])[1]),
      legs: legs.map(l => ({
        dir: l.dir, date: l.date, from: l.stops[0]?.station, dep: l.stops[0]?.time,
        to: l.stops.at(-1)?.station, arr: l.stops.at(-1)?.time, changes: l.changes ?? 0,
        interchanges: l.stops.slice(1, -1).map(s => s.station), passengers: l.passengers || l.ticketCount || 1,
        ticketType: l.ticketType, railcard: l.railcard, pricePerTicket: l.pricePerTicket,
      })),
    };
  };

  // E-ticket email: Unique Ticket Numbers per direction.
  const parseEtickets = text => {
    const out = {}; let dir = null;
    for (const s of lines(text)) {
      const h = s.match(/^(Outbound|Return) \w+ \d{1,2} \w+$/); if (h) { dir = h[1].toLowerCase(); out[dir] = []; continue; }
      const u = s.match(/^(?:Adult|Child) \d+, .+: ([A-Z0-9]{8,})$/); if (u && dir) out[dir].push(u[1]);
    }
    return out;
  };

  const bookings = [], etickets = [];
  for (const r of rows) {
    const isBooking = /booking confirmation/i.test(r.subject);
    const { text, files } = await read(r.id, isBooking ? /Order details/ : /Unique Ticket Numbers/, !isBooking);
    if (isBooking) bookings.push({ thread: r.id, subject: r.subject, ...parseBooking(text) });
    else if (/etickets/i.test(r.subject)) {
      const m = r.subject.match(/Your etickets to (.+?) \w+day (\d{1,2}) (\w+)/);
      etickets.push({ thread: r.id, to: m?.[1], day: m?.[2], month: m?.[3], utns: parseEtickets(text), files });
    }
  }

  // 3. Pair each booking with its e-ticket email (same outbound destination + date).
  for (const b of bookings) {
    const out = b.legs.find(l => l.dir === 'outbound') || b.legs[0];
    if (!out) { b.eticketThread = null; b.parseError = 'No journey legs found; read this email manually.'; continue; }
    const [, mm, dd] = out.date.split('-').map(Number);
    const e = etickets.find(e => e.to === out.to && Number(e.day) === dd && MONTHS[e.month] === mm);
    b.eticketThread = e?.thread ?? null;
    for (const l of b.legs) {
      l.utns = e?.utns[l.dir] ?? [];
      // PDFs are named after each leg's destination, e.g. Burnage_25_Nov_2026.pdf / Adult_1_Burnage_...pdf
      const key = l.to.replace(/[^A-Za-z]/g, '');
      l.pdfs = (e?.files ?? []).filter(f => f.replace(/^(Adult|Child)_\d+_/, '').startsWith(key + '_'));
    }
    delete b.subject;
  }
  location.hash = '#inbox';
  return { query: q, warn, bookings, unpairedEtickets: etickets.filter(e => !bookings.some(b => b.eticketThread === e.thread)).map(e => e.thread) };
}
