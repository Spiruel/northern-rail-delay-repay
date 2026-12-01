// Run inside the logged-in portal tab after:  cdp.mjs ... goto <tab> https://delayrepay.northernrailway.co.uk/en/claim-history
// then:  cdp.mjs ... run <tab> extract/northern-claim-history.js
// Clears the status chips (no chip selected = every status: Approved, Cancelled, In Progress,
// Unsuccessful), resets to page 1, walks every results page, and returns compact JSON.
async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(200); } return null; };
  if (!location.pathname.includes('/claim-history')) return { error: 'Navigate to /en/claim-history first.' };
  const range = () => document.querySelector('.mat-mdc-paginator-range-label')?.innerText.trim() || '';
  const rowSel = 'mat-row, tr.mat-mdc-row';
  const navBtn = label => [...document.querySelectorAll('button')].find(b => label.test(b.getAttribute('aria-label') || b.innerText));
  const isDisabled = b => !b || b.disabled || b.getAttribute('aria-disabled') === 'true';

  // The paginator reads "0 of 0" until results arrive, so only trust an empty list after a wait.
  await until(() => document.querySelector(rowSel) && !/\b0 of 0\b/.test(range()), 12000);

  for (const chip of document.querySelectorAll('[role=option][aria-selected=true]')) {
    const before = range(); chip.click(); await until(() => range() !== before, 5000); await sleep(500);
  }

  // Ensure we start from page 1 if the tab was left on a later page.
  for (let p = 0; p < 50; p++) {
    const prev = navBtn(/previous page/i);
    if (isDisabled(prev)) break;
    const before = range(), firstRow = document.querySelector(rowSel)?.innerText;
    prev.click();
    if (!await until(() => range() !== before && document.querySelector(rowSel)?.innerText !== firstRow, 10000)) break;
    await sleep(300);
  }

  const FIELDS = ['Claim Reference', 'Departure Time', 'Received Date', 'Journey', 'Claim Status', 'Award', 'Appeal', 'View Claim'];
  const prefixRe = new RegExp(`^(?:${FIELDS.join('|')}):\\s*`, 'i');
  const field = (t, k) => (t.match(new RegExp(`${k}:\\s*(.*?)\\s*(?=(?:${FIELDS.join('|')}):|$)`)) || [])[1] || null;
  const parseRow = row => {
    const cells = [...row.querySelectorAll('mat-cell, td')].map(c => c.innerText.replace(/\s+/g, ' ').trim().replace(prefixRe, ''));
    if (cells.length >= 6 && cells[0]) {
      return { ref: cells[0], depTime: cells[1] || '', received: cells[2] || null, journey: cells[3] || '', status: cells[4] || null, award: cells[5] || null, appeal: cells[6] || null };
    }
    const t = row.innerText.replace(/\s+/g, ' ');
    const ref = field(t, 'Claim Reference');
    if (!ref) return null;
    return { ref, depTime: field(t, 'Departure Time') || '', received: field(t, 'Received Date'), journey: field(t, 'Journey') || '', status: field(t, 'Claim Status'), award: field(t, 'Award'), appeal: field(t, 'Appeal') };
  };

  const claims = new Map();
  for (let page = 0; page < 100; page++) {
    for (const row of document.querySelectorAll(rowSel)) {
      const parsed = parseRow(row);
      if (!parsed || !parsed.ref || claims.has(parsed.ref)) continue;
      const [d, time] = parsed.depTime.split(' ');
      const [dd, mm, yyyy] = (d || '').split('/');
      const [from, to] = parsed.journey.split(/\s+To\s+/i);
      claims.set(parsed.ref, {
        ref: parsed.ref, date: yyyy ? `${yyyy}-${mm}-${dd}` : null, dep: time || null, from, to,
        status: parsed.status, award: parsed.award, appeal: parsed.appeal, received: parsed.received,
      });
    }
    const next = navBtn(/next page/i);
    if (isDisabled(next)) break;
    // The range label updates before the rows re-render, so wait for both to change.
    const before = range(), firstRow = document.querySelector(rowSel)?.innerText;
    next.click();
    if (!await until(() => range() !== before && document.querySelector(rowSel)?.innerText !== firstRow, 10000)) break;
    await sleep(300);
  }
  const list = [...claims.values()];
  return { range: range(), count: list.length, claims: list };
}
