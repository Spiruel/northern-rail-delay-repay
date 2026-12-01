#!/usr/bin/env node
// Minimal, dependency-free Chrome DevTools Protocol driver for the guest browser.
// Requires Node >= 22 (global fetch + WebSocket).
//
// Claude Code's built-in browser tool (Claude in Chrome) drives the host's own Chrome
// through an extension and cannot attach to a separate CDP port, so guest mode uses
// this script instead. New tabs are always created in the same browser context as the
// existing guest tabs, so an --incognito session stays incognito and keeps its logins.
// Nothing here focuses or raises the window (no Target.activateTarget), so the guest window can
// sit minimised (`window <tab> min`) while the agent works.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const USAGE = `Usage: cdp.mjs (--session GUEST_DIR | --port PORT [--downloads DIR]) <command> [args]

Commands (<tab> = tab id prefix from \`tabs\`; prefer ids over indices):
  tabs                              List open page tabs
  new <url>                         Open a background tab in the guest's browser context (stays incognito)
  goto <tab> <url>                  Navigate and wait for load (hash-only changes return immediately)
  text <tab> [maxChars=6000]        Visible text of the page
  run <tab> <file.js> [json]        Evaluate a file containing \`async (arg) => {...}\` with arg=json; print JSON
  window <tab> <min|normal>         Minimise or restore the guest window (work continues while minimised)
  snapshot <tab> [filter]           Numbered list of interactive elements (refs for click/fill); filter "a|b" = any
  click <tab> <target> [--download] Real mouse click; prints what it hit; --download waits for a download
  fill <tab> <target> <text>        Clear the field and type text (refuses read-only and password fields)

<target> = ref from the LATEST snapshot | text=<visible label> (stable; preferred) | CSS selector
  press <tab> <key>                 Key press: Enter, Tab, Escape, ArrowDown, ArrowUp, Backspace
  select <tab> <ref|css> <value>    Choose a <select> option by value or visible label
  upload <tab> <ref|css> <file...>  Attach local file(s) to an <input type=file>
  eval <tab> <js>                   Evaluate JS expression (awaited), print JSON result
  shot <tab> <out.png>              Screenshot the viewport
  close <tab>                       Close a tab`;

// ---------- args ----------
const argv = process.argv.slice(2);
let port = null, downloads = null;
while (argv[0]?.startsWith('--')) {
  const flag = argv.shift();
  if (flag === '--port') port = argv.shift();
  else if (flag === '--downloads') downloads = argv.shift();
  else if (flag === '--session') {
    const env = Object.fromEntries(
      readFileSync(resolve(argv.shift(), 'session.env'), 'utf8')
        .split('\n').filter(Boolean)
        .map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^'(.*)'$/, '$1')]; })
    );
    port = env.PORT; downloads = env.DOWNLOADS_DIR;
  } else if (flag === '-h' || flag === '--help') { console.log(USAGE); process.exit(0); }
  else die(`Unknown flag ${flag}`);
}
const [cmd, ...args] = argv;
if (!cmd) { console.error(USAGE); process.exit(1); }
if (!port) die('Pass --session GUEST_DIR or --port PORT. Refusing to guess (never fall back to the host browser).');

function die(msg) { console.error(`Error: ${msg}`); process.exit(1); }

// ---------- CDP client ----------
const ver = await fetch(`http://127.0.0.1:${port}/json/version`).then(r => {
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}).catch(() => die(
  `No Chrome DevTools endpoint at http://127.0.0.1:${port} ` +
  '(for Chrome 136+ chrome://inspect/#remote-debugging, run `node scripts/cdp-relay.mjs` and pass `--port 9229`).'
));
const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error('WebSocket connect failed')); });
let nextId = 0;
const pending = new Map();
const listeners = new Set();
ws.onmessage = ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.id !== undefined && pending.has(msg.id)) {
    const { ok, fail, method } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? fail(new Error(`${method}: ${msg.error.message}`)) : ok(msg.result);
  } else for (const l of listeners) l(msg);
};
const send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
  const id = ++nextId;
  pending.set(id, { ok, fail, method });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
});
const waitFor = (pred, ms, what) => {
  const p = new Promise((ok, fail) => {
    const l = m => { if (pred(m)) { clearTimeout(t); listeners.delete(l); ok(m); } };
    // unref: an abandoned wait (e.g. a load event that never comes) must not keep the process alive.
    const t = setTimeout(() => { listeners.delete(l); fail(new Error(`Timed out after ${ms / 1000}s waiting for ${what}`)); }, ms);
    t.unref();
    listeners.add(l);
  });
  p.catch(() => {}); // callers that await still see the rejection
  return p;
};

