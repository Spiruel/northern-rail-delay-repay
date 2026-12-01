#!/usr/bin/env node
// Fill ONE Northern Delay Repay claim up to the Review step, then stop. Never submits.
// Drives the portal tab through cdp.mjs, so it works in guest mode with the window minimised.
//
// Usage:
//   northern-claim.mjs (--session GUEST_DIR | --port 9222) --tab <portal-tab> --email <portal account email> '<leg json>'
// Leg JSON (one leg = one claim; each single is a separate claim):
//   {"date":"2026-11-16","from":"Burnage","to":"Manchester Piccadilly","dep":"08:18","arr":"08:28",
//    "delayMins":18 | "cancelled":true,          -> delay band (cancelled = "120 minutes or more")
//    "ticket":"single"|"return", "pdf":"/abs/path.pdf", "utn":"TTC...", "price":1.85,
//    "payout":"saved:1234"}                       -> saved compensation method whose text contains 1234;
//                                                    omit to stop at Compensation and list the options
// Prints a JSON line per step and a final {"step":"review", ...summary} or {"stop": reason}.
// Exit 0 = on Review, 2 = stopped for a human decision, 1 = error.

import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CDP = resolve(dirname(fileURLToPath(import.meta.url)), 'cdp.mjs');
const argv = process.argv.slice(2);
const opt = k => { const i = argv.indexOf(k); return i >= 0 ? argv.splice(i, 2)[1] : null; };
const session = opt('--session'), port = opt('--port'), tab = opt('--tab'), email = opt('--email');
const target = session ? ['--session', session] : ['--port', port];
const leg = argv[0] ? JSON.parse(argv[0]) : null;
if (!(session || port) || !tab || !email || !leg) {
  console.error('Usage: northern-claim.mjs (--session GUEST_DIR | --port 9222) --tab <portal-tab> --email <portal email> \'<leg json>\'');
  process.exit(1);
}

const log = o => console.log(JSON.stringify(o));
const stop = (reason, extra = {}) => { log({ stop: reason, ...extra }); process.exit(2); };
const cdp = (...a) => execFileSync('node', [CDP, ...target, ...a], { encoding: 'utf8' }).trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Evaluate JS in the page; `body` is a function body. Retries until it returns a truthy value or times out.
const js = (body, timeout = 0) => JSON.parse(cdp('eval', tab, `new Promise(r => { const t0 = Date.now();
  const f = () => { try { return (() => { ${body} })(); } catch (e) { return 'ERR ' + e.message; } };
  const tick = () => { const v = f(); if (v || Date.now() - t0 >= ${timeout}) r(v ?? null); else setTimeout(tick, 250); }; tick(); })`));
const clickText = (sel, re, timeout = 5000) => js(`const re = ${re};
  const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => re.test(e.textContent) || re.test(e.getAttribute('aria-label') || ''));
  if (!e) return null; e.click(); return (e.getAttribute('aria-label') || e.textContent).replace(/\\s+/g, ' ').trim().slice(0, 80);`, timeout);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const [y, m, d] = leg.date.split('-').map(Number);
const dayLabel = `${d} ${MONTHS[m - 1]} ${y}`;
const ageDays = Math.floor((Date.now() - Date.UTC(y, m - 1, d)) / 864e5);
const band = leg.cancelled ? '120 minutes or more'
  : leg.delayMins >= 120 ? '120 minutes or more' : leg.delayMins >= 60 ? '60 - 119 minutes'
  : leg.delayMins >= 30 ? '30 - 59 minutes' : leg.delayMins >= 15 ? '15 - 29 minutes' : null;
if (!band) stop('Delay under 15 minutes: not eligible for Delay Repay.');
if (ageDays > 28) stop(`Travel was ${ageDays} days ago; the portal only accepts 28 days (discretionary claim via customer relations).`);
const [hh, mm] = leg.dep.split(':').map(Number);
const slot = `${String(hh).padStart(2, '0')}:${String(mm - (mm % 15)).padStart(2, '0')}`; // time list is in 15-min steps

// 1. Open the form; check we are logged in as the right account and not blocked.
try { cdp('goto', tab, 'https://delayrepay.northernrailway.co.uk/en/make-claim'); }
catch (e) { stop('Portal returned an error or block page. Stop; retry once after 15+ minutes.', { detail: e.stdout?.toString() || e.message }); }
const who = js(`const t = document.body.innerText; if (!/Travel date/.test(t) && !document.querySelector('input[type=password]')) return null;
  return document.querySelector('input[type=password]') ? 'LOGGED_OUT' : (t.match(/[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+/) || ['?'])[0];`, 15000);
