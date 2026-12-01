#!/usr/bin/env node
// Historical actual arrival times for booked legs, via Recent Train Times (public HTML, no login,
// no browser). It covers the whole 28-day Delay Repay window (in practice about 6-7 weeks back); older
// dates come back as outOfRange. Realtime Trains' free tier only goes back about a week. Only public
// journey details (stations, dates, times) are sent.
//
// Usage: train-times.mjs FROM,TO,YYYY-MM-DD,HH:MM [FROM,TO,YYYY-MM-DD,HH:MM ...]
//   FROM/TO: CRS code (BNA), station name (Burnage) or "Burnage (BNA)". Prints one JSON line per leg.
//
// The site rate-limits searches hard (bursts get HTTP 429 and the block can last a while), so:
//   * legs are grouped by route and each route is fetched ONCE for its whole date range
//     (the site shows one actual-arrival column per day), i.e. requests = number of distinct routes;
//   * requests are spaced 3s apart, a 429 is retried twice, then the leg is reported as an error.
// Always pass every leg in one call. Exit code 0 = all found, 2 = some not found or errored.

const legs = process.argv.slice(2).map(a => a.split(',').map(s => s.trim()));
if (!legs.length || legs.some(l => l.length !== 4 || !/^\d{4}-\d{2}-\d{2}$/.test(l[2]) || !/^\d{2}:\d{2}$/.test(l[3]))) {
  console.error('Usage: train-times.mjs FROM,TO,YYYY-MM-DD,HH:MM [...]   e.g. BNA,MAN,2026-10-29,08:18');
  process.exit(1);
}