async function pages() {
  const { targetInfos } = await send('Target.getTargets');
  // Sort by id: Chrome reorders getTargets on activation, so raw order would make indices drift.
  return targetInfos.filter(t => t.type === 'page' && !t.url.startsWith('devtools://') && !t.url.startsWith('chrome-extension://'))
    .sort((a, b) => a.targetId.localeCompare(b.targetId));
}
async function findTab(handle) {
  const ps = await pages();
  const t = /^\d+$/.test(handle) && Number(handle) < ps.length ? ps[Number(handle)]
    : ps.find(p => p.targetId.toLowerCase().startsWith(handle.toLowerCase()));
  if (!t) die(`No tab matching '${handle}'. Run \`tabs\`.`);
  return t;
}
async function attach(handle) {
  const t = await findTab(handle);
  const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
  return { t, s: sessionId };
}
async function evaluate(s, expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, s);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function allowDownloads(contextId, sessionId) {
  if (!downloads) return;
  mkdirSync(downloads, { recursive: true });
  const downloadPath = resolve(downloads);
  try {
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath, eventsEnabled: true, browserContextId: contextId });
  } catch {
    // A Chrome-launched --incognito context is not addressable by id; fall back to per-page behaviour.
    await send('Page.enable', {}, sessionId);
    await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath }, sessionId);
  }
}

// Resolve a target to an element expression:
//   12            ref number from the LATEST `snapshot` (every snapshot renumbers; refs die on navigation)
//   text=Review   visible interactive element whose aria-label/text equals the label (else contains it);
//                 stable across re-renders, so prefer it for buttons and options
//   anything else CSS selector
const TEXT_SEL = 'button,a[href],[role=button],[role=option],[role=tab],[role=menuitem],[role=radio],[role=checkbox],mat-option,mat-card,label,summary';
const el = target => /^\d+$/.test(target)
  ? `document.querySelector('[data-cdp-ref="${target}"]')`
  : target.startsWith('text=')
    ? `(() => { const want = ${JSON.stringify(target.slice(5).replace(/\s+/g, ' ').trim().toLowerCase())};
        const lab = e => (e.getAttribute('aria-label') || e.innerText || e.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const vis = [...document.querySelectorAll(${JSON.stringify(TEXT_SEL)})].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.height; });
        return vis.find(e => lab(e) === want) || vis.filter(e => lab(e).includes(want)).sort((a, b) => lab(a).length - lab(b).length)[0] || null; })()`
    : `document.querySelector(${JSON.stringify(target)})`;
// Short description of an element, printed after click/fill so a wrong target is obvious at once.
const DESCRIBE = `e => { const l = (e.getAttribute('aria-label') || e.innerText || e.value || e.placeholder || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
  const h = e.closest('a[href]')?.href; return e.tagName.toLowerCase() + ' "' + l + '"' + (h ? ' -> ' + h : ''); }`;
async function center(s, target) {
  const box = await evaluate(s, `(() => { const e = ${el(target)}; if (!e) return null;
    e.scrollIntoView({block: 'center', inline: 'center'}); const r = e.getBoundingClientRect();
    return {x: r.left + r.width / 2, y: r.top + r.height / 2, what: (${DESCRIBE})(e)}; })()`);
  if (!box) die(`Element '${target}' not found (refs come from the latest snapshot and die on navigation; prefer text=<label>).`);
  return box;
}

const SNAPSHOT_JS = filter => `(() => {
  const sel = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=option],[role=combobox],' +
    '[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=row],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
  const out = []; let n = 0;
  document.querySelectorAll('[data-cdp-ref]').forEach(e => e.removeAttribute('data-cdp-ref'));
  for (const e of document.querySelectorAll(sel)) {
    const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
    const fileInput = e.type === 'file';
    if (!fileInput && (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none')) continue;
    const label = (e.getAttribute('aria-label') || (e.labels && e.labels[0]?.innerText) || e.placeholder ||
      e.innerText || e.value || e.title || e.name || e.id || '').replace(/\\s+/g, ' ').trim().slice(0, 100);
    const desc = [e.tagName.toLowerCase(), e.type && e.tagName !== 'BUTTON' ? 'type=' + e.type : '',
      e.getAttribute('role') ? 'role=' + e.getAttribute('role') : '', e.disabled ? 'disabled' : '',
      e.checked ? 'checked' : '', e.tagName === 'SELECT' ? 'value=' + JSON.stringify(e.value) : '',
      (e.tagName === 'INPUT' && !fileInput && e.value) ? 'value=' + JSON.stringify(e.value.slice(0, 40)) : '']
      .filter(Boolean).join(' ');
    const line = desc + ' ' + JSON.stringify(label);
    const alts = ${JSON.stringify((filter || '').toLowerCase().split('|').filter(Boolean))};
    if (alts.length && !alts.some(a => line.toLowerCase().includes(a))) continue;
    e.setAttribute('data-cdp-ref', ++n);
    out.push('[' + n + '] ' + line);
  }
  return location.href + '\\n' + document.title + '\\n' + out.join('\\n');
})()`;