if (!who) stop('Claim form did not load.');
if (who === 'LOGGED_OUT') stop('Portal session has expired. Ask the person to log in again in the browser.');
if (who.toLowerCase() !== email.toLowerCase()) stop(`Portal is logged in as ${who}, not ${email}.`);
log({ step: 'account', email: who });

// 2. Journey: date (read-only input, use the calendar), stations, time slot, search, pick the train.
js(`document.querySelector('button[aria-label="Open calendar"]').click(); return 1;`);
let picked = null;
for (let i = 0; i < 3 && !picked; i++) {
  picked = js(`const b = document.querySelector('button[aria-label="${dayLabel}"]'); if (!b) return null; b.click(); return 1;`, 1500);
  if (!picked) js(`const p = document.querySelector('button[aria-label="Previous month"]'); p && p.click(); return 1;`);
}
if (!picked) stop(`Could not pick ${dayLabel} in the calendar.`);
// Tag the combobox inputs (From, To, Time) so cdp fill can address them.
js(`const c = [...document.querySelectorAll('input[role=combobox]')];
  const time = c.find(i => /^Time/i.test(i.getAttribute('aria-label') || '')); const st = c.filter(i => i !== time);
  st[0].dataset.nc = 'from'; st[1].dataset.nc = 'to'; time.dataset.nc = 'time'; return 1;`);
for (const [field, name] of [['from', leg.from], ['to', leg.to]]) {
  const optRe = `/^\\s*${name.toUpperCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\[/`;
  cdp('fill', tab, `[data-nc=${field}]`, name.slice(0, 15));
  let got = clickText('mat-option', optRe, 8000);
  if (!got) {
    cdp('fill', tab, `[data-nc=${field}]`, name.slice(0, 15));
    got = clickText('mat-option', optRe, 5000);
  }
  if (!got) stop(`No station option for "${name}".`);
}
cdp('fill', tab, '[data-nc=time]', slot);
if (!clickText('mat-option', `/^\\s*${slot}\\s*$/`)) stop(`No time option ${slot}.`);
const fields = js(`return ['from','to','time'].map(k => document.querySelector('[data-nc=' + k + ']').value).join(' | ');`);
log({ step: 'journey-search', date: dayLabel, fields });
clickText('button', '/Search/');
// The results list can take several seconds; the portal also lists recent journeys, so match times exactly.
const card = js(`const cs = [...document.querySelectorAll('sr-journey-card')];
  const c = cs.find(c => c.textContent.includes('${leg.dep} - ${leg.arr}') && (${leg.changes ? 'true' : "/Direct/.test(c.textContent)"}));
  if (!c) return null; c.click(); return c.textContent.replace(/\\s+/g, ' ').trim();`, 20000);
if (!card) {
  const seen = js(`return [...document.querySelectorAll('sr-journey-card')].map(c => c.textContent.replace(/\\s+/g, ' ').trim());`);
  stop('Booked train not in the search results; use "Manually enter your journey".', { results: seen });
}
const bandOk = clickText('mat-card[role=option]', `/${band.replace(/ /g, '\\s*')}/`);
if (!bandOk) stop(`Delay band "${band}" not offered.`);
log({ step: 'journey', train: card, band });

// 3. Ticket: one ticket, e-ticket, single/return, upload the PDF, check price + ticket number.
clickText('button', '/^\\s*Ticket\\s*chevron_right/');
await sleep(800);
js(`const r = document.querySelector('input[type=radio][value=false]'); if (!r) return null; r.click(); return 1;`, 5000);
if (!clickText('div[role=option]', '/E-ticket\\/M-ticket/')) stop('E-ticket option not found.');
const dur = leg.ticket === 'return' ? 'Return' : 'Single';
if (!clickText('sr-ticket-duration', `/^\\s*${dur}/`)) stop(`Ticket duration ${dur} not found.`);
if (!js(`return !!document.querySelector('input[type=file]');`, 5000)) stop('Upload field not found.');
cdp('upload', tab, 'input[type=file]', leg.pdf);
if (!js(`return /Image uploaded successfully/.test(document.body.innerText);`, 20000)) stop('Upload did not succeed.');
const readTk = `const price = document.querySelector('input[type=tel]');
  const txt = [...document.querySelectorAll('input')].filter(i => i.type === 'text');
  const utn = txt.find(i => /ticket number/i.test(i.getAttribute('aria-label') || i.labels?.[0]?.textContent || '')) || txt.find(i => /^[A-Z0-9]{8,}$/.test(i.value));
  return { price: price?.value || '', utn: utn?.value || '' };`;
