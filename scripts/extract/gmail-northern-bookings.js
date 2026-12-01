// Run inside a logged-in Gmail tab:
//   cdp.mjs ... run <gmail-tab> extract/gmail-northern-bookings.js '{"after":"2026/10/27"}'   (optional "before")
// Searches Northern booking-confirmation + e-ticket emails, opens each thread in place (hash routing,
// so this script keeps running), and returns one compact JSON record per booking with every leg's
// times, ticket type, per-ticket price, Unique Ticket Numbers and e-ticket PDF names. Also returns
// Northern's automated Delay Repay offers ("Automated Claim" emails) in the same range.
//
// Works with the guest window minimised: row text is read with textContent (Gmail leaves innerText
// empty in a hidden window) and message bodies fall back to an off-screen copy.
// Gmail shows at most 50 rows per page, so the range is searched in date windows that split in half
// whenever one fills a page; long lookbacks (16+ weeks) need no manual chunking.
async (arg) => {
  const after = arg?.after;
  if (!/^\d{4}\/\d{2}\/\d{2}$/.test(after || '')) return { error: 'Pass {"after":"YYYY/MM/DD"} (travel window start minus a few days for advance bookings).' };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(200); } return null; };
  const visible = sel => [...document.querySelectorAll(sel)].filter(e => e.offsetParent);
  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  const MONTHS = { January: 1, February: 2, March: 3, April: 4, May: 5, June: 6, July: 7, August: 8, September: 9, October: 10, November: 11, December: 12 };
  const SHORT = Object.fromEntries(Object.entries(MONTHS).map(([k, v]) => [k.slice(0, 3), k]));
  const iso = (d, mon, y) => `${y}-${String(MONTHS[mon]).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const ms = d => Date.UTC(...d.split('/').map((n, i) => Number(n) - (i === 1 ? 1 : 0)));
  const gd = t => new Date(t).toISOString().slice(0, 10).replace(/-/g, '/');
  const account = (document.title.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) || [])[0] || null;

  // 1. Search one date window. Detect the new result list by content: every visible row matches the
  // subject pattern (stale inbox rows do not), or Gmail's "no messages matched" notice is showing.
  let lastIds = '';
  const search = async (q, subjectRe) => {
    location.hash = '#search/' + encodeURIComponent(q);
    const empty = () => visible('td.TC, [role=main] .ae4').some(e => /No messages matched/i.test(e.textContent))
      || [...document.querySelectorAll('[role=main]')].some(e => e.offsetParent && /No messages matched your search/i.test(e.textContent) && !visible('tr.zA').length);
    const ready = () => {
      const v = visible('tr.zA');
      if (!v.length) return empty() && 'empty';
      const ids = v.map(r => r.querySelector('[data-legacy-thread-id]')?.dataset.legacyThreadId).join();
      return ids !== lastIds && v.every(r => subjectRe.test(r.textContent)) && 'rows';
    };
    const state = await until(ready, 15000);
    if (!state) return null;
    if (state === 'empty') return [];
    await sleep(800); // let the result list settle
    const rows = visible('tr.zA').map(r => ({
      id: r.querySelector('[data-legacy-thread-id]')?.dataset.legacyThreadId,
      subject: norm((r.querySelector('.bog') || r).textContent),
    })).filter(r => r.id);
    lastIds = rows.map(r => r.id).join();
    return rows;
  };
  // Search [from, to) in windows; any window that fills a page (50 rows) is split in half.
  const searchRange = async (base, subjectRe) => {
    const out = new Map(), notes = [];
    const end = arg.before ? ms(arg.before) : Date.now() + 2 * 864e5;
    const queue = [];
    for (let t = ms(after); t < end; t += 28 * 864e5) queue.push([t, Math.min(t + 28 * 864e5, end)]);
    while (queue.length) {
      const [a, b] = queue.shift();
      const rows = await search(`${base} after:${gd(a)} before:${gd(b)}`, subjectRe);
      if (rows === null) { notes.push(`No results (or they did not load) for ${gd(a)}–${gd(b)}; if you expected bookings then, rerun with that range.`); continue; }
      if (rows.length >= 50 && b - a > 864e5) { const mid = a + Math.floor((b - a) / 864e5 / 2) * 864e5; queue.unshift([a, mid], [mid, b]); continue; }
      if (rows.length >= 50) notes.push(`50+ emails on ${gd(a)}; some may be missing.`);
      rows.forEach(r => out.set(r.id, r));
    }
    return { rows: [...out.values()], notes };
  };

  const q = 'from:Northern (subject:"Your etickets" OR subject:"booking confirmation")';
  const { rows, notes } = await searchRange(q, /etickets|booking confirmation/i);
  if (!rows.length) return { account, query: q, bookings: [], note: notes[0] || 'No matching emails. Check the account and date range.' };
  const warn = notes.length ? notes.join(' ') : undefined;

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
    if (el.offsetParent && el.innerText.trim()) return el.innerText; // empty while the window is minimised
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

  // 4. Automated Delay Repay offers. Northern emails these when it detects a delay; they are NOT claims
  // until accepted via the link, and only a portal account using this retail email can accept them.
  // The email gives date, stations and amount but no departure time.
  const offers = [];
  const off = await searchRange('subject:"Northern Delay Repay - Automated Claim"', /Automated Claim/i);
  for (const r of off.rows) {
    const { text } = await read(r.id, /entitling you to/, false);
    const t = norm(text);
    const m = t.match(/on \w{3}, (\d{1,2}) (\w{3}) (\d{4}) between (.+?) and (.+?)\. /);
    offers.push({
      ref: (r.subject.match(/NT-[\d-]+/) || t.match(/NT-\d{4}-\d{3}-\d{3}/) || [])[0],
      date: m && SHORT[m[2]] ? iso(m[1], SHORT[m[2]], m[3]) : null,
      from: m?.[4], to: m?.[5],
      amount: Number((t.match(/entitling you to £([\d.]+)/) || [])[1]) || null,
      link: (t.match(/https:\/\/delayrepay\.northernrailway\.co\.uk\/adr\/retrieve\/\S+/) || [])[0] || null,
      thread: r.id,
    });
  }

  location.hash = '#inbox';
  return {
    account, query: q, warn, bookings, offers,
    unpairedEtickets: etickets.filter(e => !bookings.some(b => b.eticketThread === e.thread)).map(e => e.thread),
  };
}