const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
};
async function press(s, name) {
  const k = KEYS[name] || die(`Unsupported key '${name}'. Use one of: ${Object.keys(KEYS).join(', ')}`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...k }, s);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k, text: undefined }, s);
}

// ---------- commands ----------
try {
  switch (cmd) {
    case 'tabs': {
      (await pages()).forEach((p, i) =>
        console.log(`${i}\t${p.targetId.slice(0, 8)}\tctx=${p.browserContextId.slice(0, 8)}\t${p.title.slice(0, 60)}\t${p.url}`));
      break;
    }
    case 'new': {
      const [url] = args; if (!url) die('new <url>');
      const existing = await pages();
      if (!existing.length) die('No existing guest tab to inherit a browser context from.');
      const browserContextId = existing[0].browserContextId;
      try {
        const { targetId } = await send('Target.createTarget', { url, browserContextId, background: true });
        console.log(`${targetId.slice(0, 8)}\tctx=${browserContextId.slice(0, 8)}\t${url}`);
        break;
      } catch { /* Chrome-launched --incognito context is not addressable by id: fall through */ }
      // Open the tab from inside an existing guest tab instead: page-initiated tabs inherit its context.
      await send('Target.setDiscoverTargets', { discover: true });
      const created = waitFor(m => m.method === 'Target.targetCreated' && m.params.targetInfo.type === 'page'
        && !existing.some(p => p.targetId === m.params.targetInfo.targetId), 10000, 'new tab');
      const { s } = await attach(existing[0].targetId);
      await evaluate(s, `void window.open(${JSON.stringify(url)}, '_blank', 'noopener')`);
      const { targetInfo } = (await created).params;
      console.log(`${targetInfo.targetId.slice(0, 8)}\tctx=${targetInfo.browserContextId.slice(0, 8)}\t${url}`);
      break;
    }
    case 'goto': {
      const [h, url] = args; if (!url) die('goto <tab> <url>');
      const { s } = await attach(h);
      await send('Page.enable', {}, s);
      const loaded = waitFor(m => m.sessionId === s && m.method === 'Page.loadEventFired', 30000, 'page load');
      const r = await send('Page.navigate', { url }, s);
      if (r.errorText) die(r.errorText);
      // Same-document navigations (e.g. Gmail #hash routes) have no loaderId and fire no load event.
      if (r.loaderId) await loaded.catch(e => console.error(`Warning: ${e.message}`));
      else await new Promise(ok => setTimeout(ok, 1500));
      const where = await evaluate(s, 'location.href + "\\n" + document.title');
      console.log(where);
      // A WAF block (seen on Northern's portal after bursts of page loads) blocks the whole IP for ~15 min.
      if (/^(403|429)\b|Forbidden|Too Many Requests|Access Denied/i.test(where.split('\n')[1] || '')) {
        console.error('Error: site returned a block page (403/429). Stop all requests to it; retry once after 15+ minutes. Logins may have expired.');
        process.exitCode = 3;
      }
      break;
    }
    case 'text': {
      const { s } = await attach(args[0] ?? die('text <tab>'));
      const max = Number(args[1] || 6000);
      const txt = await evaluate(s, 'document.body ? document.body.innerText : ""');
      console.log(txt.length > max ? txt.slice(0, max) + `\n…[truncated ${txt.length - max} chars]` : txt);
      break;
    }
    case 'run': {
      const [h, file, json] = args; if (!file) die('run <tab> <file.js> [json]');
      const { s } = await attach(h);
      const src = readFileSync(resolve(file), 'utf8').trim().replace(/;$/, '');
      console.log(JSON.stringify(await evaluate(s, `(${src})(${json ?? 'null'})`)));
      break;
    }
    case 'window': {
      const [h, state] = args; if (!['min', 'normal'].includes(state)) die('window <tab> <min|normal>');
      const t = await findTab(h);
      const { windowId } = await send('Browser.getWindowForTarget', { targetId: t.targetId });
      await send('Browser.setWindowBounds', { windowId, bounds: { windowState: state === 'min' ? 'minimized' : 'normal' } });
      console.log(`window ${windowId} ${state}`);
      break;
    }
    case 'snapshot': {
      const { s } = await attach(args[0] ?? die('snapshot <tab>'));
      console.log(await evaluate(s, SNAPSHOT_JS(args[1])));
      break;
    }
    case 'click': {
      const [h, target, flag] = args; if (!target) die('click <tab> <ref|css> [--download]');
      const { t, s } = await attach(h);
      let done;
      if (flag === '--download') {
        if (!downloads) die('--download needs --session or --downloads');
        await allowDownloads(t.browserContextId, s);
        let name;
        const begin = m => /^(Browser|Page)\.downloadWillBegin$/.test(m.method) && (name = m.params.suggestedFilename);
        listeners.add(begin);
        done = waitFor(m => /^(Browser|Page)\.downloadProgress$/.test(m.method) && ['completed', 'canceled'].includes(m.params.state), 60000, 'download')
          .then(m => { listeners.delete(begin); return `${m.params.state}: ${resolve(downloads, name || '?')}`; });
      }
      const { x, y, what } = await center(s, target);
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
        await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, s);
      console.log(`clicked ${target}: ${what}`);
      if (done) console.log(await done);
      break;
    }
    case 'fill': {
      const [h, target, ...rest] = args; if (!rest.length) die('fill <tab> <ref|css> <text>');
      const { s } = await attach(h);
      const what = await evaluate(s, `(() => { const e = ${el(target)}; if (!e) return null;
        if (e.readOnly || e.disabled) return 'READONLY'; e.scrollIntoView({block:'center'}); e.focus();
        if ('select' in e) e.select(); else document.execCommand('selectAll');
        return e.tagName.toLowerCase() + ' ' + (e.type ? 'type=' + e.type + ' ' : '') + '"' + (e.getAttribute('aria-label') || e.labels?.[0]?.innerText || e.placeholder || e.name || e.id || '').trim().slice(0, 50) + '"'; })()`);
      if (!what) die(`Element '${target}' not found.`);
      // e.g. Angular Material date inputs: typing does nothing, so say so instead of "succeeding".
      if (what === 'READONLY') die(`Element '${target}' is read-only or disabled; use its picker (e.g. click the "Open calendar" button).`);
      if (/type=password/.test(what)) die(`Refusing to type into a password field (${target}). Is the session logged out?`);
      await press(s, 'Backspace');
      await send('Input.insertText', { text: rest.join(' ') }, s);
      console.log(`filled ${what}: ${await evaluate(s, `(${el(target)}).value ?? (${el(target)}).innerText`)}`);
      break;
    }
    case 'press': {
      const { s } = await attach(args[0] ?? die('press <tab> <key>'));
      await press(s, args[1]);
      console.log(`pressed ${args[1]}`);
      break;
    }
    case 'select': {
      const [h, target, value] = args; if (value === undefined) die('select <tab> <ref|css> <value>');
      const { s } = await attach(h);
      console.log(await evaluate(s, `(() => { const e = ${el(target)}; if (!e) return 'not found';
        const o = [...e.options].find(o => o.value === ${JSON.stringify(value)} || o.text.trim() === ${JSON.stringify(value)});
        if (!o) return 'no option ' + ${JSON.stringify(value)} + '; options: ' + [...e.options].map(o => o.text.trim()).join(' | ');
        e.value = o.value; e.dispatchEvent(new Event('input', {bubbles: true})); e.dispatchEvent(new Event('change', {bubbles: true}));
        return 'selected ' + o.text.trim(); })()`));
      break;
    }
    case 'upload': {
      const [h, target, ...files] = args; if (!files.length) die('upload <tab> <ref|css> <file...>');
      const { s } = await attach(h);
      await send('DOM.enable', {}, s);
      const { result } = await send('Runtime.evaluate', { expression: el(target) }, s);
      if (!result.objectId) die(`Element '${target}' not found.`);
      await send('DOM.setFileInputFiles', { files: files.map(f => resolve(f)), objectId: result.objectId }, s);
      console.log(`uploaded ${files.join(', ')}`);
      break;
    }
    case 'eval': {
      const [h, ...js] = args; if (!js.length) die('eval <tab> <js>');
      const { s } = await attach(h);
      console.log(JSON.stringify(await evaluate(s, js.join(' ')), null, 2));
      break;
    }
    case 'shot': {
      const [h, out] = args; if (!out) die('shot <tab> <out.png>');
      const { s } = await attach(h);
      const { data } = await send('Page.captureScreenshot', { format: 'png' }, s);
      mkdirSync(dirname(resolve(out)), { recursive: true });
      writeFileSync(out, Buffer.from(data, 'base64'));
      console.log(resolve(out));
      break;
    }
    case 'close': {
      const t = await findTab(args[0] ?? die('close <tab>'));
      await send('Target.closeTarget', { targetId: t.targetId });
      console.log(`closed ${t.targetId.slice(0, 8)}`);
      break;
    }
    default: die(`Unknown command '${cmd}'.\n${USAGE}`);
  }
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
} finally {
  ws.close();
}