// The portal's PDF reader can take several seconds after upload to populate both price and ticket number.
const tk = js(`const price = document.querySelector('input[type=tel]');
  const txt = [...document.querySelectorAll('input')].filter(i => i.type === 'text');
  const utn = txt.find(i => /ticket number/i.test(i.getAttribute('aria-label') || i.labels?.[0]?.textContent || '')) || txt.find(i => /^[A-Z0-9]{8,}$/.test(i.value));
  return (price?.value && utn?.value) ? { price: price.value, utn: utn.value } : null;`, 10000) || js(readTk);
if (leg.utn && tk.utn && tk.utn !== leg.utn) stop(`Ticket number read from PDF (${tk.utn}) differs from the booking (${leg.utn}). Wrong PDF?`);
if (leg.price != null && tk.price && Number(tk.price.replace(/[^\d.]/g, '')) !== Number(leg.price)) stop(`Price read from PDF (${tk.price}) differs from the booking (£${leg.price}).`);
if (!tk.utn || !tk.price) stop('Price or ticket number was not filled from the PDF; fill them by hand.', tk);
clickText('button', '/^\\s*done\\s*Confirm/');
log({ step: 'ticket', ...tk });

// 4. Compensation: pick the named saved method, else stop and list what exists.
clickText('button', '/^\\s*Compensation\\s*chevron_right/');
await sleep(1200);
const want = leg.payout?.startsWith('saved:') ? leg.payout.slice(6) : null;
let onReview = js(`return /Review/.test(document.querySelector('mat-step-header[aria-selected=true]')?.textContent || '') && /Submit claim/.test(document.body.innerText);`);
if (onReview) {
  // If a starred card is saved, clicking Compensation can skip straight to Review.
  const matchedOnReview = want && js(`return document.body.innerText.includes(${JSON.stringify(want)});`);
  if (matchedOnReview) {
    log({ step: 'compensation', method: want, note: 'auto-selected starred method' });
  } else {
    clickText('button', '/chevron_left\\s*Compensation/i', 3000);
    await sleep(1000);
    onReview = false;
  }
}
if (!onReview) {
  const methods = js(`return [...document.querySelectorAll('mat-card.existing-compensation-card')].map(c => c.textContent.replace(/\\s+/g, ' ').replace(/star_outline|star|delete|account_balance|credit_card/g, '').trim());`, 5000) || [];
  if (!want) stop('Choose a compensation method; the person types any new bank details themselves.', { saved: methods });
  const chosen = js(`const c = [...document.querySelectorAll('mat-card.existing-compensation-card')].find(c => c.textContent.includes(${JSON.stringify(want)}));
    if (!c) return null; c.click(); return c.classList.contains('selected-card') || 'clicked';`, 3000);
  if (!chosen) stop(`No saved compensation method containing "${want}".`, { saved: methods });
  log({ step: 'compensation', method: want });

  // 5. Review: go there and print the summary. STOP. The human presses "Submit claim".
  clickText('button', '/^\\s*Review claim\\s*chevron_right/');
  onReview = js(`return /Review/.test(document.querySelector('mat-step-header[aria-selected=true]')?.textContent || '') && /Submit claim/.test(document.body.innerText);`, 8000);
}
if (!onReview) stop('Did not reach Review; check the form for validation messages.', { text: cdp('text', tab, '1500') });
const summary = js(`const L = document.body.innerText.split('\\n').map(s => s.trim()).filter(Boolean);
  const after = k => L[L.indexOf(k) + 1];
  const j = L.indexOf('Arrival time');
  return { travelDate: after('Travel date'), delay: after('Delay duration'), journey: L.slice(j + 1, j + 5).join(' '),
    ticketType: after('Ticket type'), ticketNumber: after('Reference number'), price: after('Ticket price'),
    method: after('Method'), account: after('Account number') };`);
log({ step: 'review', ...summary, note: 'Stopped on Review. The person must check it and press "Submit claim".' });
