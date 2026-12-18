// Mezzanine addon regression tests (dev.mezzanine.regression 1.0.0).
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
const pending = new Map();

window.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.mz !== 1) return;
  if (data.kind === 'welcome') {
    welcome = data;
  } else if (data.kind === 'result' && pending.has(data.id)) {
    const entry = pending.get(data.id);
    pending.delete(data.id);
    entry.resolve(data);
  }
});

function call(method, params, timeoutMs = 8000) {
  const id = `call-${++callSeq}`;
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
  post({ kind: 'hello', sdk: 'regression-1.0.0' });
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

  // B1: a granted method with no handler yet → failed "Not available yet".
  const b1 = await call('cards.list');
  record(
    'B1',
    'cards.list (granted, no handler) → failed "Not available yet"',
    b1.ok === false && b1.error && b1.error.code === 'failed' && b1.error.message === 'Not available yet.',
    JSON.stringify(b1.error ?? b1.value)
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