const BASE = 'https://www.recenttraintimes.co.uk/Home/Search';
const UA = { 'User-Agent': 'Mozilla/5.0 (Macintosh) delay-repay-audit' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const strip = h => h.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const ukDate = iso => iso.split('-').reverse().join('/');
const names = new Map(); // input (upper-cased) -> "Name (CRS)"
let lastRequest = 0;

async function get(params) {
  const u = `${BASE}?${new URLSearchParams({
    Op: 'Srch', TimTyp: 'D', TimDay: 'A', Days: 'Al', TimPer: 'Cu', ShwTim: 'AvAr', TOC: 'All', ArrSta: '5',
    MetAvg: 'Mea', MetSpr: 'RT', MxScDu: '', MxSvAg: '', MnScCt: '', ...params,
  })}`;
  for (let attempt = 0; ; attempt++) {
    const wait = lastRequest + 3000 - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequest = Date.now();
    const r = await fetch(u, { headers: UA });
    if (r.status === 429 && attempt < 2) {
      await sleep(Math.max(Number(r.headers.get('retry-after')) * 1000 || 0, 20000 * (attempt + 1)));
      continue;
    }
    if (!r.ok) throw new Error(r.status === 429 ? 'HTTP 429 (rate limited; retry these legs later)' : `HTTP ${r.status}`);
    return r.text();
  }
}

// An unrecognised name or bare CRS returns a candidate list; pick the exact match.
function resolveName(html, input) {
  if (/\([A-Z]{3}\)$/.test(input)) return input;
  const key = input.toUpperCase();
  if (names.has(key)) return names.get(key);
  const cands = [...strip(html).matchAll(/([A-Z][A-Za-z.'&\- ]+? \(([A-Z]{3})\))/g)].map(x => ({ full: x[1].trim(), crs: x[2] }));
  const hit = /^[A-Z]{3}$/.test(input) ? cands.find(c => c.crs === input)
    : cands.find(c => c.full.replace(/ \([A-Z]{3}\)$/, '').toUpperCase() === key);
  if (hit) names.set(key, hit.full);
  return hit?.full ?? null;
}

// One search per route covering every date its legs need (one actual-arrival column per day).
async function fetchRoute(from, to, dates) {
  const sorted = [...dates].sort();
  const days = Math.round((Date.parse(sorted.at(-1)) - Date.parse(sorted[0])) / 864e5) + 1;
  // The day columns start a day after dtTo, so ask for a couple of extra columns to reach dtFr.
  const params = { dtFr: ukDate(sorted[0]), dtTo: ukDate(sorted.at(-1)), MxArCl: String(days + 2) };
  let fr = names.get(from.toUpperCase()) || from, too = names.get(to.toUpperCase()) || to;
  let html = await get({ ...params, Fr: fr, To: too });
  if (/select the station from the list/i.test(html)) {
    fr = resolveName(html, from); too = resolveName(html, to);
    if (!fr || !too) throw new Error(`Could not resolve stations ${from}/${to}; pass "Name (CRS)".`);
    html = await get({ ...params, Fr: fr, To: too });
  }
  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
    .map(r => [...r[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map(c => strip(c[1])));
  // Header row: "" | d XXX | a YYY | Dur | % | Average | <one column per day, newest first>.
  // Days in the newest month read "Sat 21"; earlier months read "Sa 31/10". Columns are consecutive
  // days, so anchor on a column with a month (or the newest month) and count from there.
  // The two newest columns may read "Today" / "Yesterday" (UK date).
  const dayCell = /^(?:[A-Z][a-z]{1,2} (\d{2})(?:\/(\d{2}))?|Today|Yesterday)$/;
  const header = rows.find(c => c.some(x => /^d [A-Z]{3}$/.test(x)) && c.some(x => dayCell.test(x)));
  if (!header) throw new Error('Results table not found (layout changed, no services in range, or an error page).');
  const cols = header.flatMap((x, i) => {
    const m = x.match(dayCell);
    return m ? [{ i, label: x, day: m[1] && Number(m[1]), month: m[2] && Number(m[2]) }] : [];
  });
  const ukToday = Date.parse(new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' }));
  const [endY, endM] = sorted.at(-1).split('-').map(Number);
  let k = cols.findIndex(c => c.label === 'Today'), anchor = ukToday;
  if (k < 0) { k = cols.findIndex(c => c.label === 'Yesterday'); anchor = ukToday - 864e5; }
  if (k < 0) {
    k = cols.findIndex(c => c.month);
    if (k >= 0) anchor = Date.UTC(cols[k].month > endM ? endY - 1 : endY, cols[k].month - 1, cols[k].day);
    else { k = 0; anchor = Date.UTC(endY, endM - 1, cols[0].day); }
  }
  const colOf = new Map();
  cols.forEach((c, j) => {
    const d = new Date(anchor + (k - j) * 864e5);
    if (c.day && d.getUTCDate() !== c.day) throw new Error('Unexpected date column order in results.');
    colOf.set(d.toISOString().slice(0, 10), c.i);
  });
  const services = new Map();
  for (const c of rows) {
    if (c.length !== header.length || !/^\d{2}:\d{2}$/.test(c[1])) continue;
    if (!services.has(c[1])) services.set(c[1], c);
  }
  return { colOf, services };
}

const results = legs.map(([from, to, date, dep]) => ({ from, to, date, dep }));
const routes = new Map();
for (const r of results) {
  const k = `${r.from}|${r.to}`;
  if (!routes.has(k)) routes.set(k, []);
  routes.get(k).push(r);
}

for (const [key, group] of routes) {
  const [from, to] = key.split('|');
  let table;
  try { table = await fetchRoute(from, to, new Set(group.map(g => g.date))); }
  catch (e) { group.forEach(g => { g.error = e.message; }); continue; }
  for (const g of group) {
    const row = table.services.get(g.dep);
    const col = table.colOf.get(g.date);
    if (!row) { g.found = false; g.departuresOnRoute = [...table.services.keys()]; continue; }
    if (col === undefined) {
      const oldest = [...table.colOf.keys()].sort()[0];
      g.found = false;
      if (oldest && g.date < oldest) { g.outOfRange = true; g.note = `Older than the source keeps (oldest day: ${oldest}). Not checkable here.`; }
      else g.note = 'Date column missing from results.';
      continue;
    }
    const actual = row[col] || '';
    if (!actual) { g.found = false; g.note = 'No record for that date (service did not run, or wrong time).'; continue; }
    const cancelled = /CANC|NR/.test(actual) && !/^\d/.test(actual);
    const late = actual.match(/(\d+)L\b/), early = actual.match(/(\d+)E\b/);
    const delay = cancelled ? null : late ? Number(late[1]) : early ? -Number(early[1]) : /RT/.test(actual) ? 0 : null;
    Object.assign(g, {
      found: true, toc: row[0], schedArr: row[2], actualArr: actual.match(/\d{2}:\d{2}/)?.[0] ?? null,
      raw: actual, cancelled, delayMins: delay, eligible: cancelled || (delay ?? 0) >= 15,
    });
  }
}

for (const r of results) console.log(JSON.stringify(r));
process.exit(results.every(r => r.found) ? 0 : 2);
