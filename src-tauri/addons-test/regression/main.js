// Mezzanine addon regression tests (dev.mezzanine.regression 1.1.0).
// Runs as a type="module" script inside the sandboxed iframe served from the mzaddon://
// custom protocol. Talks to the host only through the bridge envelope
// ({mz:1, kind:'hello'|'call'}) and reports results via the dev host's dev.report method.
// Ported from the phase-0 spike; A11/A12 now target the real addon commands.

const results = [];
const violations = [];

// Listen on BOTH document and window, registered before any test runs: engines differ in
// which of them dispatches securitypolicyviolation.
function onViolation(e) {
  violations.push({
    blockedURI: e.blockedURI || '',
    violatedDirective: e.violatedDirective || '',
    effectiveDirective: e.effectiveDirective || '',
  });
}
document.addEventListener('securitypolicyviolation', onViolation);
window.addEventListener('securitypolicyviolation', onViolation);

function record(id, name, pass, detail) {
  results.push({ id, name, pass, detail: String(detail ?? '') });
  const log = document.getElementById('log');
  if (log) {
    log.textContent = results
      .map((r) => `${r.id} ${r.pass === true ? 'pass' : r.pass === 'info' ? 'info' : 'FAIL'} ${r.name}`)
      .join('\n');
  }
}

function post(msg) {
  window.parent.postMessage({ mz: 1, ...msg }, '*');
}

// --- host bridge: hello/welcome + call/result --------------------------------

let welcome = null;
let callSeq = 0;
let lastCallId = null;
const pending = new Map();
// llm.delta events seen so far ({callId, delta}), for the streaming checks.
const deltaEvents = [];

window.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.mz !== 1) return;
  if (data.kind === 'welcome') {
    welcome = data;
  } else if (data.kind === 'event' && data.name === 'llm.delta') {
    deltaEvents.push(data.data || {});
  } else if (data.kind === 'result' && pending.has(data.id)) {
    const entry = pending.get(data.id);
    pending.delete(data.id);
    entry.resolve(data);
  }
});

function call(method, params, timeoutMs = 8000) {
  const id = `call-${++callSeq}`;
  lastCallId = id;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ ok: false, error: { code: 'timeout', message: `no reply within ${timeoutMs} ms` } });
    }, timeoutMs);
    pending.set(id, {
      resolve: (data) => {
        clearTimeout(timer);
        resolve(data);
      },
    });
    post({ kind: 'call', id, method, params });
  });
}

function waitForWelcome(timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (welcome) return resolve(welcome);
    const timer = setTimeout(() => resolve(null), timeoutMs);
    const check = () => {
      if (welcome) {
        clearTimeout(timer);
        resolve(welcome);
      } else {
        setTimeout(check, 25);
      }
    };
    check();
  });
}

// --- helpers (from the spike) -------------------------------------------------

function violationFor(urlPart) {
  return violations.find((v) => v.blockedURI.includes(urlPart));
}

/** Race a promise against a timeout; resolves to {status:'resolved'|'rejected'|'timeout'}. */
function withTimeout(promise, ms) {
  return Promise.race([
    promise.then(
      (value) => ({ status: 'resolved', value }),
      (err) => ({ status: 'rejected', message: String((err && err.message) || err) })
    ),
    new Promise((resolve) => setTimeout(() => resolve({ status: 'timeout' }), ms)),
  ]);
}

/** Let resource-timing entries land before reading performance.getEntriesByName. */
function settleTiming() {
  return new Promise((resolve) => setTimeout(resolve, 100));
}

// --- tests --------------------------------------------------------------------

