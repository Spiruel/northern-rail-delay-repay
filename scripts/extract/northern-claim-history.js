// Run inside the logged-in portal tab after:  cdp.mjs ... goto <tab> https://delayrepay.northernrailway.co.uk/en/claim-history
// then:  cdp.mjs ... run <tab> extract/northern-claim-history.js
// Clears the status chips (no chip selected = every status: Approved, Cancelled, In Progress,
// Unsuccessful), walks every results page, and returns compact JSON for duplicate checking.
async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(200); } return null; };
  if (!location.pathname.includes('/claim-history')) return { error: 'Navigate to /en/claim-history first.' };
  const range = () => document.querySelector('.mat-mdc-paginator-range-label')?.innerText.trim() || '';
  // The paginator reads "0 of 0" until results arrive, so only trust an empty list after a wait.
  await until(() => document.querySelector('mat-row') && !/\b0 of 0\b/.test(range()), 12000);

  for (const chip of document.querySelectorAll('[role=option][aria-selected=true]')) {
    const before = range(); chip.click(); await until(() => range() !== before, 5000); await sleep(500);
  }

  const FIELDS = ['Claim Reference', 'Departure Time', 'Received Date', 'Journey', 'Claim Status', 'Award', 'Appeal', 'View Claim'];
  const field = (t, k) => (t.match(new RegExp(`${k}:\\s*(.*?)\\s*(?=(?:${FIELDS.join('|')}):|$)`)) || [])[1] || null;
  const claims = new Map();
  for (let page = 0; page < 100; page++) {
    for (const row of document.querySelectorAll('mat-row')) {
      const t = row.innerText.replace(/\s+/g, ' ');
      const ref = field(t, 'Claim Reference');
      if (!ref || claims.has(ref)) continue;
      const [d, time] = (field(t, 'Departure Time') || '').split(' ');
      const [dd, mm, yyyy] = (d || '').split('/');
      const [from, to] = (field(t, 'Journey') || '').split(/\s+To\s+/i);
      claims.set(ref, {
        ref, date: yyyy ? `${yyyy}-${mm}-${dd}` : null, dep: time || null, from, to,
        status: field(t, 'Claim Status'), award: field(t, 'Award'), appeal: field(t, 'Appeal'),
        received: field(t, 'Received Date'),
      });
    }
    const next = [...document.querySelectorAll('button')].find(b => /next page/i.test(b.getAttribute('aria-label') || b.innerText));
    if (!next || next.disabled || next.getAttribute('aria-disabled') === 'true') break;
    // The range label updates before the rows re-render, so wait for both to change.
    const before = range(), firstRow = document.querySelector('mat-row')?.innerText;
    next.click();
    if (!await until(() => range() !== before && document.querySelector('mat-row')?.innerText !== firstRow, 10000)) break;
    await sleep(300);
  }
  const list = [...claims.values()];
  return { range: range(), count: list.length, claims: list };
}