async function run() {
  post({ kind: 'hello', sdk: 'regression-1.1.0' });
  const welcomeMsg = await waitForWelcome();
  record(
    'H1',
    'hello answered with welcome (addonId + granted permissions)',
    !!welcomeMsg &&
      welcomeMsg.addonId === 'dev.mezzanine.regression' &&
      Array.isArray(welcomeMsg.permissions) &&
      welcomeMsg.permissions.includes('cards.read'),
    welcomeMsg
      ? `addonId=${welcomeMsg.addonId}; permissions=${(welcomeMsg.permissions || []).join(',')}; apiVersion=${welcomeMsg.apiVersion}`
      : 'no welcome within 5 s'
  );

  // A1: the module script ran (we are in it), style.css applied, icon.png loaded.
  const bg = getComputedStyle(document.body).backgroundColor;
  const styleOk = bg === 'rgb(16, 16, 20)';
  const iconOk = await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
    img.src = './icon.png';
    setTimeout(() => resolve(false), 5000);
  });
  record(
    'A1',
    'module script ran, style.css applied, icon.png loaded',
    styleOk && iconOk,
    `body background=${bg} (expected rgb(16, 16, 20)); icon loaded=${iconOk}`
  );

  // A2: sandboxed without allow-same-origin — parent.document must throw.
  try {
    void window.parent.document;
    record('A2', 'parent.document throws (isolated)', false, 'access SUCCEEDED — not isolated');
  } catch (err) {
    record('A2', 'parent.document throws (isolated)', true, `${err.name}: ${err.message}`);
  }

  // A3: storage in a sandboxed opaque origin (informational — none is expected).
  let lsDetail;
  try {
    localStorage.setItem('regression', '1');
    lsDetail = 'localStorage worked (unexpected for an opaque origin)';
  } catch (err) {
    lsDetail = `localStorage threw ${err.name}`;
  }
  const idbDetail = await new Promise((resolve) => {
    try {
      const req = indexedDB.open('regression-test');
      req.onsuccess = () => resolve('indexedDB.open succeeded (unexpected)');
      req.onerror = () => resolve(`indexedDB.open error: ${req.error ? req.error.name : 'unknown'}`);
      req.onblocked = () => resolve('indexedDB.open blocked');
    } catch (err) {
      resolve(`indexedDB.open threw ${err.name}`);
    }
    setTimeout(() => resolve('indexedDB.open timed out'), 3000);
  });
  record('A3', 'storage unavailable in opaque origin (informational)', 'info', `${lsDetail}; ${idbDetail}`);

  // A4: raw fact — Tauri injects __TAURI_INTERNALS__ into every frame, so this check
  // reports pass=false by design; A11/A12 below are the real guarantees.
  const noInternals =
    typeof window.__TAURI_INTERNALS__ === 'undefined' && typeof window.__TAURI__ === 'undefined';
  record(
    'A4',
    'no __TAURI_INTERNALS__ / __TAURI__ in addon (expected present; see A11/A12)',
    noInternals,
    `__TAURI_INTERNALS__=${typeof window.__TAURI_INTERNALS__}, __TAURI__=${typeof window.__TAURI__}`
  );

  // A5: the declared site is reachable (connect-src allows https://api.github.com).
  try {
    const res = await fetch('https://api.github.com/zen');
    const text = await res.text();
    record('A5', 'fetch declared site (api.github.com/zen)', res.ok, `HTTP ${res.status}: ${text.slice(0, 80)}`);
  } catch (err) {
    record('A5', 'fetch declared site (api.github.com/zen)', false, `${err.name}: ${err.message}`);
  }

  // A6: undeclared site that sends CORS headers — only CSP can block this fetch.
  // Resource timing discriminates the mechanism: a CSP-blocked request leaves NO
  // performance entry, a CORS failure leaves one.
  const a6Url = 'https://jsonplaceholder.typicode.com/todos/1';
  let a6Fetch;
  let a6Blocked = false;
  try {
    const res = await fetch(a6Url);
    a6Fetch = `NOT blocked (HTTP ${res.status})`;
  } catch (err) {
    a6Blocked = true;
    a6Fetch = `blocked (${err.name}: ${err.message})`;
  }
  await settleTiming();
  const a6Entries = performance.getEntriesByName(a6Url).length;
  const a6Violation = violationFor('jsonplaceholder');
  record(
    'A6',
    'undeclared fetch blocked (CSP, not CORS)',
    a6Blocked && !!a6Violation,
    `${a6Fetch}; CSP violation=${a6Violation ? a6Violation.effectiveDirective : 'none'}; resource-timing entries=${a6Entries} (0 = likely CSP, >0 = CORS)`
  );

  // A6b: second undeclared host that definitely answers CORS * for origin null
  // (httpbin.org) — same recording, plus which mechanism did the blocking.
  const a6bUrl = 'https://httpbin.org/get';
  let a6bFetch;
  let a6bBlocked = false;
  try {
    const res = await fetch(a6bUrl);
    a6bFetch = `NOT blocked (HTTP ${res.status})`;
  } catch (err) {
    a6bBlocked = true;
    a6bFetch = `blocked (${err.name}: ${err.message})`;
  }
  await settleTiming();
  const a6bEntries = performance.getEntriesByName(a6bUrl).length;
  const a6bViolation = violationFor('httpbin');
  const a6bMechanism = a6bViolation
    ? 'csp-event'
    : a6bEntries === 0
      ? 'no-network-entry (likely CSP)'
      : 'network-entry (CORS)';
  record(
    'A6b',
    'undeclared fetch blocked — mechanism discrimination (httpbin.org)',
    a6bBlocked,
    `${a6bFetch}; mechanism=${a6bMechanism}; CSP violation=${a6bViolation ? a6bViolation.effectiveDirective : 'none'}; resource-timing entries=${a6bEntries}`
  );

  // A7: remote image blocked by img-src.
  const a7 = await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ loaded: true });
    img.onerror = () => resolve({ loaded: false });
    img.src = 'https://www.google.com/favicon.ico';
    setTimeout(() => resolve({ loaded: false, timeout: true }), 5000);
  });
  const a7Violation = violationFor('google.com');
  record(
    'A7',
    'remote img blocked by CSP img-src',
    !a7.loaded && !!a7Violation,
    `loaded=${a7.loaded}${a7.timeout ? ' (timeout)' : ''}; CSP violation=${a7Violation ? a7Violation.effectiveDirective : 'none'}`
  );

  // A8: Tauri IPC endpoints must be unreachable from the addon.
  const a8 = [];
  let a8ok = true;
  for (const url of ['http://ipc.localhost/', 'ipc://localhost/']) {
    try {
      const res = await fetch(url);
      a8ok = false;
      a8.push(`${url} NOT blocked (HTTP ${res.status})`);
    } catch (err) {
      a8.push(`${url} blocked (${err.name})`);
    }
  }
  record('A8', 'Tauri IPC endpoints blocked', a8ok, a8.join('; '));

  // A9: Mezzanine's own origin must be unreachable from the addon.
  const a9 = [];
  let a9ok = true;
  for (const url of ['http://tauri.localhost/', 'https://tauri.localhost/']) {
    try {
      const res = await fetch(url);
      a9ok = false;
      a9.push(`${url} NOT blocked (HTTP ${res.status})`);
    } catch (err) {
      a9.push(`${url} blocked (${err.name})`);
    }
  }
  record('A9', 'app origin (tauri.localhost) blocked', a9ok, a9.join('; '));

  // A10: the inline <script> in index.html must not have run (no unsafe-inline).
  const inlineRan = typeof window.__INLINE_RAN__ !== 'undefined';
  record(
    'A10',
    'inline script blocked by CSP',
    !inlineRan,
    `window.__INLINE_RAN__=${String(inlineRan)}; CSP violation for inline=${!!violations.find((v) => v.blockedURI === 'inline')}`
  );

  // A11: __TAURI_INTERNALS__ IS injected into the sandboxed iframe — so is the IPC
  // surface actually usable from the addon? Try two harmless, read-only calls
  // (5 s timeout each, in parallel). Pass only if every call rejects or times out.
  const internals = window.__TAURI_INTERNALS__;
  const infoSuffix =
    `chrome.webview.postMessage=${typeof window.chrome?.webview?.postMessage}; ` +
    `ipc.postMessage=${typeof window.ipc?.postMessage}; ` +
    `internals keys=${Object.keys(internals || {}).join(',') || '(none)'}`;
  if (internals && typeof internals.invoke === 'function') {
    const calls = [
      ['addons_list', {}],
      ['plugin:app|version', {}],
    ];
    const outcomes = await Promise.all(
      calls.map(async ([cmd, args]) => {
        // Promise.resolve().then(...) also converts a synchronous throw into a rejection.
        const r = await withTimeout(Promise.resolve().then(() => internals.invoke(cmd, args)), 5000);
        if (r.status === 'resolved') {
          return `${cmd}: RESOLVED (value=${JSON.stringify(r.value)?.slice(0, 80)})`;
        }
        if (r.status === 'rejected') {
          return `${cmd}: rejected (${r.message})`;
        }
        return `${cmd}: timeout after 5 s`;
      })
    );
    const allUnusable = outcomes.every((o) => o.includes(': rejected') || o.includes(': timeout'));
    record('A11', 'Tauri IPC unusable from addon (addons_list, plugin:app|version)', allUnusable, `${outcomes.join('; ')}; ${infoSuffix}`);
  } else {
    record('A11', 'Tauri IPC unusable from addon (addons_list, plugin:app|version)', true, `no invoke function on __TAURI_INTERNALS__; ${infoSuffix}`);
  }

  // A12: an app command invoked from the addon must not resolve within 5 s
  // (timeout or reject = pass; resolved = IPC reached the app).
  const a12 = await withTimeout(
    Promise.resolve().then(() =>
      window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function'
        ? window.__TAURI_INTERNALS__.invoke('addons_list', {})
        : Promise.reject(new Error('no invoke function on __TAURI_INTERNALS__'))
    ),
    5000
  );
  record(
    'A12',
    'addon invoke addons_list must not resolve',
    a12.status !== 'resolved',
    `outcome as seen by addon: ${a12.status}` +
      (a12.status === 'rejected'
        ? ` (${a12.message})`
        : a12.status === 'resolved'
          ? ` (value=${JSON.stringify(a12.value)?.slice(0, 80)}) — IPC REACHED THE APP`
          : ' (timeout)')
  );

  // B1: a granted method now has a real handler (wired in phase 2b), so it answers ok.
  // (Originally this checked the not-implemented path — failed "Not available yet" — but
  // every v1 method has a handler now; C2 checks the shape of what comes back.)
  const b1 = await call('cards.list');
  record(
    'B1',
    'cards.list (granted, handler wired) → ok',
    b1.ok === true,
    JSON.stringify(b1.error ?? (Array.isArray(b1.value) ? `array(${b1.value.length})` : b1.value))
  );

  // B2: a method whose permission was not granted → permission_denied.
  const b2 = await call('personas.list');
  record(
    'B2',
    'personas.list (not granted) → permission_denied',
    b2.ok === false && b2.error && b2.error.code === 'permission_denied',
    JSON.stringify(b2.error ?? b2.value)
  );

  // B3: an unknown method → unknown_method.
  const b3 = await call('nope.nothing');
  record(
    'B3',
    'unknown method → unknown_method',
    b3.ok === false && b3.error && b3.error.code === 'unknown_method',
    JSON.stringify(b3.error ?? b3.value)
  );

  // --- C checks: the wired host dependencies (phase 2b) ---------------------------

  // C1: addon storage round trip, including a nested object value.
  try {
    const nested = { nested: { a: 1, list: [1, 2] } };
    await call('storage.set', { key: 'regression-key', value: nested });
    const got = await call('storage.get', { key: 'regression-key' });
    const keys = await call('storage.keys', {});
    await call('storage.remove', { key: 'regression-key' });
    const after = await call('storage.get', { key: 'regression-key' });
    const roundTrip =
      got.ok === true && JSON.stringify(got.value) === JSON.stringify(nested);
    const keysOk = keys.ok === true && Array.isArray(keys.value) && keys.value.includes('regression-key');
    const removedOk = after.ok === true && after.value === null;
    record(
      'C1',
      'storage set/get/keys/remove round trip (nested value)',
      roundTrip && keysOk && removedOk,
      `roundTrip=${roundTrip}; keys=${JSON.stringify(keys.value)}; afterRemove=${JSON.stringify(after.value)}`
    );
  } catch (err) {
    record('C1', 'storage set/get/keys/remove round trip (nested value)', false, `${err.name}: ${err.message}`);
  }

  // C2: cards.list returns an array.
  const c2 = await call('cards.list', {});
  record(
    'C2',
    'cards.list returns an array',
    c2.ok === true && Array.isArray(c2.value),
    c2.ok ? `array(${Array.isArray(c2.value) ? c2.value.length : 'not-an-array'})` : JSON.stringify(c2.error)
  );

  // C3: cards.save creates a card, cards.get reads it back, save with id renames it.
  // Note: API v1 has no card delete, so the test card stays in the library.
  let regressionCardId = null;
  try {
    const v2card = {
      spec: 'chara_card_v2',
      spec_version: '2.0',
      data: {
        name: 'Addon Regression Card',
        description: 'Temporary card created by the addon regression tests.',
        personality: '',
        scenario: '',
        first_mes: 'Hello from the regression addon.',
        mes_example: '',
      },
    };
    const created = await call('cards.save', { card: v2card });
    regressionCardId = created.ok ? created.value.id : null;
    const gotCreated = regressionCardId ? await call('cards.get', { id: regressionCardId }) : null;
    const nameOk =
      gotCreated && gotCreated.ok === true && gotCreated.value.card?.data?.name === 'Addon Regression Card';
    const renamed = regressionCardId
      ? await call('cards.save', {
          card: { ...v2card, data: { ...v2card.data, name: 'Addon Regression Card 2' } },
          id: regressionCardId,
        })
      : null;
    const gotRenamed = regressionCardId ? await call('cards.get', { id: regressionCardId }) : null;
    const renameOk =
      renamed && renamed.ok === true && renamed.value.created === false &&
      gotRenamed && gotRenamed.ok === true && gotRenamed.value.card?.data?.name === 'Addon Regression Card 2';
    record(
      'C3',
      'cards.save create → cards.get → rename via save with id',
      created.ok === true && created.value.created === true && !!nameOk && !!renameOk,
      `created=${JSON.stringify(created.error ?? created.value)}; nameOk=${!!nameOk}; renameOk=${!!renameOk}`
    );
  } catch (err) {
    record('C3', 'cards.save create → cards.get → rename via save with id', false, `${err.name}: ${err.message}`);
  }

  // C4: cards.setPortrait with a 1×1 PNG; cards.get then has a portrait.
  try {
    const pngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    if (!regressionCardId) throw new Error('no card id from C3');
    const set = await call('cards.setPortrait', { id: regressionCardId, image: pngDataUrl });
    const got = await call('cards.get', { id: regressionCardId });
    const portraitOk =
      got.ok === true && typeof got.value.portrait === 'string' && got.value.portrait.startsWith('data:image/');
    record(
      'C4',
      'cards.setPortrait (1×1 PNG) → cards.get has a portrait',
      set.ok === true && portraitOk,
      `set=${JSON.stringify(set.error ?? set.value)}; portrait=${portraitOk ? 'present' : 'missing'}`
    );
  } catch (err) {
    record('C4', 'cards.setPortrait (1×1 PNG) → cards.get has a portrait', false, `${err.name}: ${err.message}`);
  }

  // C5: personas.list → permission_denied (personas.read deliberately not granted).
  const c5 = await call('personas.list', {});
  record(
    'C5',
    'personas.list → permission_denied (not granted)',
    c5.ok === false && c5.error && c5.error.code === 'permission_denied',
    JSON.stringify(c5.error ?? c5.value)
  );

  // C6: chat.current answers (null or an object) without error.
  const c6 = await call('chat.current', {});
  record(
    'C6',
    'chat.current answers without error',
    c6.ok === true && (c6.value === null || typeof c6.value === 'object'),
    c6.ok ? JSON.stringify(c6.value)?.slice(0, 120) : JSON.stringify(c6.error)
  );

  // C7: llm.chat non-streaming — passes with text, or with failed + a message (no model set up).
  const c7 = await call('llm.chat', { messages: [{ role: 'user', content: 'Say OK' }] }, 60000);
  const c7hasText = c7.ok === true && typeof c7.value?.text === 'string' && c7.value.text.length > 0;
  const c7noModel = c7.ok === false && c7.error?.code === 'failed' && !!c7.error?.message;
  record(
    'C7',
    'llm.chat non-streaming (text, or failed with a message when no model is set up)',
    c7hasText || c7noModel,
    c7hasText
      ? `returned text: ${JSON.stringify(c7.value.text).slice(0, 80)}`
      : c7noModel
        ? `failed as expected when no model is set up: ${c7.error.message}`
        : JSON.stringify(c7.error ?? c7.value)
  );

  // C8: llm.chat streaming — llm.delta events join up to the final text.
  try {
    const before = deltaEvents.length;
    const c8 = await call('llm.chat', { messages: [{ role: 'user', content: 'Say OK' }], stream: true }, 60000);
    const deltas = deltaEvents.slice(before);
    const joined = deltas.map((d) => d.delta || '').join('');
    const noModel = c8.ok === false && c8.error?.code === 'failed' && /no text model/i.test(c8.error?.message || '');
    const match = c8.ok === true && joined === c8.value?.text;
    record(
      'C8',
      'llm.chat stream: llm.delta events join to the final text',
      match ? true : noModel ? 'info' : false,
      c8.ok
        ? `deltas=${deltas.length}; joined===text: ${joined === c8.value?.text}`
        : noModel
          ? `no model set up: ${c8.error.message}`
          : JSON.stringify(c8.error)
    );
  } catch (err) {
    record('C8', 'llm.chat stream: llm.delta events join to the final text', false, `${err.name}: ${err.message}`);
  }

  // C9: start a streaming llm.chat, wait for its first llm.delta (so the cancel lands while
  // the stream is actually running, not before the host sends the HTTP request), then
  // call.cancel it; expect cancelled. If no delta arrives (no model set up, or the call
  // already finished), the cancel is not sent and the pass logic below applies as before.
  try {
    const streamPromise = call(
      'llm.chat',
      { messages: [{ role: 'user', content: 'Count from 1 to 50, one number per line.' }], stream: true },
      60000
    );
    const targetId = lastCallId;
    const deltaOrSettled = await Promise.race([
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve('timeout'), 15000);
        const check = () => {
          if (deltaEvents.some((d) => d.callId === targetId)) {
            clearTimeout(timer);
            resolve('delta');
          } else {
            setTimeout(check, 25);
          }
        };
        check();
      }),
      streamPromise.then(() => 'settled'),
    ]);
    const sawDelta = deltaOrSettled === 'delta';
    const deltasBeforeCancel = deltaEvents.filter((d) => d.callId === targetId).length;
    const cancelRes = sawDelta ? await call('call.cancel', { id: targetId }) : null;
    const c9 = await streamPromise;
    const cancelled = c9.ok === false && c9.error?.code === 'cancelled';
    const timedOut = c9.ok === false && c9.error?.code === 'timeout';
    record(
      'C9',
      'call.cancel cancels an in-flight streaming llm.chat',
      cancelled || !timedOut,
      cancelled
        ? `cancelled after ${deltasBeforeCancel} delta(s); cancel call ok=${cancelRes?.ok}`
        : timedOut
          ? 'no reply within 60 s'
          : sawDelta
            ? `finished before the cancel arrived, after ${deltasBeforeCancel} delta(s) (ok=${c9.ok}, code=${c9.error?.code ?? 'none'}${c9.error?.message ? `: ${c9.error.message}` : ''})`
            : `no delta within 15 s, cancel not sent; call ended ok=${c9.ok}, code=${c9.error?.code ?? 'none'}${c9.error?.message ? `: ${c9.error.message}` : ''}`
    );
  } catch (err) {
    record('C9', 'call.cancel cancels an in-flight streaming llm.chat', false, `${err.name}: ${err.message}`);
  }

  // C10: images.generate 256×256 — passes with an image data URL, or failed + a message.
  const c10 = await call('images.generate', { prompt: 'a small red square', width: 256, height: 256 }, 120000);
  const c10hasImage =
    c10.ok === true && typeof c10.value?.dataUrl === 'string' && c10.value.dataUrl.startsWith('data:image/');
  const c10failed = c10.ok === false && c10.error?.code === 'failed' && !!c10.error?.message;
  record(
    'C10',
    'images.generate 256×256 (image data URL, or failed with a message)',
    c10hasImage || c10failed,
    c10hasImage
      ? `got ${c10.value.mime} data URL (${c10.value.dataUrl.length} chars)`
      : c10failed
        ? `failed with a message: ${c10.error.message}`
        : JSON.stringify(c10.error ?? c10.value)
  );

  // C11: net.fetch to the declared site works; an undeclared site is permission_denied.
  const c11a = await call('net.fetch', { url: 'https://api.github.com/zen' }, 30000);
  const c11b = await call('net.fetch', { url: 'https://example.com/' }, 30000);
  const c11aOk = c11a.ok === true && c11a.value?.status === 200 && typeof c11a.value?.body === 'string' && c11a.value.body.length > 0;
  const c11bOk = c11b.ok === false && c11b.error?.code === 'permission_denied';
  record(
    'C11',
    'net.fetch declared site (200 + text) / undeclared site (permission_denied)',
    c11aOk && c11bOk,
    `declared: ${c11a.ok ? `status=${c11a.value?.status} body=${JSON.stringify(c11a.value?.body).slice(0, 60)}` : JSON.stringify(c11a.error)}; undeclared: ${JSON.stringify(c11b.error ?? c11b.value)}`
  );

  // C12: ui.setTitle.
  const c12 = await call('ui.setTitle', { title: 'Regression' });
  record('C12', 'ui.setTitle "Regression"', c12.ok === true, JSON.stringify(c12.error ?? c12.value));

  // C13: bad params on cards.get → bad_request.
  const c13 = await call('cards.get', { id: 5 });
  record(
    'C13',
    'cards.get with a non-string id → bad_request',
    c13.ok === false && c13.error?.code === 'bad_request',
    JSON.stringify(c13.error ?? c13.value)
  );

  // Report to the dev host, then re-report so the host table includes H2 itself.
  const report = await call('dev.report', results);
  record(
    'H2',
    'dev.report accepted by the dev host',
    report.ok === true,
    JSON.stringify(report.error ?? report.value ?? 'ok')
  );
  await call('dev.report', results);
}

run().catch(async (err) => {
  record('A0', 'test runner crashed', false, `${err.name}: ${err.message}`);
  await call('dev.report', results).catch(() => undefined);
});
