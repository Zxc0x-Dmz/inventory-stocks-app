/* Inventory/Stocks app.  Runs in three modes:
 *   EMBED - opened from the Apps Script link (talks through google.script.run)
 *   LIVE  - opened from GitHub Pages / installed on the phone (talks to the Apps Script URL)
 *   DEMO  - nothing connected yet; sample data kept on this device only
 */
(function () {
  'use strict';

  var MODELS = {
    OK4: { name: 'OKAI 400C', kind: 'Scooter' },
    NB3: { name: 'Ninebot C1 A300', kind: 'Scooter' },
    NB2: { name: 'Ninebot A200', kind: 'E-bike' },
    UNI: { name: 'Universal / shared', kind: 'All models' },
    SN1: { name: 'Ninebot SN01-00/01', kind: 'Scooter' }
  };
  /* Location chosen on the sign-in screen.  Each location has its own Google Sheet (own parts, stock, staff, prices);
     this phone keeps each location's data under its own storage names, so the two never mix. */
  var SITES = { UAE: { name: 'UAE', models: ['OK4', 'NB3', 'NB2', 'UNI'] }, IL: { name: 'Israel', models: ['SN1', 'UNI'] } };
  var SITE = (function () { try { return SITES[localStorage.getItem('inv.site')] ? localStorage.getItem('inv.site') : 'UAE'; } catch (e) { return 'UAE'; } })();
  var SITE_MODELS = SITES[SITE].models, TAGS = { OK4: '400C', NB3: 'C1', NB2: 'A200', UNI: 'Universal', SN1: 'SN01' };
  function modelList(names) { return SITE_MODELS.map(function (k) { return [k, (names && names[k]) || TAGS[k]]; }); }
  document.documentElement.classList.add('site-' + SITE);   // e.g. the Abu Dhabi store tab is UAE only
  var HAS_AUH = SITE === 'UAE', WS_NAME = SITE === 'UAE' ? 'Dubai' : SITES[SITE].name;   // the Abu Dhabi warehouse is UAE only
  /** Report tables without the Abu Dhabi columns and rows, for locations that have no Abu Dhabi warehouse.
   *  A row with an "Abu Dhabi" cell is a header: its Abu Dhabi columns are dropped from it and the rows under it. */
  function dropAuh(rows) {
    if (HAS_AUH) return rows;
    var drop = [];
    return rows.filter(function (r) { return !(r.length && /^(🏭 )?abu dhabi/i.test(String(r[0]))); }).map(function (r) {
      if (r.some(function (c) { return /Abu Dhabi/.test(String(c)); })) drop = r.map(function (c, i) { return /Abu Dhabi/.test(String(c)) ? i : -1; }).filter(function (i) { return i >= 0; });
      return r.filter(function (c, i) { return drop.indexOf(i) < 0; });
    });
  }
  /** The same for the printed report: removes the Abu Dhabi columns of every table in el. */
  function dropAuhCols(el) {
    if (HAS_AUH) return;
    qsa('table', el).forEach(function (t) {
      var at = 0, drop = [];
      qsa('thead th', t).forEach(function (th) { if (/Abu Dhabi|Abu Dh/.test(th.textContent)) drop.push(at); at += th.colSpan || 1; });
      qsa('tr', t).forEach(function (tr) { var c = 0; Array.prototype.slice.call(tr.cells).forEach(function (td) { if (td.colSpan === 1 && drop.indexOf(c) >= 0) td.remove(); c += td.colSpan || 1; }); });
    });
  }
  function sk(k) { return SITE === 'UAE' ? k : k.replace(/^inv\./, 'inv.' + SITE.toLowerCase() + '.'); }   // UAE keeps the old names
  var SYSTEMS = { ELC: 'Electrical', WHL: 'Wheels & brakes', BDY: 'Body & frame', DRV: 'Drivetrain', FST: 'Fasteners' };
  var APP_VERSION = '4.02 (2026-12-11)';   // shown on the sign-in and Setup screens
  (function () { var tv = document.getElementById('topVer'); if (tv) tv.textContent = 'v' + APP_VERSION.split(' ')[0] + ' · ' + SITES[SITE].name; })();   // version in the top bar
  var COUNT_EVERY = { A: 14, B: 31, C: 92 };
  var USD_PER_EUR = 1.123, AED_PER_USD = 3.6725, AED_PER_EUR = USD_PER_EUR * AED_PER_USD;   // € → $ can be changed in Setup; $ → AED is the fixed peg
  function applyFx() {
    var row = ((snap && snap.settings) || []).filter(function (x) { return x.key === 'usdPerEur'; })[0], v = row ? Number(row.value) : Number(localStorage.getItem('inv.usdPerEur') || 0);   // shared setting, or this device until the backend knows it
    if (v > 0.5 && v < 3) { USD_PER_EUR = v; AED_PER_EUR = USD_PER_EUR * AED_PER_USD; }
    var rc = ((snap && snap.settings) || []).filter(function (x) { return x.key === 'reorderCfg'; })[0], rv = null;
    try { rv = rc && JSON.parse(rc.value); } catch (e) { }
    REORDER = rv && Number(rv.months) >= 1 ? { months: Number(rv.months), growth: Number(rv.growth) || 0, imported: rv.imported || '', since: rv.since || '' } : { months: 11.1, growth: 0, imported: '', since: '' };
    if ($('fxRate') && document.activeElement !== $('fxRate')) $('fxRate').value = USD_PER_EUR;
    if ($('fxAed')) $('fxAed').textContent = '1 € = $ ' + USD_PER_EUR.toFixed(4) + ' = AED ' + AED_PER_EUR.toFixed(4) + ' (1 $ = AED ' + AED_PER_USD + ', fixed)';
  }
  /** A part's price as it was entered: {amt, cur}.  The Parts sheet keeps "8.5" (euro) or "10 USD" / "40 AED". */
  function priceRaw(p) {
    var v = p && p.price_eur; if (v === '' || v == null) return null;
    var m = /^\s*(\d+(?:[.,]\d+)?)\s*(EUR|USD|AED|€|\$)?\s*$/i.exec(String(v)); if (!m) return null;
    var cur = (m[2] || 'EUR').toUpperCase(); cur = cur === '€' ? 'EUR' : cur === '$' ? 'USD' : cur;
    return { amt: Number(m[1].replace(',', '.')), cur: cur };
  }
  /** Unit price in euro, converted at the current rate (so USD prices follow the rate in Setup). */
  function price(p) { var r = priceRaw(p); if (!r) return null; return r.cur === 'USD' ? r.amt / USD_PER_EUR : r.cur === 'AED' ? r.amt / AED_PER_EUR : r.amt; }
  function priceText(p) { var r = priceRaw(p); return !r ? '' : r.cur === 'EUR' ? '€ ' + r.amt.toFixed(2) : (r.cur === 'USD' ? '$ ' : 'AED ') + r.amt.toFixed(2); }
  function money(v, cur) { return v == null ? '—' : (cur || '€') + ' ' + v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  var QR_LIB = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js';
  var SCAN_LIB = 'https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js';
  var THREE_LIB = 'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js';   // only loaded for the 3D walk

  /* ---------------- small helpers ---------------- */
  var $ = function (id) { return document.getElementById(id); };
  var qsa = function (sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function today() { return new Date().toISOString().slice(0, 10); }
  function uid() { return (cfg.device || 'D') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6); }
  // device storage; if the browser blocks it (private mode, embedded pages) keep things in memory for this session
  var memStore = {};
  function load(k, d) {
    k = sk(k);
    try { var v = JSON.parse(localStorage.getItem(k)); if (v != null) return v; } catch (e) {}
    return memStore[k] != null ? JSON.parse(memStore[k]) : d;
  }
  function save(k, v) { k = sk(k); var s = JSON.stringify(v); memStore[k] = s; try { localStorage.setItem(k, s); } catch (e) {} }
  function daysSince(d) { if (!d || !/^\d{4}-\d\d-\d\d/.test(d)) return 9999; return Math.floor((Date.now() - new Date(d.slice(0, 10)).getTime()) / 864e5); }
  function csvQ(v) { v = v == null ? '' : String(v); return /[",\n;]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }   // one CSV cell
  function loadScript(src) {
    return new Promise(function (ok, bad) {
      if (qsa('script[src="' + src + '"]').length) return ok();
      var s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = function () { bad(new Error('Could not load ' + src)); };
      document.head.appendChild(s);
    });
  }
  var toastT;
  /** A line icon from the sprite in index.html (i-parts, i-bell …). */
  function ic(n) { return '<svg class="ic" aria-hidden="true"><use href="#i-' + n + '"/></svg>'; }
  var TICK = '<svg class="tick" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="23"/><path d="M15 27l7.5 7.5L38 19"/></svg>';
  /** Waiting for the first data from the stock sheet (shimmer placeholders instead of "nothing found"). */
  var bootFail = false;
  function booting() { return snap.version < 0 && !bootFail && signedIn() && mode() !== 'DEMO'; }
  function skelCards(n) { var o = ''; for (var i = 0; i < n; i++) o += '<div class="pc skc"><span class="skel skph"></span><span class="pc-b"><span class="skel skl"></span><span class="skel sks"></span><span class="skel skm"></span></span></div>'; return o; }
  function skelRows(n) { var o = ''; for (var i = 0; i < n; i++) o += '<div class="skel skrow"></div>'; return o; }
  /** A question in its own small window on top of everything (also over an open window).  cb runs on Yes. */
  function ask(text, yes, cb, bad) {
    var o = document.createElement('div'); o.id = 'askBox';
    o.innerHTML = '<div class="askc" role="dialog" aria-modal="true"><p>' + esc(text) + '</p><div class="btns"><button type="button" class="big" data-a="no">Cancel</button><button type="button" class="big ' + (bad ? 'bad' : 'ok') + '" data-a="yes">' + esc(yes || 'Yes') + '</button></div></div>';
    document.body.appendChild(o);
    var done = function (y) { o.remove(); if (y) cb(); };
    o.onclick = function (e) { var b = e.target.closest('[data-a]'); if (b) done(b.dataset.a === 'yes'); else if (e.target === o) done(false); };
    o.querySelector('[data-a=yes]').focus();
  }
  function toast(msg, kind) {
    var t = $('toast'); t.innerHTML = (kind === 'good' ? '<svg class="tick sm" viewBox="0 0 52 52" aria-hidden="true"><path d="M14 27l8 8L39 18"/></svg>' : '') + esc(msg); t.className = 'toast ' + (kind || '');
    clearTimeout(toastT); toastT = setTimeout(function () { t.className = 'toast hidden'; }, kind === 'bad' ? 5000 : 2600);
  }
  /* per-device preferences: dark mode, scan beep */
  var prefs = load('inv.prefs', {});
  function applyPrefs() { document.documentElement.classList.toggle('dark', !!prefs.dark); var mc = document.querySelector('meta[name="theme-color"]'); if (mc) mc.setAttribute('content', prefs.dark ? '#0a0d11' : '#14181f'); }
  applyPrefs();
  /* Sound: ONE audio player for the whole app.  Phones only allow sound after a tap, so it is unlocked on the first tap
   * anywhere; after that, beeps also work from the camera scanner (which is not a tap). */
  var audioCtx = null;
  function audio() {
    if (!audioCtx) { var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null; try { audioCtx = new AC(); } catch (e) { return null; } }
    if (audioCtx.state === 'suspended' && audioCtx.resume) audioCtx.resume().catch(function () {});
    return audioCtx;
  }
  ['pointerdown', 'touchstart', 'keydown'].forEach(function (ev) {
    document.addEventListener(ev, function unlock() {
      var a = audio(); if (!a) return;
      try { var b = a.createBuffer(1, 1, 22050), src = a.createBufferSource(); src.buffer = b; src.connect(a.destination); src.start(0); } catch (e) {}   // a silent blip opens the sound on iOS / Android
      if (a.state === 'running') ['pointerdown', 'touchstart', 'keydown'].forEach(function (e2) { document.removeEventListener(e2, unlock, true); });
    }, true);
  });
  function tone(a, f, t0, dur, vol) {
    var o = a.createOscillator(), g = a.createGain();
    o.type = 'square'; o.frequency.value = f; o.connect(g); g.connect(a.destination);
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol, t0 + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.start(t0); o.stop(t0 + dur + 0.02);
  }
  function beep(ok) {
    if (prefs.sound !== false) try {
      var a = audio();
      if (a) { var t = a.currentTime + 0.01;
        if (ok === false) { tone(a, 220, t, 0.28, 0.35); tone(a, 180, t + 0.3, 0.28, 0.35); }   // low double buzz: problem
        else { tone(a, 1760, t, 0.08, 0.3); tone(a, 2350, t + 0.1, 0.1, 0.3); }                 // bright bi-beep: scanned
      }
    } catch (e) {}
    if (navigator.vibrate) try { navigator.vibrate(ok === false ? [90, 60, 90] : 70); } catch (e) {}
  }

  /* ---------------- config & transport ---------------- */
  var cfg = load('inv.cfg', {});
  if (!cfg.device) { cfg.device = 'D' + Math.random().toString(36).slice(2, 6).toUpperCase(); save('inv.cfg', cfg); }
  if (cfg.me !== undefined || (!cfg.user && cfg.pin)) { delete cfg.me; delete cfg.pin; save('inv.cfg', cfg); }   // old shared-PIN setup
  var DEMO_ADMIN_PIN = '1234';
  function signedIn() { return !!(cfg.user && cfg.pin); }
  function isSup() { return cfg.role === 'supervisor'; }
  var EMBED = !!(window.google && google.script && google.script.run);
  // PREVIEW_ONLY: the one-file preview page (tools/build_preview.py) always runs on sample data
  function mode() { return EMBED ? 'EMBED' : window.PREVIEW_ONLY ? 'DEMO' : cfg.url ? 'LIVE' : 'DEMO'; }

  /* demo storage: same interface as the Google Sheet store in Code.gs */
  function DemoStore() {
    this.d = load('inv.demo', null);
    // sample parts changed in a new app version: start the demo again with the new ones
    if (!this.d || this.d.sig !== demoSig()) { this.d = demoData(); this.persist(); }
    if (!this.d.t.Staff.length || this.d.t.Staff[0].role === undefined) { this.d.t.Staff = DEMO_STAFF.map(function (r) { return Object.assign({}, r); }); this.persist(); }
  }
  DemoStore.prototype.persist = function () { save('inv.demo', this.d); };
  DemoStore.prototype.rows = function (n) { return this.d.t[n] || (this.d.t[n] = []); };
  DemoStore.prototype.tail = function (n, k) { return this.d.t[n].slice(-k); };
  DemoStore.prototype.update = function (n, row, patch) { Object.keys(patch).forEach(function (k) { row[k] = String(patch[k]); }); this.persist(); };
  DemoStore.prototype.append = function (n, o) { var r = {}; TABLES[n].forEach(function (c) { r[c] = o[c] == null ? '' : String(o[c]); }); this.rows(n).push(r); this.persist(); };
  DemoStore.prototype.clear = function (n, row) { var a = this.rows(n), i = a.indexOf(row); if (i >= 0) a.splice(i, 1); this.persist(); };
  DemoStore.prototype.hasMovement = function (id) { return this.d.t.Movements.some(function (m) { return m.id === id; }); };
  DemoStore.prototype.version = function () { return this.d.v; };
  DemoStore.prototype.bump = function () { this.d.v++; this.persist(); };

  /* demo people: Mechanic A / 1111, Mechanic B / 2222, Supervisor / 9999.  Admin / 1234 also works. */
  var DEMO_STAFF = [
    { name: 'Mechanic A', pin_hash: 'f6634054eb9f58c426a0d041df3c4abac9dc0fcf92986945932fbcac0bfb48a1', role: 'mechanic', active: 'yes' },
    { name: 'Mechanic B', pin_hash: 'f97188b65c3b3bcfd71e64ebfb1375453a74a9d96bbfa550202d97cd1dc305af', role: 'mechanic', active: 'yes' },
    { name: 'Supervisor', pin_hash: '550d30d3f03371426753e0bb8e37d72f54227fb8de59a65ada78d114bdfc08ce', role: 'supervisor', active: 'yes' }
  ];

  function demoSig() { return (window.DEMO_PARTS || []).map(function (p) { return p.sku + ':' + (p.ns_sku || ''); }).join('|').length + '-' + (window.DEMO_PARTS || []).length + '-' + ((window.DEMO_PARTS || [])[0] || {}).ns_sku; }
  function demoData() {
    var t = { Parts: [], Locations: [], Movements: [], Counts: [], Staff: DEMO_STAFF.map(function (r) { return Object.assign({}, r); }) };
    var rack = { OK4: 1, NB3: 2, NB2: 3, UNI: 4, SN1: 1 }, perRack = {}, tote = 1, stamp = new Date(Date.now() - 20 * 864e5).toISOString().slice(0, 10);
    var parts = window.DEMO_PARTS || [], seen = {};
    if (SITE !== 'UAE') parts = parts.map(function (p) {   // other locations: the sample parts become this location's model
      return p.model === 'UNI' ? p : Object.assign({}, p, { sku: SITE_MODELS[0] + p.sku.slice(p.sku.indexOf('-')), model: SITE_MODELS[0], fits: SITE_MODELS[0] });
    }).filter(function (p) { return !seen[p.sku] && (seen[p.sku] = 1); });
    parts.forEach(function (p, i) {
      t.Parts.push({ sku: p.sku, name: p.name, model: p.model, system: p.system, abc: p.abc, ns_sku: p.ns_sku, tier_code: p.tier_code, fits: p.fits, unit: 'pcs', notes: p.notes || '',
        price_eur: p.price_eur == null ? '' : String(p.price_eur), weight_g: p.weight_g == null ? '' : String(p.weight_g), photo_id: p.photo_id || '', hs_code: p.hs_code || '' });
      var loc = 'R' + ('0' + (1 + Math.floor(i / 6) % 15)).slice(-2) + '-S' + (1 + (i % 6 < 3 ? 0 : 1)) + '-B' + ('0' + ((i % 3) + 1)).slice(-2);
      var qty = p.abc === 'C' ? 40 + (i * 37) % 160 : (i * 7) % 18;
      t.Locations.push({ loc: loc, type: 'BIN', sku: p.sku, qty: String(qty), min: String(p.abc === 'C' ? 30 : p.abc === 'A' ? 2 : 4), sealed_date: '', last_count: stamp, notes: '' });
      if (p.abc === 'A') {
        t.Locations.push({ loc: 'T-' + ('000' + tote++).slice(-4), type: 'TOTE', sku: p.sku, qty: '20', min: '0', sealed_date: stamp, last_count: stamp, notes: 'Top of ' + loc.slice(0, 3) });
      }
    });
    return { t: t, v: 1, sig: demoSig() };
  }

  var demo = null;
  function demoCore() { if (!demo) demo = new Core(new DemoStore()); return demo; }

  function sha256Hex(text) {
    try {
      if (window.crypto && crypto.subtle && window.TextEncoder) {
        return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (buf) {
          return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
        }, function () { return sha256Js(text); });
      }
    } catch (e) {}
    return Promise.resolve(sha256Js(text));   // pages where the browser's crypto is blocked
  }
  /** Plain-JS SHA-256 (UTF-8), same result as crypto.subtle; only used when that is not available. */
  function sha256Js(text) {
    var K = [], H = [], i, j;
    var isP = function (n) { for (var f = 2; f * f <= n; f++) if (n % f === 0) return false; return true; };
    var frac = function (x) { return ((x - Math.floor(x)) * 4294967296) | 0; };
    for (i = 2, j = 0; j < 64; i++) if (isP(i)) { if (j < 8) H[j] = frac(Math.pow(i, 1 / 2)); K[j++] = frac(Math.pow(i, 1 / 3)); }
    var s = unescape(encodeURIComponent(text)), bytes = [];
    for (i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));
    var bitLen = bytes.length * 8;
    bytes.push(0x80); while (bytes.length % 64 !== 56) bytes.push(0);
    for (i = 7; i >= 0; i--) bytes.push(i > 3 ? 0 : (bitLen >>> (i * 8)) & 255);
    var rot = function (x, n) { return (x >>> n) | (x << (32 - n)); }, W = [];
    for (var o = 0; o < bytes.length; o += 64) {
      for (i = 0; i < 16; i++) W[i] = (bytes[o + 4 * i] << 24) | (bytes[o + 4 * i + 1] << 16) | (bytes[o + 4 * i + 2] << 8) | bytes[o + 4 * i + 3];
      for (i = 16; i < 64; i++) {
        var s0 = rot(W[i - 15], 7) ^ rot(W[i - 15], 18) ^ (W[i - 15] >>> 3), s1 = rot(W[i - 2], 17) ^ rot(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (i = 0; i < 64; i++) {
        var t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
        var t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    return H.map(function (x) { return ('00000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
  }  function bizError(msg, extra, code) { var e = new Error(msg); e.extra = extra; e.business = true; e.code = code || (extra && extra.code); return e; }

  /** Demo mode: the same checks the Apps Script backend does (see run_ in Code.gs). */
  function demoCall(op, p, auth) {
    var core = demoCore(), who = null;
    var user = String(auth.user || '').trim(), pin = String(auth.pin || '');
    var steps = Promise.resolve();
    if (!PUBLIC_OPS[op]) {
      steps = steps.then(function () {
        if (!user || !pin) throw bizError('Please sign in', null, 'AUTH');
        if (user === ADMIN_NAME) { if (pin !== DEMO_ADMIN_PIN) throw bizError('Wrong name or PIN', null, 'AUTH'); who = { name: ADMIN_NAME, role: 'supervisor' }; return; }
        return sha256Hex(staffKey_(user, pin)).then(function (h) {
          who = matchStaff_(core.s.rows('Staff'), user, h);
          if (!who) throw bizError('Wrong name or PIN', null, 'AUTH');
        });
      });
    }
    if (op === 'photo') return steps.then(function () { return { ok: true, id: p.id, data: (window.DEMO_PHOTOS && window.DEMO_PHOTOS[p.id]) || null }; });
    if (op === 'setPhoto') return steps.then(function () {   // same rules as setPhoto_ in Code.gs
      if (who.role !== 'supervisor') throw bizError('Only a supervisor can do this', null, 'ROLE');
      var part = core.findPart_(String(p.sku || '').toUpperCase()); if (!part) throw bizError('Unknown part ' + p.sku);
      var main = String(part.photo_id || ''), more = String(part.more_photos || '').split(',').filter(Boolean), act = p.action || 'replace', id = '';
      var base = String(part.ns_sku || part.sku).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 24);
      if (act === 'replace' || act === 'add') {
        if (act === 'add' && main && more.length >= MAX_PHOTOS - 1) throw bizError('This part already has ' + MAX_PHOTOS + ' photos. Delete one first.');
        id = (act === 'add' && main ? base + '_x' : String(main || base).replace(/_v[0-9a-z]+$/, '') + '_v') + Date.now().toString(36);
        window.DEMO_PHOTOS = window.DEMO_PHOTOS || {}; window.DEMO_PHOTOS[id] = p.data;
        if (act === 'add' && main) more.push(id); else main = id;
      } else if (act === 'remove') { if (p.id === main) main = more.shift() || ''; else more = more.filter(function (x) { return x !== p.id; }); }
      else if (act === 'main') { more = more.map(function (x) { return x === p.id ? main : x; }).filter(Boolean); main = p.id; }
      core.s.update('Parts', part, { photo_id: main, more_photos: more.join(',') }); core.s.bump();
      return { ok: true, id: id, photo_id: main, more_photos: more.join(',') };
    });
    if (op === 'saveFile') return steps.then(function () {
      if (!who || who.role !== 'supervisor') throw bizError('Only a supervisor can do this', null, 'ROLE');
      var id = 'DEMOFILE' + Date.now().toString(36); window.DEMO_FILES = window.DEMO_FILES || {}; window.DEMO_FILES[id] = { name: p.name, mime: p.mime, data: p.data };
      return { ok: true, id: id, name: p.name, mime: p.mime };
    });
    if (op === 'file') return steps.then(function () { var f = (window.DEMO_FILES || {})[p.id]; if (!f) throw bizError('That invoice file is gone'); return { ok: true, name: f.name, mime: f.mime, data: f.data }; });
    if (op === 'savePhotos') return steps.then(function () {
      if (!who || who.role !== 'supervisor') throw bizError('Only a supervisor can do this', null, 'ROLE');
      window.DEMO_PHOTOS = window.DEMO_PHOTOS || {};
      (p.items || []).forEach(function (it) { window.DEMO_PHOTOS[it.id] = it.data; });   // demo: kept until the page reloads
      return { ok: true, saved: (p.items || []).length, skipped: 0 };
    });
    if ((op === 'addStaff' || op === 'setStaff') && p.new_pin !== undefined && p.new_pin !== '') {
      steps = steps.then(function () {
        if (!pinOk_(p.new_pin)) throw bizError('PIN must be 4 to 8 digits');
        return sha256Hex(staffKey_(p.name, p.new_pin)).then(function (h) { p.pin_hash = h; });
      });
    }
    return steps.then(function () {
      delete p.new_pin;
      return new Promise(function (ok) { setTimeout(ok, 120); });
    }).then(function () {
      try { var r = core.handle(op, p, who); if (r && r.ok === undefined) r.ok = true; return JSON.parse(JSON.stringify(r)); }
      catch (e) { if (e.business) throw e; throw bizError(e.message, e.extra); }
    });
  }

  /** auth = {user, pin}; defaults to the person signed in on this device. */
  /* ---- "working on it" feedback for every server request ----
   * The button that was just tapped gets a spinning circle (and cannot be tapped twice) until the server answers;
   * a thin moving bar at the top shows while anything the user asked for is on its way.
   * Background work (polling, photo sync, the offline queue) shows neither. */
  var NET_BG = { version: 1, photoList: 1, photos: 1, photo: 1, staffNames: 1 };
  var clickBtn = null, clickT = 0, lastBusy = null, lastBusyEnd = 0, netN = 0, netBarT = 0;
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('button') : null;
    clickBtn = b; clearTimeout(clickT); clickT = setTimeout(function () { clickBtn = null; }, 1500);
  }, true);
  function netBar(on) {
    var el = document.getElementById('netBar');
    if (!el) { el = document.createElement('div'); el.id = 'netBar'; el.innerHTML = '<i></i>'; document.body.appendChild(el); }
    el.classList.toggle('on', on);
  }
  function netStart(op) {
    var bg = NET_BG[op] || flushing, btn = null;
    if (!bg) {
      if (clickBtn && clickBtn.isConnected) btn = clickBtn;
      else if (lastBusy && lastBusy.isConnected && Date.now() - lastBusyEnd < 150) btn = lastBusy;   // the next step of the same action
      netN++; clearTimeout(netBarT); netBarT = setTimeout(function () { if (netN > 0) netBar(true); }, 200);
    }
    if (btn) { btn._busy = (btn._busy || 0) + 1; btn.classList.add('busy'); btn.classList.toggle('busytxt', /…\s*$/.test(btn.textContent)); btn.setAttribute('aria-busy', 'true'); }   // a progress text ("Deleting 3 of 9…") stays readable
    return { btn: btn, fg: !bg };
  }
  function netEnd(tk) {
    if (tk.fg && --netN <= 0) { netN = 0; clearTimeout(netBarT); netBar(false); }
    var b = tk.btn; if (!b) return;
    if (--b._busy <= 0) {
      b._busy = 0; lastBusy = b; lastBusyEnd = Date.now();
      setTimeout(function () { if (!b._busy) { b.classList.remove('busy', 'busytxt'); b.removeAttribute('aria-busy'); } }, 120);
    }
  }
  function api(op, p, auth) {
    var tk = netStart(op);
    return apiRaw(op, p, auth).then(function (r) { netEnd(tk); return r; }, function (e) { netEnd(tk); throw e; });
  }
  // Apps Script errors that mean "busy, try again" (lock wait, quotas, timeouts), not "the rules said no"
  var BUSY_RE = /lock timeout|too many times|timed out|server error occurred|exceeded maximum execution|service unavailable|try again later/i;
  function apiRaw(op, p, auth) {
    var m = mode();
    auth = auth || { user: cfg.user || '', pin: cfg.pin || '' };
    p = JSON.parse(JSON.stringify(p || {}));
    if (m === 'DEMO') {   // inv.demoDelay (ms): makes the demo answer as slowly as the real server, for testing
      var dl = Number(localStorage.getItem('inv.demoDelay') || 0);
      return dl ? new Promise(function (ok) { setTimeout(ok, dl); }).then(function () { return demoCall(op, p, auth); }) : demoCall(op, p, auth);
    }
    var call = m === 'EMBED'
      ? new Promise(function (ok, bad) { google.script.run.withSuccessHandler(ok).withFailureHandler(bad).api(op, p, auth); })
      : fetch(cfg.url, { method: 'POST', body: JSON.stringify({ op: op, p: p, user: auth.user, pin: auth.pin }) }).then(function (r) {
          if (!r.ok) throw new Error('Server answered ' + r.status);
          return r.json();
        });
    return call.then(function (r) {
      if (r && r.ok === false && BUSY_RE.test(r.error || '')) throw new Error('Server busy: ' + r.error);   // retried by the queue
      if (!r || r.ok === false) throw bizError((r && r.error) || 'Request failed', r && r.extra, r && r.code);
      return r;
    });
  }

  /** The signed-in person was refused (PIN reset, disabled, or wrong): back to the sign-in screen. */
  function authLost(msg) {
    cfg.user = ''; cfg.pin = ''; cfg.role = ''; save('inv.cfg', cfg);
    showSignIn(msg || 'Please sign in again.');
  }

  /* ---------------- data ---------------- */
  var snap = { parts: [], locations: [], staff: [], counts: [], version: -1 };
  var P = {}, L = {}, BY = {}, LK = {}, BOXES = {};   // L: box -> first row · LK: box|sku -> row · BOXES: box -> rows (a box can hold several parts)
  var online = true;

  function index() {
    P = {}; L = {}; BY = {}; LK = {}; BOXES = {};
    snap.parts.forEach(function (p) { P[p.sku] = p; });
    snap.locations.forEach(function (l) {
      var k = normLoc_(l.loc);
      if (!L[k] || (!L[k].sku && l.sku)) { L[k] = l; L[String(l.loc).toUpperCase()] = l; }
      LK[k + '|' + l.sku] = l; (BOXES[k] = BOXES[k] || []).push(l);
      if (l.sku) (BY[l.sku] = BY[l.sku] || []).push(l);
    });
    var dl = $('skuList');
    dl.innerHTML = snap.parts.map(function (p) { return '<option value="' + esc(p.sku) + '">' + esc(p.name) + '</option>'; }).join('');
  }

  function refresh() {
    if (!signedIn()) return Promise.resolve();
    return api('snapshot').then(function (r) {
      snap = r; online = true; lastErr = '';
      var me = (snap.staff || []).filter(function (x) { return x.name === cfg.user; })[0];
      if (me && me.role !== cfg.role) { cfg.role = me.role; save('inv.cfg', cfg); }
      try { applyPending(); applyFx(); index(); applyNoSticker(); renderAll(); }
      catch (er) { lastErr = 'App error (not the connection): ' + (er && er.message || er); if (window.console) console.error(er); toast(lastErr, 'bad'); }
      setStatus();
      syncPhotos();
    }).catch(function (e) {
      online = false; lastErr = (e && e.message) || String(e); lastErrAt = new Date(); setStatus();
      if (e.code === 'AUTH') authLost(e.message);
      else if (snap.version < 0) { toast('Cannot reach the stock sheet: ' + e.message, 'bad'); if (!bootFail) { bootFail = true; renderAll(); } }
    });
  }

  var pollBusy = false;
  function poll() {
    if (document.hidden || pollBusy || mode() === 'DEMO' || !signedIn()) return;
    pollBusy = true;
    api('version').then(function (r) {
      online = true;
      if (r.version !== snap.version && !queue.some(function (q) { return q.status === 'wait'; })) return refresh();
      setStatus();
    }).catch(function (e) { if (e.code === 'AUTH') authLost(e.message); else { online = false; lastErr = (e && e.message) || String(e); lastErrAt = new Date(); setStatus(); } }).then(function () { pollBusy = false; flush(); });
  }

  /* ---------------- offline-safe action queue ---------------- */
  var queue = load('inv.queue', []).filter(function (q) { return q.status === 'wait' || q.ts.slice(0, 10) === today(); });
  function saveQueue() { save('inv.queue', queue.slice(-200)); }

  /** The row of part `sku` in box `loc` (or the box's first row when no part is given). */
  function lk(loc, sku) { var k = normLoc_(loc); return sku ? LK[k + '|' + sku] || null : L[k] || null; }
  /** Parts in a box (rows that hold a known part). */
  function inBox(loc) { return (BOXES[normLoc_(loc)] || []).filter(function (l) { return P[l.sku]; }); }

  /** Local effect of a movement so the screen updates instantly. */
  function effect(p, sign) {
    var src = lk(p.loc, p.sku), dst = p.to_loc && lk(p.to_loc, p.sku), q = num(p.qty) * sign;
    if (!src) return;
    if (p.type === 'OUT' || p.type === 'SCRAP') src.qty = String(num(src.qty) - q);
    else if (p.type === 'RETURN' || p.type === 'RECEIVE') src.qty = String(num(src.qty) + q);
    else if (p.type === 'SEAL') { if (sign > 0) { p._was = src.qty; src.qty = String(p.qty); src.sealed_date = today(); } }
    else if (dst) { src.qty = String(num(src.qty) - q); dst.qty = String(num(dst.qty) + q); }
  }
  var EFFECT_OPS = { move: 1, putAway: 1, moveStock: 1 };
  function applyPending() {
    index();
    queue.forEach(function (q) { if (q.status === 'wait' && EFFECT_OPS[q.op]) effect(q.p, 1); if (q.status === 'wait' && q.p._setQty) setQtyNow(q.p._setQty); });
  }

  function setQtyNow(f) { var r = lk(f.loc, f.sku); if (r) r.qty = f.qty; }
  function enqueue(op, p, label) {
    // the item keeps the sign-in of the person who did it, so it is logged under them even if
    // someone else signs in on this device before it is sent
    var item = { id: p.id, op: op, p: p, label: label, status: 'wait', ts: new Date().toISOString(), by: cfg.user, auth: { user: cfg.user, pin: cfg.pin } };
    queue.push(item); saveQueue();
    if (EFFECT_OPS[op]) effect(p, 1);
    if (p._setQty) setQtyNow(p._setQty);
    renderAll(); flush();
    return item;
  }

  var flushing = false;
  function flush() {
    if (flushing) return;
    var next = queue.filter(function (q) { return q.status === 'wait'; })[0];
    if (!next) { setStatus(); return; }
    flushing = true; setStatus();
    api(next.op, next.p, next.auth).then(function (r) {
      next.status = 'sent'; online = true; saveQueue();
      var a = r.loc && lk(r.loc.loc, r.loc.sku || next.p.sku), b = r.to && lk(r.to.loc, r.to.sku || next.p.sku);
      if (a) a.qty = String(r.loc.qty);
      if (b) b.qty = String(r.to.qty);
      if (r.version) snap.version = r.version;
      if (next.op === 'setPlace') (BOXES[normLoc_(next.p.loc)] || []).forEach(function (l2) { l2.place = next.p.place; });
      flushing = false; renderAll(); flush();
      if (next.op === 'resolveCount' && next.p._setQty) refresh();
      if (next.op === 'putAway' || next.op === 'moveStock' || r.released || (next.op === 'setPlace' && !queue.some(function (q2) { return q2.status === 'wait'; }))) refresh();   // a box was set up, or let go of a part
    }).catch(function (e) {
      flushing = false;
      if (!e.business) { online = false; setStatus(); setTimeout(flush, 8000); return; }
      // rejected by the rules: undo the local effect and tell the user
      if (next.p._setQty) { var r0 = lk(next.p._setQty.loc, next.p._setQty.sku); if (r0) r0.qty = next.p._setQty.was; queue.forEach(function (q3) { if (q3 !== next && q3.status === 'wait' && q3.p.id === next.p.id) q3.status = 'err'; }); }
      if (EFFECT_OPS[next.op]) { if (next.p.type === 'SEAL' && next.p._was != null && lk(next.p.loc, next.p.sku)) lk(next.p.loc, next.p.sku).qty = next.p._was; else effect(next.p, -1); }
      if (e.extra && e.extra.code === 'SHORT' && !next.p.force) {
        next.status = 'held'; saveQueue(); renderAll();
        askShort(next, e);
      } else {
        next.status = 'err'; next.err = e.code === 'AUTH' ? 'Sign-in refused: ' + e.message : e.message; saveQueue(); renderAll();
        beep(false); toast(next.err, 'bad');
        if (e.code === 'AUTH' && next.auth && next.auth.user === cfg.user && next.auth.pin === cfg.pin) authLost(e.message);
        flush();
      }
    });
  }

  function askShort(item, e) {
    beep(false);
    modal('<h3>Bin shows less than you took</h3><p>' + esc(e.message) + '. You took <b>' + item.p.qty + '</b>.</p>' +
      '<p class="hint">If the parts really were in the bin, the system count is wrong. Saying yes records the take and puts this bin on the supervisor\'s recount list.</p>' +
      '<div class="btns"><button class="big" data-x="no">Cancel this take</button><button class="big bad" data-x="yes">Yes, I took them</button></div>',
      function (x) {
        if (x === 'yes') { item.p.force = true; item.status = 'wait'; effect(item.p, 1); }
        else { item.status = 'err'; item.err = 'Cancelled (bin short)'; }
        saveQueue(); renderAll(); flush();
      });
  }

  /* ---------------- status / header ---------------- */
  /* What went wrong last: tap the status label to see it (Offline on a phone is otherwise a mystery). */
  var lastErr = '', lastErrAt = null;
  $('status').style.cursor = 'pointer';
  $('status').onclick = function () {
    var host = ''; try { host = cfg.url ? new URL(cfg.url).host + ' …' + String(cfg.url).slice(-14) : '(none)'; } catch (e) { host = '(bad address)'; }
    var w = queue.filter(function (q) { return q.status === 'wait'; }).length, bad = queue.filter(function (q) { return q.status === 'err'; }).length;
    modal('<h3 class="formtitle">' + (mode() === 'DEMO' ? '🟡 Demo mode' : online ? '🟢 Connected' : '🔴 Offline') + '</h3>' +
      '<div class="diag">' +
      '<div><small>Internet on this device</small><b>' + (navigator.onLine ? 'Yes' : 'No (phone says no network)') + '</b></div>' +
      '<div><small>Last problem</small><b>' + esc(lastErr || 'none') + '</b>' + (lastErrAt ? '<small>' + esc(lastErrAt.toLocaleTimeString()) + '</small>' : '') + '</div>' +
      '<div><small>Server</small><b class="mono">' + esc(mode() === 'DEMO' ? 'not connected (demo)' : host) + '</b></div>' +
      '<div><small>Waiting to send</small><b>' + w + (bad ? ' · ' + bad + ' refused' : '') + '</b></div>' +
      '<div><small>App version</small><b>' + esc(APP_VERSION) + '</b><small>' + esc(navigator.userAgent.slice(0, 90)) + '</small></div></div>' +
      '<p class="hint">Send a screenshot of this to your supervisor if it stays offline.</p>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Close</button><button type="button" class="big ok" data-x="stay" id="diagRetry">↻ Try again now</button></div>');
    $('diagRetry').onclick = function () { $('diagRetry').disabled = true; $('diagRetry').textContent = 'Trying…'; refresh().then(function () { closeModal(); toast(online ? 'Connected ✅' : 'Still offline: ' + lastErr, online ? 'good' : 'bad'); flush(); }); };
  };
  function setStatus() {
    var w = queue.filter(function (q) { return q.status === 'wait'; }).length, el = $('status'), m = mode();
    var txt, cls;
    if (m === 'DEMO') { txt = 'Demo · this device only'; cls = 'demo'; }
    else if (!online) { txt = 'Offline' + (w ? ' · ' + w + ' waiting' : ''); cls = 'off'; }
    else { txt = w ? 'Sending ' + w + '…' : 'Live · synced'; cls = 'live'; }
    el.className = 'status ' + cls + (m === 'DEMO' || (online && !w) ? ' quiet' : ''); $('statusText').textContent = txt; el.title = txt;   // quiet: all fine, phones show only the dot
    // phone shows initials only (CSS), the full name on wider screens
    var ini = signedIn() ? String(cfg.user).split(/\s+/).map(function (w) { return w.charAt(0); }).join('').slice(0, 2).toUpperCase() : '';
    $('meBtn').innerHTML = signedIn() ? '<span class="mefull">' + ic('user') + ' ' + esc(cfg.user) + (isSup() ? ' ★' : '') + '</span><span class="meini">' + esc(ini) + (isSup() ? '★' : '') + '</span>' : ic('user') + ' Sign in';
    $('meBtn').title = signedIn() ? cfg.user : 'Sign in';
    document.body.classList.toggle('sup', isSup());
    document.body.classList.toggle('countOn', countOpen());
    var tl = $('tabs').querySelector('[data-tab="take"] b'), sl = $('tabs').querySelector('[data-tab="setup"] b');
    tl.textContent = 'Parts'; sl.textContent = isSup() ? 'Setup' : 'Settings';
    if (!tabAllowed(current)) showTab('take');
  }

  /* ---------------- tabs ---------------- */
  var current = 'take';
  /** Mechanics get Parts and Settings. */
  function tabAllowed(t) { if (t === 'auh' && SITE !== 'UAE') return false;   // the Abu Dhabi store is UAE only
    return isSup() || t === 'take' || t === 'boxes' || t === 'map' || t === 'racks' || t === 'stock' || t === 'setup'; }
  var tabTrail = [];   // tabs visited before this one, for the phone's Back button
  function showTab(t, fromBack) {
    if (!tabAllowed(t)) t = 'take';
    if (!fromBack && t !== current && current) { tabTrail.push(current); if (tabTrail.length > 20) tabTrail.shift(); }
    current = t;
    qsa('#tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === t); });
    var tOn = document.querySelector('#tabs button.on'); if (tOn && tOn.scrollIntoView) try { tOn.scrollIntoView({ inline: 'center', block: 'nearest', behavior: fromBack ? 'auto' : 'smooth' }); } catch (e) {}   // phone: the tab row swipes, keep the open tab in view
    moreOn();
    qsa('.tab').forEach(function (s) { s.classList.toggle('on', s.id === 'tab-' + t); });
    renderAll();
    var f = { take: 'scanInput', restock: 'restockInput', count: 'countInput' }[t];
    if (f && window.innerWidth > 800) setTimeout(function () { $(f).focus(); }, 50);
  }
  qsa('#tabs button').forEach(function (b) { b.onclick = function () { showTab(b.dataset.tab); }; });
  /* Phone, supervisor: 4 main tabs sit at the bottom (CSS), every other tab opens from ⋯ More */
  /* ---- phone gestures: swipe a window down to close it, swipe left/right between the bottom-bar tabs, pull down to refresh ---- */
  (function () {
    var phone = function () { return window.innerWidth <= 700 && matchMedia('(pointer: coarse)').matches; };
    var sx, sy, st0, kind = '', sheet = null, dy = 0, ptr = null;
    var hscroll = function (el) { for (; el && el !== document.body; el = el.parentElement) { if (/^(INPUT|TEXTAREA|SELECT|svg|CANVAS)$/i.test(el.tagName)) return true; var o = getComputedStyle(el).overflowX; if ((o === 'auto' || o === 'scroll') && el.scrollWidth > el.clientWidth) return true; } return false; };
    document.addEventListener('touchstart', function (e) {
      if (!phone() || e.touches.length !== 1 || $('askBox')) { kind = ''; return; }
      var t = e.touches[0]; sx = t.clientX; sy = t.clientY; dy = 0; kind = '';
      sheet = !$('modal').classList.contains('hidden') ? e.target.closest('#modal .sheet') : null;
      if (sheet) { if (sheet.scrollTop <= 0 && $('modal').querySelector('[data-x=close]')) kind = 'sheet'; return; }
      if (!$('modal').classList.contains('hidden') || e.target.closest('.tabs, #walk3d, .w3d')) return;
      kind = hscroll(e.target) ? (window.scrollY <= 0 ? 'ptr' : '') : 'both';
      if (kind === 'both' && window.scrollY > 0) kind = 'tab';
    }, { passive: true });
    document.addEventListener('touchmove', function (e) {
      if (!kind) return;
      var t = e.touches[0], dx = t.clientX - sx; dy = t.clientY - sy;
      if (kind === 'sheet') { if (dy > 0) { sheet.style.transition = 'none'; sheet.style.transform = 'translateY(' + dy + 'px)'; } return; }
      if ((kind === 'both' || kind === 'ptr') && dy > 10 && Math.abs(dx) < dy && window.scrollY <= 0) {
        kind = 'ptr';
        if (!ptr) { ptr = document.createElement('div'); ptr.id = 'ptr'; ptr.innerHTML = ic('refresh'); document.body.appendChild(ptr); }
        var p = Math.min(dy, 120); ptr.style.transform = 'translate(-50%,' + (p - 50) + 'px) rotate(' + p * 3 + 'deg)'; ptr.classList.toggle('go', dy > 80); return;
      }
      if (kind === 'both' && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.5) kind = 'tab';
    }, { passive: true });
    document.addEventListener('touchend', function (e) {
      var k = kind; kind = '';
      if (k === 'sheet') {
        sheet.style.transition = ''; sheet.style.transform = '';
        if (dy > 90) { var c = $('modal').querySelector('[data-x=close]'); if (c) c.click(); }
        return;
      }
      if (k === 'ptr' && ptr) {
        var go = ptr.classList.contains('go'), el = ptr; ptr = null;
        if (!go) { el.remove(); return; }
        el.classList.add('spin'); el.style.transform = '';
        Promise.resolve(refresh()).then(function () { el.remove(); toast('Up to date', 'good'); }, function () { el.remove(); });
        return;
      }
      if (k === 'tab' || k === 'both') {
        var t = e.changedTouches[0], dx = t.clientX - sx, ddy = t.clientY - sy;
        if (Math.abs(dx) < 80 || Math.abs(ddy) > 50) return;
        var tabs = qsa('#tabs button[data-tab]').filter(function (b) { return getComputedStyle(b).display !== 'none' && tabAllowed(b.dataset.tab); }).map(function (b) { return b.dataset.tab; });
        var i = tabs.indexOf(current); if (i < 0) return;
        var n = tabs[i + (dx < 0 ? 1 : -1)]; if (n) { showTab(n); window.scrollTo(0, 0); }
      }
    }, { passive: true });
  })();
  /* ---- tables become cards on a phone: each cell gets its column name ---- */
  function cardify() {
    qsa('main .tablewrap table').forEach(function (tb) {
      var hr = tb.tHead && tb.tHead.rows[0]; if (!hr) return;
      var names = []; [].forEach.call(hr.cells, function (c) { for (var k = 0; k < (c.colSpan || 1); k++) names.push(c.textContent.trim()); });
      tb.classList.add('cardt');
      [].forEach.call(tb.querySelectorAll('tbody tr, tfoot tr'), function (r) { var col = 0; [].forEach.call(r.cells, function (c) { if (!c.hasAttribute('data-l')) c.setAttribute('data-l', names[col] || ''); col += c.colSpan || 1; }); });
    });
  }
  var cardT = 0; new MutationObserver(function () { clearTimeout(cardT); cardT = setTimeout(cardify, 60); }).observe(document.querySelector('main'), { childList: true, subtree: true });
  function moreOn() { var b = document.querySelector('#tabs [data-tab="' + current + '"]'); $('tabMore').classList.toggle('on', !!b && getComputedStyle(b).display === 'none'); }
  window.addEventListener('resize', moreOn);
  $('tabMore').onclick = function () {
    var bs = qsa('#tabs button[data-tab]').filter(function (b) { return tabAllowed(b.dataset.tab) && getComputedStyle(b).display === 'none'; });   // whatever this screen width hides
    modal('<h3 class="formtitle">More</h3><div class="moregrid">' + bs.map(function (b) {
      return '<button type="button" data-mt="' + b.dataset.tab + '" class="' + (b.dataset.tab === current ? 'on' : '') + '"><span>' + b.querySelector('span').innerHTML + '</span>' + esc(b.textContent.replace(/\d+$/, '').trim()) + '</button>';
    }).join('') + '</div><div class="btns"><button type="button" class="big" data-x="close">Close</button></div>');
    qsa('#modalBody [data-mt]').forEach(function (b) { b.onclick = function () { closeModal(); showTab(b.dataset.mt); window.scrollTo(0, 0); }; });
  };

  function renderAll() {
    setStatus();
    renderCountAlert();
    if (current === 'take') renderTake();
    if (current === 'restock') renderRestock();
    if (current === 'stock') renderStock();
    if (current === 'count') renderCount();
    if (current === 'labels') renderLabels();
    if (current === 'boxes') renderBoxes();
    if (current === 'map') renderMap();
    if (current === 'racks') renderRacks();
    if (current === 'ship') renderShip();
    if (current === 'auh') renderAuh();
    if (current === 'price') renderPrices();
    if (current === 'reorder') renderReorder();
    if (current === 'used') renderUsed();
    if (current === 'setup') renderSetup();
    fillPhotos();
  }

  /* ---------------- 🧾 REORDER: forecast thresholds from real consumption (rules in core.js forecast_) ---------------- */
  var ro = { status: 'ORDER NOW', mode: '', q: '' };
  var RO_BADGE = { 'ORDER NOW': 'order', 'WATCH / LOW': 'watch', 'OK': 'ok', 'DONOR / ON-DEMAND': 'donor' };
  function roRows() {
    return snap.parts.filter(function (p) { return String(p.ytd_consumed == null ? '' : p.ytd_consumed).trim() !== ''; }).map(function (p) {
      return { p: p, f: forecast_(p, stockOf(p.sku).total) };
    }).sort(function (a, b) { return b.f.qty - a.f.qty || b.f.burn - a.f.burn; });
  }
  function roCsv(rows, name) {
    var lines = [['NetSuite SKU', 'Tier code', 'Part', 'Model', 'Category', 'Tier', 'Burn / month', 'Used in period', 'On shelf', 'In transit', 'Net stock', 'Threshold', 'Standard order qty', 'Status', 'Qty to order', 'Ship mode'].join(',')];
    rows.forEach(function (r) { var f = r.f; lines.push([r.p.ns_sku || '', r.p.tier_code || '', r.p.name, MODEL_TAG[r.p.model] || r.p.model, f.cat, f.tier, f.burn.toFixed(2), f.ytd, f.net - f.transit, f.transit, f.net, f.threshold, f.orderQty, f.status, f.qty, f.mode].map(csvQ).join(',')); });
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })); a.download = name + ' ' + today() + '.csv'; a.click();
  }
  function renderReorder() {
    var all = roRows(), cfg = REORDER, cnt = {};
    all.forEach(function (r) { cnt[r.f.status] = (cnt[r.f.status] || 0) + 1; });
    var q = ro.q.toLowerCase(), rows = all.filter(function (r) {
      return (!ro.status || r.f.status === ro.status) && (!ro.mode || r.f.mode === ro.mode) && (!q || (r.p.name + ' ' + (r.p.ns_sku || '') + ' ' + (r.p.tier_code || '')).toLowerCase().indexOf(q) >= 0);
    });
    var now = all.filter(function (r) { return r.f.status === 'ORDER NOW'; }), byMode = function (m) { return now.filter(function (r) { return r.f.mode === m; }); };
    var h = '<div class="panel rocfg"><div class="rocfgrow"><label>Months in the data <input id="roMonths" type="number" step="0.01" min="1" max="36" value="' + cfg.months + '"></label>' +
      '<label>Fleet growth % <input id="roGrowth" type="number" step="1" min="-90" max="500" value="' + cfg.growth + '"></label><button type="button" class="pvbtn" id="roCfgSave">Save</button>' +
      '<button type="button" class="pvbtn" id="roImport">⬆ Import consumption (Excel / CSV)</button><input type="file" id="roFile" accept=".xlsx,.xls,.csv" hidden></div>' +
      '<p class="hint">' + (all.length ? all.length + ' parts have consumption data' + (cfg.imported ? ' · imported ' + esc(cfg.imported) : '') + '. ' : 'No consumption yet: import your export (spare_part_name_and_sku, total_quantity_consumed). ') +
      'Burn = used ÷ ' + cfg.months + ' months' + (cfg.growth ? ' × ' + (1 + cfg.growth / 100).toFixed(2) : '') + '. Thresholds compare <b>on shelf + in transit</b>.</p></div>';
    h += '<div class="chips">' + [['ORDER NOW', '🔴 Order now'], ['WATCH / LOW', '🟠 Watch / low'], ['OK', '🟢 OK'], ['DONOR / ON-DEMAND', '⚪ Donor / on demand'], ['', 'All']].map(function (x) {
      return '<button class="chip' + (ro.status === x[0] ? ' on' : '') + '" data-ros="' + x[0] + '">' + x[1] + ' (' + (x[0] ? cnt[x[0]] || 0 : all.length) + ')</button>'; }).join('') + '</div>';
    h += '<div class="chips">' + [''].concat(SHIP_MODES).map(function (m) { return '<button class="chip' + (ro.mode === m ? ' on' : '') + '" data-rom="' + esc(m) + '">' + (m ? esc(m) : 'All ship modes') + '</button>'; }).join('') + '</div>';
    h += '<div class="robar">' + [SHIP_MODES[0], SHIP_MODES[1]].map(function (m, i) { var L = byMode(m), pcs = L.reduce(function (a, r) { return a + r.f.qty; }, 0);
      return '<div class="robox"><b>' + (i ? '✈ Air' : '🚢 Sea') + ' PO: ' + L.length + ' parts · ' + pcs + ' pcs</b><button type="button" class="pvbtn" data-rocsv="' + i + '"' + (L.length ? '' : ' disabled') + '>⬇ Export</button><button type="button" class="pvbtn ok" data-ropo="' + i + '"' + (L.length ? '' : ' disabled') + '>✓ Mark PO placed</button></div>'; }).join('') +
      '<button type="button" class="pvbtn" id="roCsvAll">⬇ Export this list (' + rows.length + ')</button></div>';
    h += '<input id="roQ" type="search" placeholder="Search part, NetSuite no. or tier code" value="' + esc(ro.q) + '" autocomplete="off">';
    h += '<div class="tablewrap"><table class="rotable"><thead><tr><th>Part</th><th>Cat.</th><th>Tier</th><th class="n">Burn /mo</th><th class="n">Used</th><th class="n">Shelf</th><th class="n">Transit</th><th class="n">Net</th><th class="n">Threshold</th><th class="n">Std qty</th><th>Status</th><th class="n">To order</th><th>Ship mode</th></tr></thead><tbody>' +
      rows.slice(0, 400).map(function (r) { var f = r.f, p = r.p;
        return '<tr data-roe="' + esc(p.sku) + '"><td><b>' + esc(p.name) + '</b><br><small class="mono">' + esc(p.ns_sku || p.sku) + '</small></td><td><small>' + esc(f.cat) + (p.part_category ? ' ✎' : '') + '</small></td><td>' + f.tier + '</td><td class="n">' + f.burn.toFixed(1) + '</td><td class="n">' + f.ytd + '</td><td class="n">' + (f.net - f.transit) + '</td><td class="n">' + (f.transit || '') + '</td><td class="n"><b>' + f.net + '</b></td><td class="n">' + f.threshold + (f.manual ? ' ✎' : '') + '</td><td class="n">' + f.orderQty + '</td><td><span class="rst ' + RO_BADGE[f.status] + '">' + f.status + '</span></td><td class="n"><b>' + (f.qty || '') + '</b></td><td><small>' + esc(f.mode) + (p.ship_mode ? ' ✎' : '') + '</small></td></tr>';
      }).join('') + '</tbody></table></div>' + (rows.length ? '' : '<p class="hint empty">Nothing here.</p>') + '<p class="hint">Tap a row to change its category, ship mode, threshold or in-transit qty (✎ = set by hand).</p>';
    $('roBody').innerHTML = h;
    $('roCfgSave').onclick = function () {
      var v = { months: Number($('roMonths').value), growth: Number($('roGrowth').value) || 0, imported: cfg.imported || '', since: cfg.since || '' };
      saveRoCfg(v, 'Saved: thresholds use ' + v.months + ' months' + (v.growth ? ', fleet growth ' + v.growth + '%' : ''));
    };
    $('roImport').onclick = function () { $('roFile').click(); };
    $('roFile').onchange = function () { var f = this.files && this.files[0]; this.value = ''; if (f) roImportFile(f); };
    qsa('[data-ros]').forEach(function (b) { b.onclick = function () { ro.status = b.dataset.ros; renderReorder(); }; });
    qsa('[data-rom]').forEach(function (b) { b.onclick = function () { ro.mode = b.dataset.rom; renderReorder(); }; });
    $('roQ').oninput = function () { ro.q = this.value; var pos = this.selectionStart; renderReorder(); $('roQ').focus(); try { $('roQ').setSelectionRange(pos, pos); } catch (e) { } };
    qsa('[data-rocsv]').forEach(function (b) { b.onclick = function () { var m = SHIP_MODES[Number(b.dataset.rocsv)]; roCsv(byMode(m), (b.dataset.rocsv === '1' ? 'Air' : 'Sea') + ' Freight PO'); }; });
    $('roCsvAll').onclick = function () { roCsv(rows, 'Reorder list'); };
    qsa('[data-ropo]').forEach(function (b) { b.onclick = function () { roPlace(SHIP_MODES[Number(b.dataset.ropo)], byMode(SHIP_MODES[Number(b.dataset.ropo)])); }; });
    qsa('[data-roe]').forEach(function (tr) { tr.onclick = function () { roEdit(P[tr.dataset.roe]); }; });
  }
  function saveRoCfg(v, msg) {
    return api('saveSetting', { key: 'reorderCfg', value: JSON.stringify(v) }).then(function () {
      var row = (snap.settings = snap.settings || []).filter(function (x) { return x.key === 'reorderCfg'; })[0];
      if (row) row.value = JSON.stringify(v); else snap.settings.push({ key: 'reorderCfg', value: JSON.stringify(v) });
      applyFx(); if (msg) toast(msg, 'good'); renderAll();
    }).catch(function (e) { toast(e.business ? e.message : 'Saving needs a connection. Try again.', 'bad'); });
  }
  function roPlace(mode, L) {
    var pcs = L.reduce(function (a, r) { return a + r.f.qty; }, 0);
    modal('<h3>✓ ' + esc(mode) + ' PO placed?</h3><p>' + L.length + ' parts, ' + pcs + ' pcs go into <b>in transit</b>. They come off again when you receive the shipment.</p><div class="nphlist">' +
      L.map(function (r) { return '<div class="item"><span class="grow">' + esc(r.p.name) + ' <small class="mono">' + esc(r.p.ns_sku || '') + '</small></span><b>' + r.f.qty + '</b></div>'; }).join('') +
      '</div><div class="btns"><button class="big" data-x="close">Cancel</button><button class="big ok" id="roPoOk">✓ Placed</button></div>');
    $('roPoOk').onclick = function () {
      var items = L.map(function (r) { return { sku: r.p.sku, qty: r.f.qty }; });
      api('placeOrder', { items: items }).then(function () {
        items.forEach(function (x) { P[x.sku].in_transit_stock = String((Number(P[x.sku].in_transit_stock) || 0) + x.qty); });
        closeModal(); toast(items.length + ' parts now in transit (' + esc(mode) + ')', 'good'); renderAll();
      }).catch(function (e) { toast(e.business ? e.message : 'Saving needs a connection. Try again.', 'bad'); });
    };
  }
  function roEdit(p) {
    if (!p) return; var f = forecast_(p, stockOf(p.sku).total);
    var sel = function (id, list, cur) { return '<select id="' + id + '"><option value="">Automatic</option>' + list.map(function (x) { return '<option' + (x === cur ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('') + '</select>'; };
    modal('<h3>' + esc(p.name) + '</h3><p class="hint">Used ' + f.ytd + ' in the period · burn ' + f.burn.toFixed(2) + ' / month · tier ' + f.tier + '</p>' +
      '<label class="lbl">Category</label>' + sel('roCat', PART_CATS, p.part_category) + '<label class="lbl">Ship mode</label>' + sel('roMode', SHIP_MODES, p.ship_mode) +
      '<label class="lbl">Reorder threshold (empty = from the rules: ' + forecast_(Object.assign({}, p, { reorder_at: '' }), 0).threshold + ')</label><input id="roThr" type="number" min="0" inputmode="numeric" value="' + esc(p.reorder_at || '') + '">' +
      '<label class="lbl">In transit (on an open PO)</label><input id="roTr" type="number" min="0" inputmode="numeric" value="' + (Number(p.in_transit_stock) || 0) + '">' +
      '<div class="btns"><button class="big" data-x="close">Cancel</button><button class="big ok" id="roEdOk">Save</button></div>');
    $('roEdOk').onclick = function () {
      var patch = { sku: p.sku, part_category: $('roCat').value, ship_mode: $('roMode').value, in_transit_stock: String(Math.max(0, Math.round(Number($('roTr').value) || 0))) }, thr = $('roThr').value.trim();
      api('savePart', patch).then(function () { return String(p.reorder_at || '') === thr ? null : api('setReorder', { sku: p.sku, level: thr === '' ? '' : Math.max(0, Math.round(Number(thr))) }); }).then(function () {
        p.part_category = patch.part_category; p.ship_mode = patch.ship_mode; p.in_transit_stock = patch.in_transit_stock; p.reorder_at = thr === '' ? '' : String(Math.max(0, Math.round(Number(thr))));
        closeModal(); toast('Saved ' + p.name, 'good'); renderAll();
      }).catch(function (e) { toast(e.business ? e.message : 'Saving needs a connection. Try again.', 'bad'); });
    };
  }
  /** Consumption export -> [{ns, tier, name, qty}].  Names look like "1234567 (AB.CD0001) - Part name". */
  function roParse(table) {
    var head = (table[0] || []).map(function (x) { return String(x || '').toLowerCase(); });
    var ci = head.findIndex(function (x) { return /name|sku|part/.test(x); }), cq = head.findIndex(function (x) { return /consum|quantity|qty/.test(x); });
    if (ci < 0 || cq < 0) return null;
    return table.slice(1).map(function (r) {
      var t = String(r[ci] || '').trim(), m = /^\s*(\d{5,})\s*(?:\(([^)]*)\))?\s*-?\s*(.*)$/.exec(t);
      return m ? { ns: m[1], tier: (m[2] || '').trim(), name: m[3].trim(), qty: Number(r[cq]) || 0 } : null;
    }).filter(Boolean);
  }
  function roImportFile(file) {
    loadScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js').then(function () { return file.arrayBuffer(); }).then(function (buf) {
      var X = window.XLSX, wb = X.read(buf, { type: 'array' }), rows = roParse(X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true }));
      if (!rows || !rows.length) return toast('No parts found. The file needs a part name/SKU column and a quantity consumed column.', 'bad');
      var known = {}; snap.parts.forEach(function (p) { if (p.ns_sku) known[String(p.ns_sku)] = 1; if (p.tier_code) known[String(p.tier_code).toUpperCase()] = 1; });
      var fresh = rows.filter(function (x) { return !known[x.ns] && !known[x.tier.toUpperCase()]; }), pcs = rows.reduce(function (a, x) { return a + x.qty; }, 0);
      modal('<h3>⬆ Import consumption</h3><p><b>' + rows.length + '</b> parts · <b>' + pcs + '</b> pcs used, from <b>' + esc(file.name) + '</b>.</p>' +
        '<label class="lbl">How many months does this file cover?</label><input id="roImpMonths" type="number" step="0.01" min="1" max="36" value="' + REORDER.months + '">' +
        (fresh.length ? '<p class="hint">' + fresh.length + ' are not in the parts list yet and will be added: ' + esc(fresh.slice(0, 6).map(function (x) { return x.name; }).join(', ')) + (fresh.length > 6 ? '…' : '') + '</p>' : '') +
        '<p class="hint">Stock on the shelf and in transit are not changed. Parts not in this file go to 0 used.</p><div class="btns"><button class="big" data-x="close">Cancel</button><button class="big ok" id="roImpOk">Import</button></div>');
      $('roImpOk').onclick = function () {
        var months = Number($('roImpMonths').value); if (!(months >= 1 && months <= 36)) return toast('Months must be 1 to 36', 'bad');
        $('roImpOk').disabled = true; $('roImpOk').textContent = 'Importing…';
        api('importConsumption', { rows: rows }).then(function (r) {
          closeModal(); toast('Imported: ' + r.parts + ' parts' + (r.created.length ? ', ' + r.created.length + ' new' : '') + (r.zeroed ? ', ' + r.zeroed + ' set to 0' : ''), 'good');
          return saveRoCfg({ months: months, growth: REORDER.growth, imported: today() + ' · ' + file.name.slice(0, 60), since: new Date().toISOString() }).then(refresh);
        }).catch(function (e) { $('roImpOk').disabled = false; $('roImpOk').textContent = 'Import'; toast(e.business ? e.message : 'Import needs a connection. Try again.', 'bad'); });
      };
    }).catch(function () { toast('That file could not be read', 'bad'); });
  }

  /* ---------------- scanning ---------------- */
  /** Turns any scanned text into {loc} or {sku}. */
  function resolve(code) {
    var s = String(code || '').trim();
    if (!s) return null;
    var up = s.toUpperCase();
    if (L[up] || L[normLoc_(s)]) { var box = L[up] || L[normLoc_(s)]; return { loc: box, box: box.loc, rows: inBox(box.loc) }; }
    if (P[up]) return { sku: up };
    var ns = snap.parts.filter(function (p) { return p.ns_sku && p.ns_sku === s; })[0];
    if (ns) return { sku: ns.sku };
    var cc = snap.parts.filter(function (p) { return codeOf(p).toUpperCase() === up; })[0];   // part label of a part without a NetSuite SKU
    if (cc) return { sku: cc.sku };
    return null;
  }
  function vehicleFrom(text) {
    var s = String(text || '').trim();
    if (/^https?:\/\//i.test(s)) {
      try {
        var u = new URL(s), q = null;
        u.searchParams.forEach(function (v) { if (!q && /^[A-Za-z0-9-]{4,}$/.test(v)) q = v; });
        var seg = u.pathname.split('/').filter(Boolean).pop();
        s = q || seg || s;
      } catch (e) {}
    }
    return s.toUpperCase();
  }

  function onEnter(id, fn) {
    $(id).addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); var v = this.value; this.value = ''; if (v.trim()) fn(v); }
    });
  }

  // USB / Bluetooth scanners type fast and end with Enter.  Catch them even when no box has focus.
  var wedge = '', wedgeT = 0;
  document.addEventListener('keydown', function (e) {
    var tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (!$('modal').classList.contains('hidden') || !$('signin').classList.contains('hidden')) return;
    var now = Date.now();
    if (now - wedgeT > 80) wedge = '';
    wedgeT = now;
    if (e.key === 'Enter') {
      if (wedge.length >= 3) {
        var target = tabAllowed(current) ? { take: 'scanInput', restock: 'restockInput', count: 'countInput' }[current] : null;
        if (!target) { showTab('take'); target = 'scanInput'; }
        handlers[target](wedge);
      }
      wedge = '';
    } else if (e.key.length === 1) wedge += e.key;
  });

  /* camera */
  var camStream = null, camTimer = null, camHtml5 = null, camTarget = null;
  qsa('[data-cam]').forEach(function (b) { b.onclick = function () { openCam(b.dataset.cam); }; });
  $('camClose').onclick = closeCam;

  function openCam(target) {
    camTarget = target;
    $('camModal').classList.remove('hidden');
    $('camHint').textContent = 'Point the camera at the barcode';
    if (!window.isSecureContext) { $('camHint').textContent = 'Camera needs a secure (https) page. Use the installed app link.'; return; }
    if ('BarcodeDetector' in window) {
      BarcodeDetector.getSupportedFormats().then(function (sup) {
        var want = ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a', 'data_matrix'].filter(function (f) { return sup.indexOf(f) >= 0; });
        var det = new BarcodeDetector({ formats: want.length ? want : undefined });
        return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } }).then(function (st) {
          camStream = st; var v = $('camVideo'); v.style.display = ''; v.srcObject = st; return v.play().then(function () {
            var tick = function () {
              if (!camStream) return;
              det.detect(v).then(function (codes) {
                if (codes && codes.length) camDone(codes[0].rawValue); else camTimer = setTimeout(tick, 120);
              }).catch(function () { camTimer = setTimeout(tick, 250); });
            };
            tick();
          });
        });
      }).catch(camFallback);
    } else camFallback();
  }
  function camFallback(err) {
    if (err && err.name === 'NotAllowedError') { $('camHint').textContent = 'Camera permission was refused. Allow it in the browser settings.'; return; }
    $('camVideo').style.display = 'none';
    var box = $('camBox'); if (!$('reader')) { var d = document.createElement('div'); d.id = 'reader'; box.appendChild(d); }
    loadScript(SCAN_LIB).then(function () {
      camHtml5 = new Html5Qrcode('reader');
      return camHtml5.start({ facingMode: 'environment' }, { fps: 10, qrbox: 240 }, function (txt) { camDone(txt); });
    }).catch(function (e) { $('camHint').textContent = 'Camera not available: ' + (e.message || e); });
  }
  function stopCam() {
    clearTimeout(camTimer);
    if (camStream) { camStream.getTracks().forEach(function (t) { t.stop(); }); camStream = null; }
    if (camHtml5) { var h = camHtml5; camHtml5 = null; h.stop().catch(function () {}).then(function () { var r = $('reader'); if (r) r.remove(); }); }
  }
  function closeCam() { stopCam(); $('camModal').classList.add('hidden'); }
  function camDone(text) {
    beep(true); closeCam();
    if (handlers[camTarget]) handlers[camTarget](text);
    else if ($(camTarget)) { $(camTarget).value = camTarget === 'vehInput' ? vehicleFrom(text) : String(text).trim().toUpperCase(); $(camTarget).dispatchEvent(new Event('input', { bubbles: true })); }
  }

  /* ---------------- 🔔 notices: one bell in the top bar, a pop-up with every notice (like Facebook) ---------------- */
  var BELL_IDS = ['orderBanner', 'labelBanner', 'placeBanner', 'priceBanner', 'photoBanner', 'matBanner', 'incBanner', 'emptyBanner'];
  function bellClose() { if ($('bellPanel')) $('bellPanel').classList.add('hidden'); }
  function bellCount() {
    var n = 0; BELL_IDS.forEach(function (id) { var el = $(id); if (el && el.firstElementChild && !el.querySelector('.ok')) n++; });
    if ($('bellN')) { $('bellN').textContent = n ? String(n) : ''; $('bellN').style.display = n ? '' : 'none'; }
    if ($('bellEmpty')) $('bellEmpty').style.display = n ? 'none' : '';
  }
  (function bellSetup() {
    var panel = $('bellPanel'); if (!panel) return;
    BELL_IDS.forEach(function (id) { var el = $(id); if (el) panel.appendChild(el); });   // the notices move from the Parts page into the bell
    new MutationObserver(bellCount).observe(panel, { childList: true, subtree: true });
    $('bellBtn').onclick = function (e) { e.stopPropagation(); panel.classList.toggle('hidden'); bellCount(); };
    panel.addEventListener('click', function (e) { if (e.target.closest('button') && !e.target.closest('#bellHead')) setTimeout(bellClose, 0); });
    document.addEventListener('click', function (e) { if (!panel.classList.contains('hidden') && !e.target.closest('#bellPanel') && !e.target.closest('#bellBtn')) bellClose(); });
    bellCount();
  })();

  /* ---------------- modal ---------------- */
  var modalCb = null;
  /* click ripple on every button (works for buttons drawn later too) */
  document.addEventListener('pointerdown', function (ev) {
    var b = ev.target.closest && ev.target.closest('button');
    if (!b || b.disabled || b.closest('svg')) return;
    var r = b.getBoundingClientRect(), size = Math.max(r.width, r.height), sp = document.createElement('span');
    sp.className = 'ripple'; sp.style.width = sp.style.height = size + 'px';
    sp.style.left = (ev.clientX - r.left - size / 2) + 'px'; sp.style.top = (ev.clientY - r.top - size / 2) + 'px';
    b.appendChild(sp); setTimeout(function () { if (sp.parentNode) sp.parentNode.removeChild(sp); }, 550);
  }, true);
  function modal(html, cb, keep) {
    // keep: a redraw of the same window, so stay where the user was (scroll + the field they are in) instead of jumping to the top
    var mb = $('modalBody'), top = mb.scrollTop, a = document.activeElement, sel = null;
    if (keep && a && mb.contains(a)) sel = a.id ? '#' + CSS.escape(a.id) : [].slice.call(a.attributes).filter(function (x) { return /^data-/.test(x.name); }).map(function (x) { return '[' + x.name + '="' + CSS.escape(x.value) + '"]'; }).join('') || null;
    mb.innerHTML = html; modalCb = cb || null;
    $('modal').classList.remove('hidden');
    if (keep) { mb.scrollTop = top; var t = sel && mb.querySelector(sel); if (t) t.focus({ preventScroll: true }); }
    else { var f = mb.querySelector('input'); if (f) setTimeout(function () { f.focus(); }, 60); }
    setTimeout(fillPhotos, 0);
  }
  function closeModal() {
    if (stkStop) { stkStop(); stkStop = null; }   // the sticker-check camera
    var wasPic = !!$('picRes');
    $('modal').classList.add('hidden'); $('modalBody').innerHTML = '';
    if (wasPic && picState && !picState.hidden) { picState.hidden = true; picPill(); }   // photo search closed by tapping outside / Back: keep it going as the bar
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('modal').classList.contains('hidden') && !e.defaultPrevented) closeModal(); });   // Esc closes a window, like tapping outside it
  $('modal').addEventListener('click', function (e) {
    if (e.target.id === 'modal') { closeModal(); return; }
    var b = e.target.closest('[data-x]');
    if (b) { var cb = modalCb, x = b.dataset.x; if (x !== 'stay') closeModal(); if (cb) cb(x, b); }
  });

  /* ---------------- part photos ----------------
   * Photos stay private in Google Drive.  The backend sends a small thumbnail after the PIN check
   * and this device keeps it in Cache Storage, so each photo is downloaded once. */
  var PHOTO_CACHE = 'stocks-photos-v1', photoMem = {}, photoBusy = {};
  function photoKey(id) { return new URL('__photo/' + encodeURIComponent(id), location.href).href; }
  function cacheGet(id) {
    if (!window.caches || !/^https?:/.test(location.protocol)) return Promise.resolve(null);
    return caches.open(PHOTO_CACHE).then(function (c) { return c.match(photoKey(id)); }).then(function (r) { return r ? r.text() : null; }).catch(function () { return null; });
  }
  function cachePut(id, data) {
    if (!window.caches || !/^https?:/.test(location.protocol)) return;
    caches.open(PHOTO_CACHE).then(function (c) { return c.put(photoKey(id), new Response(data, { headers: { 'Content-Type': 'text/plain' } })); }).catch(function () {});
  }
  var photoRunning = 0, photoWaiting = [];
  function limitPhoto(fn) {
    return new Promise(function (ok, bad) {
      var go = function () { photoRunning++; fn().then(ok, bad).then(function () { photoRunning--; var n = photoWaiting.shift(); if (n) n(); }); };
      if (photoRunning < 4) go(); else photoWaiting.push(go);
    });
  }
  var photoScrollT = 0;
  window.addEventListener('scroll', function () { clearTimeout(photoScrollT); photoScrollT = setTimeout(fillPhotos, 150); }, { passive: true });
  /** Data URL of a part photo, or null.  A missing photo is remembered until the app is reopened. */
  function getPhoto(id) {
    if (!id) return Promise.resolve(null);
    if (photoMem[id] !== undefined) return Promise.resolve(photoMem[id]);
    if (photoBusy[id]) return photoBusy[id];
    return (photoBusy[id] = cacheGet(id).then(function (hit) {
      if (hit) return hit;
      if (photoSyncRun) return photoSyncRun.then(function () { return photoMem[id] !== undefined ? photoMem[id] : one(); });   // the background sync brings it
      return one();
    }).then(function (d) { photoMem[id] = d; delete photoBusy[id]; return d; },
      function () { delete photoBusy[id]; return null; }));   // offline: try again later
    function one() {
      return limitPhoto(function () { return api('photo', { id: id }); }).then(function (r) { if (r.data) cachePut(id, r.data); return r.data || null; });
    }
  }
  /** Fills every photo placeholder on screen. */
  function fillPhotos() {
    var hmax = window.innerHeight * 1.6;
    qsa('[data-photo]').forEach(function (el) {
      if (el.dataset.state) return;
      if (el.offsetParent === null || el.getBoundingClientRect().top > hmax) return;   // not on screen yet
      el.dataset.state = 'loading';
      getPhoto(el.dataset.photo).then(function (d) {
        if (d) { el.style.backgroundImage = 'url("' + d + '")'; el.dataset.state = 'ok'; el.innerHTML = ''; if (!el.dataset.phid && !el.dataset.pv) el.onclick = function (e) { e.stopPropagation(); bigPhoto(d); }; }
        else el.dataset.state = 'none';
      });
    });
  }
  /* Background photo sync: after sign-in this device downloads every photo it does not have yet (or that changed),
   * up to 40 per request, and keeps them in Cache Storage.  So photos show at once, also offline.
   * inv.photoVer = {photo id: 'updated' value of the copy saved here}. */
  var photoSyncBusy = false, photoSyncAt = 0, photoSyncRun = null;
  function syncPhotos(force) {
    if (photoSyncBusy || !signedIn() || mode() === 'DEMO') return;
    if (!force && Date.now() - photoSyncAt < 10 * 60000) return;    // at most every 10 minutes
    photoSyncBusy = true; photoSyncAt = Date.now();
    var ver = load('inv.photoVer', {}), used = {};
    (snap.parts || []).forEach(function (p) { photosOf(p).forEach(function (id) { used[id] = 1; }); });
    photoSyncRun = api('photoList').then(function (r) {
      var need = (r.list || []).filter(function (x) { return used[x[0]] && ver[x[0]] !== x[1]; });
      var done = 0, step = function () {
        if (done >= need.length) return;
        var batch = [], first = need[done][2];
        while (done < need.length && batch.length < 40 && need[done][2] - first <= 150) { batch.push(need[done]); done++; }
        return api('photos', { rows: batch.map(function (x) { return x[2]; }) }).then(function (b) {
          (b.items || []).forEach(function (it) {
            cachePut(it.id, it.data); ver[it.id] = it.updated;
            var old = photoMem[it.id]; photoMem[it.id] = it.data; delete photoBusy[it.id];
            qsa('[data-photo="' + it.id + '"]').forEach(function (el) { if (old !== it.data) delete el.dataset.state; });
          });
          save('inv.photoVer', ver); fillPhotos();
          return step();
        });
      };
      return step();
    }).catch(function () { photoSyncAt = 0; })   // offline or old backend: try again next time
      .then(function () { photoSyncBusy = false; photoSyncRun = null; });
  }
  var MAX_PHOTOS = 6;
  /** All photo ids of a part: main photo first, then the extra ones (side views etc.). */
  function photosOf(p) { return (p.photo_id ? [p.photo_id] : []).concat(String(p.more_photos || '').split(',').filter(Boolean)); }
  function bigPhoto(d) {
    var o = document.createElement('div'); o.className = 'photoBig'; o.innerHTML = '<img alt="">'; o.firstChild.src = d;
    o.onclick = function () { o.remove(); }; document.body.appendChild(o);
  }
  /** Big photo with ‹ › to flip through all photos of the part, ⭐ make it the main photo, 🗑 delete it. */
  function photoViewer(sku, id) {
    var p = P[sku]; if (!p) return;
    var old = document.querySelector('.photoBig'); if (old) old.remove();
    var ids = photosOf(p), i = Math.max(0, ids.indexOf(id));
    var o = document.createElement('div'); o.className = 'photoBig pv';
    var act = function (body, ok) {
      api('setPhoto', body).then(function (r) {
        P[sku].photo_id = r.photo_id; P[sku].more_photos = r.more_photos; toast(ok, 'good');
        if (sel && sel.sku === sku) renderPart(); renderAll();
        if (photosOf(P[sku]).length) { var nid = photosOf(P[sku])[Math.min(i, photosOf(P[sku]).length - 1)]; photoViewer(sku, body.action === 'main' ? P[sku].photo_id : nid); } else o.remove();
      }).catch(function (e) { toast(e.business ? e.message : 'Needs a connection. Try again.', 'bad'); });
    };
    var draw = function () {
      ids = photosOf(P[sku]); if (!ids.length) { o.remove(); return; }
      i = Math.min(i, ids.length - 1); var cur = ids[i];
      o.innerHTML = '<div class="pvtop"><b>' + esc(p.name) + '</b><span>Photo ' + (i + 1) + ' of ' + ids.length + (i === 0 ? ' · ⭐ main' : '') + '</span><button type="button" class="pvx" data-pv="close" title="Close">✕</button></div>' +
        '<div class="pvimg" data-photo="' + esc(cur) + '"></div>' +
        (ids.length > 1 ? '<button type="button" class="pvnav l" data-pv="prev">‹</button><button type="button" class="pvnav r" data-pv="next">›</button>' : '') +
        '<div class="pvbar">' + (i > 0 ? '<button type="button" data-pv="main">⭐ Make main photo</button>' : '') + '<button type="button" class="del" data-pv="del"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Delete photo</button></div>';
      getPhoto(cur).then(function (d) { var el = o.querySelector('.pvimg'); if (el && d) { el.style.backgroundImage = 'url("' + d + '")'; el.dataset.state = 'ok'; } });
    };
    o.onclick = function (e) {
      var b = e.target.closest('[data-pv]'); e.stopPropagation();
      if (!b) { if (e.target === o) o.remove(); return; }
      var a = b.dataset.pv, cur = ids[i];
      if (a === 'close') o.remove();
      else if (a === 'prev') { i = (i - 1 + ids.length) % ids.length; draw(); }
      else if (a === 'next') { i = (i + 1) % ids.length; draw(); }
      else if (a === 'main') act({ sku: sku, id: cur, action: 'main' }, 'This is now the main photo');
      else if (a === 'del') { if (b.dataset.sure) act({ sku: sku, id: cur, action: 'remove' }, 'Photo deleted'); else { b.dataset.sure = 1; b.textContent = 'Tap again to delete'; } }
    };
    document.body.appendChild(o); draw();
  }
  var photoT = null;
  function photoBox(part) {
    if (!part.photo_id) return '';
    clearTimeout(photoT); photoT = setTimeout(fillPhotos, 0);   // runs once the card is on screen
    return '<div class="pphoto" data-photo="' + esc(part.photo_id) + '" title="Tap to enlarge"></div>';
  }

  /* ---------------- part card ---------------- */
  function partCard(part, loc, opts) {
    opts = opts || {};
    var m = MODELS[part.model] || MODELS.UNI, bins = (BY[part.sku] || []).filter(function (l) { return l.type === 'BIN'; });
    var totes = (BY[part.sku] || []).filter(function (l) { return l.type === 'TOTE'; });
    var toteQty = totes.reduce(function (a, l) { return a + num(l.qty); }, 0);
    var facts = '';
    if (loc) {
      var low = loc.type === 'BIN' && num(loc.min) > 0 && num(loc.qty) <= num(loc.min);
      facts += '<div class="fact"><small>' + boxKindName(loc.loc) + '</small><b class="mono">' + esc(loc.loc) + '</b></div>';
      if (!opts.blind) facts += '<div class="fact' + (low ? ' low' : '') + '"><small>' + (loc.type === 'TOTE' ? 'In tote' : 'In bin') + '</small><b>' + num(loc.qty) + '</b></div>';
      if (!opts.blind && loc.type === 'BIN') facts += '<div class="fact"><small>Min</small><b>' + num(loc.min) + '</b></div>';
      if (loc.type === 'TOTE' && loc.sealed_date) facts += '<div class="fact"><small>Sealed</small><b style="font-size:var(--fs-md)">' + esc(loc.sealed_date) + '</b></div>';
    }
    if (!opts.blind && loc && loc.type === 'BIN') facts += '<div class="fact"><small>In white boxes</small><b>' + toteQty + '</b></div>';
    return '<div class="card m-' + esc(part.model) + '"><div class="band"><span>' + esc(m.name) + '</span><span>' + esc(SYSTEMS[part.system] || part.system) + ' · ' + esc(part.abc) + '</span></div>' +
      '<div class="body">' + photoBox(part) + '<div class="name">' + esc(part.name) + '</div><div class="sku">SKU ' + esc(codeOf(part)) + '</div>' +
      '<div class="facts">' + facts + '</div>' + (opts.extra || '') + '</div></div>';
  }

  /* ---------------- PARTS (catalogue look: model cards, photo grid, part page) ----------------
   * Everything starts from finding the part: type a SKU / NetSuite no. / name, tap a card, or scan a label.
   * The part page has two big actions, TAKE OUT and ADD STOCK; Return, Damaged and Move are under More. */
  var MODEL_CARDS = [
    { k: 'OK4', t: 'ES400C', s: 'OKAI · Scooter' }, { k: 'NB3', t: 'C1', s: 'Ninebot · Scooter' },
    { k: 'NB2', t: 'A200', s: 'Ninebot · Bike' }, { k: 'SN1', t: 'SN01', s: 'Ninebot · Scooter' }, { k: 'UNI', t: 'Universal', s: 'Fits several' }
  ].filter(function (c) { return SITE_MODELS.indexOf(c.k) >= 0; });
  var MODEL_TAG = { OK4: 'ES400C', NB3: 'C1', NB2: 'A200', UNI: 'Universal', SN1: 'SN01' };
  var gridModel = '', gridLimit = 48, sel = null;   // sel = {sku, box, mode, kind}
  /** Two kinds of container: blue picking bins on the racks (R1-S1-B02) and white storage boxes (T-0001). */
  var KIND = { BIN: { name: 'Blue bin', cls: 'kb', eg: 'C1-B001', re: /^((A200|C1|OK|UNI|SN1)-B\d{3,}|R\d+-S\d+-B\d+(-[A-Z])?)$/ },
               TOTE: { name: 'White box', cls: 'kw', eg: 'C1-T001', re: /^((A200|C1|OK|UNI|SN1)-T\d{3,}|T-?\d+)$/ } };
  function kindOf(loc) { return isCarton_(loc) ? 'CARTON' : isTote_(loc) ? 'TOTE' : 'BIN'; }
  KIND.CARTON = { name: 'Carton', cls: 'kc', eg: 'CT-0001', re: /^CT-\d{4,}$/ };
  var CODE_MODEL = { NB2: 'A200', NB3: 'C1', OK4: 'OK', UNI: 'UNI', SN1: 'SN1' };   // first part of a box code
  function kindTag(k) { return '<span class="ktag ' + KIND[k].cls + '"><i></i>' + KIND[k].name + '</span>'; }

  function lowOf(p, total, nLocs) {   // with consumption data: the forecast (net = shelf + in transit); otherwise the old order level
    if (!p) return false;
    if (String(p.ytd_consumed == null ? '' : p.ytd_consumed).trim() !== '') return forecast_(p, total).status === 'ORDER NOW';
    return nLocs > 0 && total <= reorderLevel_(p);
  }
  function stockOf(sku) {
    var locs = (BY[sku] || []).slice().sort(function (a, b) { return num(b.qty) - num(a.qty); });
    var total = locs.reduce(function (a, l) { return a + num(l.qty); }, 0);
    var bins = locs.filter(function (l) { return l.type === 'BIN'; });
    var min = bins.reduce(function (a, l) { return a + num(l.min); }, 0);
    return { locs: locs, total: total, low: lowOf(P[sku], total, locs.length) };
  }
  function codeOf(p) { return p.ns_sku || (/Catalogue code (\S+)/.exec(p.notes || '') || [])[1] || p.sku; }
  /** A part belongs to a model when it is that model's part, or a shared part that fits it (e.g. brake levers C1 + A200). */
  function fitsModel(p, m) { return p.model === m || String(p.fits || '').split(/[\s,]+/).indexOf(m) >= 0; }
  var MATERIALS = { RUBBER: '⚫ Rubber', PLASTIC: '🟦 Plastic', METAL: '⚙ Metal', ALUMINUM: '🔘 Aluminum', STICKER: '🏷 Sticker', CABLE: '🔌 Electronic cable', ELECTRONIC: '⚡ Electronics', PLASTIC_RUBBER: '🟦⚫ Plastic + rubber', PLASTIC_METAL: '🟦⚙ Plastic + metal' };
  function matName(p) { return MATERIALS[p.material] ? MATERIALS[p.material].replace(/^\S+ /, '') : ''; }
  function matchParts(text) {
    var q = String(text || '').trim().toLowerCase();
    if (!q) return snap.parts.slice();
    var words = q.split(/\s+/);
    return snap.parts.filter(function (p) {
      var hay = (p.sku + ' ' + p.name + ' ' + (p.ns_sku || '') + ' ' + (p.notes || '') + ' ' + (p.tier_code || '') + ' ' + MODEL_TAG[p.model] + ' ' +
        String(p.fits || '').split(/[\s,]+/).map(function (f) { return MODEL_TAG[f] || f; }).join(' ') + ' ' +
        (BY[p.sku] || []).map(function (l) { return l.loc; }).join(' ')).toLowerCase();
      if (p.material) hay += ' ' + matName(p).toLowerCase() + (p.material === 'ALUMINUM' ? ' aluminium alu' : p.material === 'CABLE' ? ' wire wiring electric' : p.material === 'STICKER' ? ' label decal' : p.material === 'ELECTRONIC' ? ' electronic electric electrical' : '');
      if (p.model === 'NB2') hay += ' ebike e-bike bike'; else if (p.model === 'OK4') hay += ' okai 400c'; else if (p.model === 'SN1') hay += ' sn01 ninebot scooter'; else if (p.model === 'NB3') hay += ' ninebot scooter';
      return words.every(function (w) { return (SEARCH_SAME[w] || [w]).some(function (x) { return hay.indexOf(x) >= 0; }); });
    });
  }
  /** Words people use for the same thing: "brake lever" also finds "Brake handle-left". */
  var SEARCH_SAME = (function () {
    var groups = [['lever', 'handle'], ['tire', 'tyre'], ['screw', 'bolt'], ['light', 'lamp'], ['cable', 'wire'], ['left', 'lhs'], ['right', 'rhs'], ['cover', 'lid', 'cap'], ['mudguard', 'fender'], ['iot', 'tracker']];
    var m = {}; groups.forEach(function (g) { g.forEach(function (w) { m[w] = g; }); }); return m;
  })();

  /* ---------------- TO ORDER ----------------
   * A part is on the list when it has been put in a box before and its stock (all boxes together) is at or below
   * its order level.  Banner on the Parts screen, a reminder once a day, and a list you can copy into WhatsApp or an email. */
  function toOrder() {
    return snap.parts.filter(function (p) { return stockOf(p.sku).low; }).map(function (p) {
      return { p: p, total: stockOf(p.sku).total, level: reorderLevel_(p) };
    }).sort(function (a, b) { return (a.total > 0) - (b.total > 0) || a.p.model.localeCompare(b.p.model) || a.p.name.localeCompare(b.p.name); });
  }
  function renderOrderBanner() {
    var list = toOrder(), out = list.filter(function (r) { return r.total <= 0; }).length;
    $('orderBanner').innerHTML = list.length ? '<button type="button" class="orderbar" id="orderOpen"><b>⚠ ' + list.length + ' part' + (list.length > 1 ? 's' : '') + ' to order</b>' +
      (out ? '<span>' + out + ' out of stock</span>' : '<span>running low</span>') + '<i>View list ›</i></button>' : '';
    if ($('orderOpen')) $('orderOpen').onclick = openOrderList;
    if (list.length && load('inv.orderNag', '') !== today() && signedIn()) {
      save('inv.orderNag', today());
      setTimeout(function () { toast(list.length + ' part' + (list.length > 1 ? 's' : '') + ' to order. See the list on the Parts screen.', 'bad'); }, 1200);
    }
  }
  function orderText(list) {
    return 'Parts to order (' + today() + ')\n' + list.map(function (r) {
      return '- ' + codeOf(r.p) + ' ' + r.p.name + ' [' + (MODEL_TAG[r.p.model] || r.p.model) + '] · ' + (r.total <= 0 ? 'OUT' : r.total + ' left') + ' (order at ' + r.level + ')';
    }).join('\n');
  }
  function openOrderList() {
    var list = toOrder();
    modal('<h3 class="formtitle">Parts to order (' + list.length + ')</h3>' +
      '<p class="hint">Stock at or below the order level, counted over all bins and boxes. Out of stock first.</p>' +
      '<div class="ordlist">' + list.map(function (r) {
        return '<button type="button" class="ordrow" data-sku="' + esc(r.p.sku) + '"><span class="pc-ph' + (r.p.photo_id ? '" data-photo="' + esc(r.p.photo_id) + '"' : ' none"') + '></span>' +
          '<span class="ot"><b>' + esc(r.p.name) + '</b><small class="mono">' + esc(codeOf(r.p)) + ' · ' + esc(MODEL_TAG[r.p.model] || r.p.model) + '</small></span>' +
          '<span class="oq' + (r.total <= 0 ? ' out' : '') + '">' + (r.total <= 0 ? 'OUT' : r.total + ' left') + '<small>order at ' + r.level + '</small></span></button>';
      }).join('') + '</div>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Close</button><button type="button" class="big ok" data-x="stay" id="orderCopy">Copy list</button></div>');
    qsa('#modalBody .ordrow').forEach(function (b) { b.onclick = function () { closeModal(); openPart(b.dataset.sku); }; });
    $('orderCopy').onclick = function () {
      var t = orderText(list);
      (navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { toast('List copied. Paste it in WhatsApp or an email.', 'good'); },
        function () { var ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); toast('List copied', 'good'); } catch (e) {} ta.remove(); });
    };
    setTimeout(fillPhotos, 0);
  }
  /* ---------------- PACK A BOX ----------------
   * Several parts into one box without scanning: choose blue bin / white box and the model, the app gives the box its
   * code (or pick a box already started), then type a part, tap it, enter how many, Add, and so on.  The label is
   * printed later from the Labels tab. */
  var pack = null;   // {kind, model, loc, added: [{sku, qty}]}
  var PACK_MODELS = modelList({ OK4: 'OKAI 400C' });
  function packStart() {
    pack = pack && pack.loc && !pack.done ? pack : { kind: 'TOTE', model: 'NB3', loc: '', added: [] };
    if (!pack.loc) packChoose(); else packFill();
  }
  function packChoose() {
    var auto = nextCode(pack.kind, pack.model);
    var started = sharedBoxes(pack.kind, pack.model, []);
    modal('<h3 class="formtitle">📦 Pack a box</h3>' +
      '<label class="lbl">Which kind of box?</label><div class="kinds">' + ['TOTE', 'BIN'].map(function (x) {
        return '<button type="button" class="kindbtn ' + KIND[x].cls + (x === pack.kind ? ' on' : '') + '" data-pk="' + x + '"><i></i>' + KIND[x].name + '</button>';
      }).join('') + '</div>' +
      '<label class="lbl">For which vehicle?</label><div class="rsrow">' + PACK_MODELS.map(function (m) {
        return '<button type="button" class="rs' + (m[0] === pack.model ? ' on' : '') + '" data-pm="' + m[0] + '">' + m[1] + '</button>';
      }).join('') + '</div>' +
      '<div class="picks"><button type="button" class="pickbox new on" data-pl="' + esc(auto) + '"><small>New ' + KIND[pack.kind].name.toLowerCase() + '</small><b class="mono">' + esc(auto) + '</b><span>next free number</span></button>' +
      started.map(function (b) { return '<button type="button" class="pickbox shared" data-pl="' + esc(b.loc) + '"><small>Keep packing</small><b class="mono">' + esc(b.loc) + '</b><span>' + b.n + ' part' + (b.n > 1 ? 's' : '') + ' inside</span></button>'; }).join('') + '</div>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="packGo">Start packing</button></div>');
    var chosen = auto;
    qsa('#modalBody [data-pk]').forEach(function (b) { b.onclick = function () { pack.kind = b.dataset.pk; packChoose(); }; });
    qsa('#modalBody [data-pm]').forEach(function (b) { b.onclick = function () { pack.model = b.dataset.pm; packChoose(); }; });
    qsa('#modalBody [data-pl]').forEach(function (b) { b.onclick = function () { chosen = b.dataset.pl; qsa('#modalBody [data-pl]').forEach(function (x) { x.classList.toggle('on', x === b); }); }; });
    $('packGo').onclick = function () { pack.loc = chosen; pack.added = []; packFill(); };
  }
  function packFill(q) {
    var inside = inBox(pack.loc).map(function (l) { return { sku: l.sku, qty: num(l.qty) }; });
    pack.added.forEach(function (a) { if (!inside.some(function (x) { return x.sku === a.sku; })) inside.push({ sku: a.sku, qty: a.qty }); });
    modal('<h3 class="formtitle">📦 Packing <span class="mono">' + esc(pack.loc) + '</span></h3><p class="hint">' + KIND[kindOf(pack.loc)].name + ' · ' + (inside.length ? inside.length + ' part' + (inside.length > 1 ? 's' : '') + ' in it' : 'empty so far') + '</p>' +
      (inside.length ? '<div class="packlist">' + inside.map(function (x) { var pt = P[x.sku] || { name: x.sku }; return '<div><b>' + x.qty + '</b> × ' + esc(pt.name) + '</div>'; }).join('') + '</div>' : '') +
      '<label class="lbl" for="packQ">Add a part: type its name or SKU</label><input id="packQ" type="search" autocomplete="off" placeholder="e.g. brake lever" value="' + esc(q || '') + '">' +
      '<div id="packHits" class="ordlist"></div>' +
      '<div class="btns"><button type="button" class="big" data-x="stay" id="packOther">Other box</button><button type="button" class="big ok" data-x="stay" id="packDone">Done</button></div>');
    var model = (/^(A200|C1|OK|UNI|SN1)-/.exec(pack.loc) || [])[1], mkey = { A200: 'NB2', C1: 'NB3', OK: 'OK4', UNI: 'UNI', SN1: 'SN1' }[model];
    var showHits = function () {
      var v = $('packQ').value.trim();
      if (!v) { $('packHits').innerHTML = ''; return; }
      var hits = matchParts(v).sort(function (a, b) { return (b.model === mkey) - (a.model === mkey); }).slice(0, 8);
      $('packHits').innerHTML = hits.length ? hits.map(function (pt) {
        return '<div class="packhit" data-sku="' + esc(pt.sku) + '"><button type="button" class="ordrow" data-pick="1"><span class="pc-ph' + (pt.photo_id ? '" data-photo="' + esc(pt.photo_id) + '"' : ' none"') + '></span>' +
          '<span class="ot"><b>' + esc(pt.name) + '</b><small class="mono">' + esc(codeOf(pt)) + ' · ' + esc(MODEL_TAG[pt.model] || pt.model) + '</small></span></button></div>';
      }).join('') : '<p class="hint empty">No part found. Try another word.</p>';
      qsa('#packHits [data-pick]').forEach(function (b) {
        b.onclick = function () {
          var box = b.parentNode, sku = box.dataset.sku;
          qsa('#packHits .packqty').forEach(function (x) { x.remove(); });
          var row = document.createElement('div'); row.className = 'packqty';
          row.innerHTML = '<div class="stepper sm"><button type="button" data-step="-1">−</button><input type="number" inputmode="numeric" min="1" value="1"><button type="button" data-step="1">+</button></div><button type="button" class="big ok">Add to ' + esc(pack.loc) + '</button>';
          box.appendChild(row); row.querySelector('input').select();
          row.querySelector('.big').onclick = function () {
            var qty = Math.round(num(row.querySelector('input').value)), pt = P[sku];
            if (qty < 1) return toast('Enter how many', 'bad');
            if (!signedIn()) return showSignIn();
            enqueue('putAway', { id: uid(), type: 'RECEIVE', sku: sku, loc: pack.loc, qty: qty, device: cfg.device }, '+' + qty + ' ' + pt.name + ' → ' + pack.loc);
            var a = pack.added.filter(function (x) { return x.sku === sku; })[0]; if (a) a.qty += qty; else pack.added.push({ sku: sku, qty: qty });
            toast('Added ' + qty + ' × ' + pt.name + ' to ' + pack.loc, 'good');
            packFill(); setTimeout(function () { if ($('packQ')) $('packQ').focus(); }, 60);
          };
        };
      });
      setTimeout(fillPhotos, 0);
    };
    $('packQ').addEventListener('input', showHits); showHits();
    $('packOther').onclick = function () { pack.loc = ''; packChoose(); };
    $('packDone').onclick = function () {
      var n = pack.added.length, loc = pack.loc; pack = null; closeModal(); renderAll();
      toast(n ? loc + ' packed (' + n + ' part' + (n > 1 ? 's' : '') + '). Its label is waiting in Labels.' : 'Nothing added to ' + loc, n ? 'good' : 'bad');
    };
  }
  $('packOpen').onclick = function () { if (!signedIn()) return showSignIn(); packStart(); };

  /** Boxes whose label is not printed yet (new boxes, or mixed boxes whose contents changed). */
  function noStickLocal() { return load('inv.noSticker', {}); }
  function applyNoSticker() {   // a box marked ❌ No sticker counts as "no label yet" everywhere
    var ns = noStickLocal(), ch = false;
    Object.keys(ns).forEach(function (k) { if (!BOXES[k]) { delete ns[k]; ch = true; return; } (BOXES[k] || []).forEach(function (r) { r.label_printed = ''; }); });
    if (ch) save('inv.noSticker', ns);
  }
  function hasSticker(loc) { var rows = BOXES[normLoc_(loc)] || []; return rows.length && rows.every(function (r) { return !!r.label_printed; }); }
  /** Tag a box: has its sticker (yes) or not (no).  "Has" = label printed today; "no" clears it (server op markNoSticker, else this device). */
  function tagSticker(loc, yes) {
    loc = normLoc_(loc); var rows = BOXES[loc]; if (!rows) return Promise.reject({ business: true, message: loc + ' is not a box in the app' });
    var ns = noStickLocal();
    if (yes) return api('markPrinted', { locs: [loc] }).then(function () { delete ns[loc]; save('inv.noSticker', ns); rows.forEach(function (r) { r.label_printed = today(); }); });
    return api('markNoSticker', { locs: [loc] }).catch(function (e) { if (!(e.business && /Unknown request/.test(e.message || ''))) throw e; ns[loc] = today(); save('inv.noSticker', ns); return { local: true }; })
      .then(function (r) { rows.forEach(function (x) { x.label_printed = ''; }); return r; });
  }
  function needLabel() {
    return Object.keys(BOXES).filter(function (k) { var rows = inBox(k); return rows.length && rows.some(function (r) { return !r.label_printed; }); });
  }
  /* ---- Parts with no price: a notice, and a list to fill the prices in ---- */
  function noPriceParts(all) {
    return partRows().filter(function (r) { return !r.p.unknown && price(r.p) == null && (all || r.total > 0); })
      .sort(function (a, b) { return b.total - a.total || a.p.name.localeCompare(b.p.name); });
  }
  function noPhotoParts() { return partRows().filter(function (r) { return !r.p.unknown && r.total > 0 && !photosOf(r.p).length; }).sort(function (a, b) { return b.total - a.total || a.p.name.localeCompare(b.p.name); }); }
  function renderPhotoBanner() {
    var L = noPhotoParts(), n = L.length;
    $('photoBanner').innerHTML = n ? '<button type="button" class="orderbar photobar" id="photoBar"><b>📷 ' + n + ' part' + (n > 1 ? 's' : '') + ' in stock ha' + (n > 1 ? 've' : 's') + ' no photo</b><span>a photo helps everyone find the right part</span><i>See list ›</i></button>' : '';
    if (!n) return;
    $('photoBar').onclick = function () {
      modal('<h3>📷 In stock, no photo (' + n + ')</h3><p class="hint">Tap a part, then <b>📷 Take photo</b>.</p><div class="nphlist">' + L.map(function (r) {
        return '<button type="button" class="item" data-nph="' + esc(r.p.sku) + '"><span class="swatch sw-' + esc(r.p.model) + '"></span><span class="grow"><b>' + esc(r.p.name) + '</b><small class="mono"> ' + esc(codeOf(r.p)) + '</small><br><small>' + r.total + ' in stock · ' + esc(MODEL_TAG[r.p.model] || r.p.model) + '</small></span><i>›</i></button>';
      }).join('') + '</div><div class="btns"><button class="big" data-x="close">Close</button></div>');
      qsa('#modalBody [data-nph]').forEach(function (b) { b.onclick = function () { var sku = b.dataset.nph; closeModal(); openPart(sku); }; });
    };
  }
  function setMaterial(p, v) {   // supervisors; '' clears it
    return api('savePart', { sku: p.sku, material: v }).then(function () { p.material = v; toast(p.name + ': ' + (v ? matName(p).toLowerCase() : 'no material'), 'good'); })
      .catch(function (e) { toast(e.business ? e.message : 'Saving needs a connection. Try again.', 'bad'); throw e; });
  }
  function noMatParts() { return partRows().filter(function (r) { return !r.p.unknown && r.total > 0 && !MATERIALS[r.p.material]; }).sort(function (a, b) { return b.total - a.total || a.p.name.localeCompare(b.p.name); }); }
  function renderMatBanner() {   // in stock, no material yet: pick it right in the list
    var L = isSup() ? noMatParts() : [], n = L.length;
    $('matBanner').innerHTML = n ? '<button type="button" class="orderbar photobar" id="matBar"><b>🧱 ' + n + ' part' + (n > 1 ? 's' : '') + ' in stock ha' + (n > 1 ? 've' : 's') + ' no material</b><span>rubber, plastic, metal, electronics… · makes search easier</span><i>See list ›</i></button>' : '';
    if (!n) return;
    $('matBar').onclick = function () {
      modal('<h3>🧱 In stock, no material (<span id="matLeft">' + n + '</span>)</h3><p class="hint">Tap the material under each part. Tap the name to open the part.</p><div class="nphlist">' + L.map(function (r) {
        return '<div class="item matrow" data-mrow="' + esc(r.p.sku) + '"><span class="swatch sw-' + esc(r.p.model) + '"></span><span class="grow"><button type="button" class="linkbtn" data-nph="' + esc(r.p.sku) + '"><b>' + esc(r.p.name) + '</b></button><small class="mono"> ' + esc(codeOf(r.p)) + '</small><br><small>' + r.total + ' in stock · ' + esc(MODEL_TAG[r.p.model] || r.p.model) + '</small>' +
          '<span class="matchips">' + Object.keys(MATERIALS).map(function (k) { return '<button type="button" class="chip" data-mset="' + k + '">' + MATERIALS[k] + '</button>'; }).join('') + '</span></span></div>';
      }).join('') + '</div><div class="btns"><button class="big" data-x="close">Close</button></div>');
      qsa('#modalBody [data-nph]').forEach(function (b) { b.onclick = function () { var sku = b.dataset.nph; closeModal(); openPart(sku); }; });
      qsa('#modalBody [data-mset]').forEach(function (b) { b.onclick = function () {
        var row = b.closest('[data-mrow]'), p = P[row.dataset.mrow]; row.style.opacity = .5;
        setMaterial(p, b.dataset.mset).then(function () { row.remove(); $('matLeft').textContent = qsa('#modalBody [data-mrow]').length; renderMatBanner(); bellCount(); }, function () { row.style.opacity = ''; });
      }; });
    };
  }
  function renderPriceBanner() {
    renderPhotoBanner(); renderMatBanner(); renderIncBanner();
    var n = isSup() ? noPriceParts().length : 0, nAll = isSup() ? noPriceParts(true).length : 0, html = !n && nAll ? '<button type="button" class="orderbar pricebar ok" data-npl="0"><b>💶 All parts in stock have a price</b><span>' + nAll + ' catalogue part' + (nAll > 1 ? 's' : '') + ' without one (none in stock)</span><i>Prices ›</i></button>' : n ? '<button type="button" class="orderbar pricebar" data-npl="1"><b>💶 ' + n + ' part' + (n > 1 ? 's' : '') + ' in stock ha' + (n > 1 ? 've' : 's') + ' no price</b><span>they are not in the stock value</span><i>See list ›</i></button>' : '';
    ['priceBanner', 'priceBanner2'].forEach(function (id) { if ($(id)) $(id).innerHTML = html; });
    qsa('[data-npl]').forEach(function (b) { b.onclick = function () { if (b.dataset.npl === '0') { $('prNone').checked = true; $('prStock').checked = false; prLimit = 80; showTab('price'); } else openPrices(true); }; });
  }
  /* ---- USED tab: the take-out record (who took what, how many, when, for which vehicle) ---- */
  var us = { period: 'month', from: '', to: '', rows: null, key: '', view: 'part', model: '', loading: false, note: '' };
  function isoDay(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function usRange(k) {
    var n = new Date(), d0 = new Date(n), d1 = new Date(n);
    if (k === 'week') { var wd = (n.getDay() + 6) % 7; d0.setDate(n.getDate() - wd); }
    else if (k === 'month') d0 = new Date(n.getFullYear(), n.getMonth(), 1);
    else if (k === 'last') { d0 = new Date(n.getFullYear(), n.getMonth() - 1, 1); d1 = new Date(n.getFullYear(), n.getMonth(), 0); }
    else if (k === 'year') d0 = new Date(n.getFullYear(), 0, 1);
    return [isoDay(d0), isoDay(d1)];
  }
  function usLoad() {
    if (us.period !== 'custom') { var r = usRange(us.period); us.from = r[0]; us.to = r[1]; }
    var key = us.from + '|' + us.to; if (us.key === key && us.rows) return renderUsed();
    us.loading = true; us.note = ''; renderUsed();
    var wide = function (d, k) { var x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + k); return isoDay(x); };
    api('usage', { from: wide(us.from, -1), to: wide(us.to, 1), types: 'OUT' }).then(function (r) { us.rows = r.rows || []; us.key = key; })
      .catch(function (e) {
        if (!(e.business && /Unknown request/.test(e.message || ''))) throw e;
        // backend not updated yet: the last 500 movements only
        return api('history', { limit: 500 }).then(function (r) {
          us.rows = (r.rows || []).filter(function (m) { return m.type === 'OUT'; }); us.key = key;
          us.note = '⚠ Showing only the last 500 movements. Deploy the new backend to see the full record for any period.';
        });
      })
      .catch(function (e) { us.rows = []; us.note = e.business ? e.message : 'Loading needs a connection. Try again.'; })
      .then(function () { us.loading = false; renderUsed(); });
  }
  function usLines() {
    var q = $('usQ').value.trim().toLowerCase().split(/\s+/).filter(Boolean), who = $('usWho').value;
    return (us.rows || []).map(function (m) {
      var pt = P[m.sku] || { name: '⚠ Unknown part ' + m.sku, model: '', sku: m.sku }, qn = Math.abs(num(m.qty)), pr = price(pt);
      var dt = new Date(m.ts), when = isNaN(dt) ? String(m.ts).replace('T', ' ').slice(0, 16) : isoDay(dt) + ' ' + ('0' + dt.getHours()).slice(-2) + ':' + ('0' + dt.getMinutes()).slice(-2);   // local time
      return { m: m, p: pt, qty: qn, eur: pr == null ? null : pr * qn, when: when, who: m.mechanic || '—', veh: m.vehicle || '', box: m.from_loc || '' };
    }).filter(function (x) {
      var d = x.when.slice(0, 10); if (d < us.from || d > us.to) return false;
      if (who && x.who !== who) return false;
      if (us.model && x.p.model !== us.model) return false;
      if (!q.length) return true;
      var h = (x.p.name + ' ' + codeOf(x.p) + ' ' + x.p.sku + ' ' + x.veh + ' ' + x.box + ' ' + x.who + ' ' + (MODEL_TAG[x.p.model] || '')).toLowerCase();
      return q.every(function (w) { return (SEARCH_SAME[w] || [w]).some(function (y) { return h.indexOf(y) >= 0; }); });
    }).sort(function (a, b) { return a.m.ts < b.m.ts ? 1 : -1; });
  }
  function usGroup(lines, keyFn) {
    var g = {};
    lines.forEach(function (x) { var k = keyFn(x), o = g[k] = g[k] || { k: k, x: x, n: 0, qty: 0, eur: 0, noPrice: 0, vehs: {}, parts: {}, last: '' };
      o.n++; o.qty += x.qty; o.eur += x.eur || 0; if (x.eur == null) o.noPrice++; if (x.veh) o.vehs[x.veh] = 1; o.parts[x.p.sku] = 1; if (x.when > o.last) o.last = x.when; });
    return Object.keys(g).map(function (k) { return g[k]; }).sort(function (a, b) { return b.qty - a.qty; });
  }
  function renderUsed() {
    if (!$('usTable')) return;
    $('usPeriod').innerHTML = [['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['last', 'Last month'], ['year', 'This year'], ['custom', '📅 Pick dates']].map(function (x) {
      return '<button class="chip' + (us.period === x[0] ? ' on' : '') + '" data-up="' + x[0] + '">' + x[1] + '</button>'; }).join('');
    qsa('#usPeriod [data-up]').forEach(function (b) { b.onclick = function () { us.period = b.dataset.up; if (us.period !== 'custom') usLoad(); else renderUsed(); }; });
    $('usDates').style.display = us.period === 'custom' ? '' : 'none';
    if (!$('usFrom').value) { var r0 = usRange('month'); $('usFrom').value = r0[0]; $('usTo').value = r0[1]; }
    $('usModels').innerHTML = [['', 'All']].concat(modelList()).map(function (x) { return '<button class="chip' + (us.model === x[0] ? ' on' : '') + '" data-um="' + x[0] + '">' + (x[0] ? '<i class="sw-' + x[0] + '"></i>' : '') + x[1] + '</button>'; }).join('');
    qsa('#usModels [data-um]').forEach(function (b) { b.onclick = function () { us.model = b.dataset.um; renderUsed(); }; });
    qsa('#usView [data-uv]').forEach(function (b) { b.classList.toggle('on', b.dataset.uv === us.view); });
    if (us.loading) { $('usSummary').innerHTML = ''; $('usNote').textContent = 'Loading the take-outs ' + us.from + ' → ' + us.to + '…'; $('usTable').innerHTML = '<tbody><tr><td>' + skelRows(6) + '</td></tr></tbody>'; return; }
    if (!us.rows) { usLoad(); return; }
    var people = {}; (us.rows || []).forEach(function (m) { people[m.mechanic || '—'] = 1; });
    var cw = $('usWho').value; $('usWho').innerHTML = '<option value="">Everyone</option>' + Object.keys(people).sort().map(function (n) { return '<option' + (n === cw ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('');
    var L = usLines(), tq = L.reduce(function (a, x) { return a + x.qty; }, 0), te = L.reduce(function (a, x) { return a + (x.eur || 0); }, 0), np = L.filter(function (x) { return x.eur == null; }).length;
    var wp = {}; L.forEach(function (x) { wp[x.who] = 1; });
    $('usSummary').innerHTML = '<div class="fact"><small>Period</small><b style="font-size:var(--fs-md)">' + esc(us.from) + ' → ' + esc(us.to) + '</b></div><div class="fact"><small>Take-outs</small><b>' + L.length + '</b></div>' +
      '<div class="fact"><small>Pieces used</small><b>' + tq.toLocaleString() + '</b></div><div class="fact"><small>Value' + (np ? ' (' + np + ' with no price)' : '') + '</small><b>' + money(te) + '</b><small>' + money(te * AED_PER_EUR, 'AED') + ' · ' + money(te * USD_PER_EUR, '$') + '</small></div>' +
      '<div class="fact"><small>People</small><b>' + Object.keys(wp).length + '</b></div>';
    $('usNote').textContent = us.note || (L.length ? '' : 'No take-outs in this period.');
    var h = '';
    if (us.view === 'list') {
      h = '<thead><tr><th>Date & time</th><th>Who</th><th></th><th>Part</th><th>SKU</th><th>Model</th><th class="n">Qty</th><th class="n">Unit €</th><th>Box</th><th>Vehicle</th><th class="n">Value €</th></tr></thead><tbody>' +
        L.map(function (x) { var PT = x.p, up = price(PT); return '<tr data-sku="' + esc(x.p.sku) + '"><td class="mono">' + esc(x.when) + '</td><td><b>' + esc(x.who) + '</b></td>' + '<td class="usph"><span class="pc-ph' + (PT.photo_id ? '" data-photo="' + esc(PT.photo_id) + '"' : ' none"') + '></span></td>' + '<td>' + esc(x.p.name) + '</td><td class="mono">' + esc(codeOf(x.p)) + '</td><td>' + esc(MODEL_TAG[x.p.model] || x.p.model || '') + '</td><td class="n">' + x.qty + '</td><td class="n">' + (up == null ? '—' : up.toFixed(2)) + '</td><td class="mono">' + esc(x.box) + '</td><td class="mono">' + esc(x.veh || '—') + '</td><td class="n">' + (x.eur == null ? '—' : x.eur.toFixed(2)) + '</td></tr>'; }).join('') +
        '</tbody><tfoot><tr><td colspan="6"><b>TOTAL · ' + L.length + ' take-outs</b></td><td class="n"><b>' + tq + '</b></td><td colspan="3"></td><td class="n"><b>' + te.toFixed(2) + '</b></td></tr></tfoot>';
    } else if (us.view === 'who') {
      var G = usGroup(L, function (x) { return x.who; });
      h = '<thead><tr><th>Who</th><th class="n">Take-outs</th><th class="n">Different parts</th><th class="n">Pieces</th><th class="n">Vehicles</th><th class="n">Value €</th><th>Last take-out</th></tr></thead><tbody>' +
        G.map(function (o) { return '<tr data-who="' + esc(o.k) + '"><td><b>' + esc(o.k) + '</b></td><td class="n">' + o.n + '</td><td class="n">' + Object.keys(o.parts).length + '</td><td class="n">' + o.qty + '</td><td class="n">' + Object.keys(o.vehs).length + '</td><td class="n">' + o.eur.toFixed(2) + '</td><td class="mono">' + esc(o.last) + '</td></tr>'; }).join('') +
        '</tbody><tfoot><tr><td><b>TOTAL</b></td><td class="n"><b>' + L.length + '</b></td><td></td><td class="n"><b>' + tq + '</b></td><td></td><td class="n"><b>' + te.toFixed(2) + '</b></td><td></td></tr></tfoot>';
    } else {
      var G2 = usGroup(L, function (x) { return x.p.sku; });
      h = '<thead><tr><th></th><th>Part used</th><th>Model</th><th class="n">How many</th><th class="n">Unit cost €</th><th class="n">Total cost €</th><th class="n">Times taken</th><th>Last taken</th></tr></thead><tbody>' +
        G2.map(function (o) { var PT = o.x.p, up = price(PT);
          return '<tr data-sku="' + esc(o.k) + '" class="uspart">' + '<td class="usph usphbig"><span class="pc-ph' + (PT.photo_id ? '" data-photo="' + esc(PT.photo_id) + '"' : ' none"') + '></span></td>' + '<td><b>' + esc(PT.name) + '</b><small class="mono">' + esc(codeOf(PT)) + (priceRaw(PT) && priceRaw(PT).cur !== 'EUR' ? ' · ' + esc(priceText(PT)) : '') + '</small></td><td>' + esc(MODEL_TAG[PT.model] || PT.model || '') + '</td>' +
            '<td class="n usbig">' + o.qty + '</td><td class="n">' + (up == null ? '<span class="pill err">no price</span>' : up.toFixed(2)) + '</td><td class="n usbig">' + (up == null ? '—' : o.eur.toFixed(2)) + '</td><td class="n">' + o.n + '</td><td class="mono">' + esc(o.last) + '</td></tr>'; }).join('') +
        '</tbody><tfoot><tr><td></td><td colspan="2"><b>TOTAL · ' + G2.length + ' parts</b></td><td class="n"><b>' + tq + '</b></td><td></td><td class="n"><b>' + te.toFixed(2) + '</b></td><td class="n"><b>' + L.length + '</b></td><td></td></tr></tfoot>';
    }
    $('usTable').innerHTML = h; setTimeout(fillPhotos, 0);
    qsa('#usTable tr[data-who]').forEach(function (tr) { tr.onclick = function () { $('usWho').value = tr.dataset.who; us.view = 'list'; renderUsed(); }; });
    qsa('#usTable tbody tr[data-sku]').forEach(function (tr) { tr.onclick = function () { if (P[tr.dataset.sku]) partDetail(tr.dataset.sku); }; });
  }
  $('usGo').onclick = function () { if (!$('usFrom').value || !$('usTo').value) return toast('Pick both dates', 'bad'); us.from = $('usFrom').value; us.to = $('usTo').value; if (us.from > us.to) { var t = us.from; us.from = us.to; us.to = t; } us.period = 'custom'; usLoad(); };
  $('usQ').addEventListener('input', renderUsed); $('usWho').addEventListener('change', renderUsed);
  qsa('#usView [data-uv]').forEach(function (b) { b.onclick = function () { us.view = b.dataset.uv; renderUsed(); }; });
  $('usXlsx').onclick = function () {
    var L = usLines(); if (!L.length) return toast('No take-outs to export', 'bad');
    var btn = this; btn.disabled = true;
    loadScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js').then(function () {
      var X = window.XLSX, wb = X.utils.book_new(), r2 = function (v) { return v == null ? '' : Math.round(v * 100) / 100; };
      var rec = [['Take-out record · ' + us.from + ' to ' + us.to], [], ['Date', 'Time', 'Who', 'Part', 'NetSuite SKU', 'Model', 'Qty', 'Box', 'Vehicle', 'Unit price (EUR)', 'Value (EUR)', 'Value (AED)', 'Value (USD)']];
      L.forEach(function (x) { var pr = price(x.p); rec.push([x.when.slice(0, 10), x.when.slice(11), x.who, x.p.name, codeOf(x.p), MODEL_TAG[x.p.model] || x.p.model || '', x.qty, x.box, x.veh, r2(pr), r2(x.eur), r2(x.eur == null ? null : x.eur * AED_PER_EUR), r2(x.eur == null ? null : x.eur * USD_PER_EUR)]); });
      var tq = L.reduce(function (a, x) { return a + x.qty; }, 0), te = L.reduce(function (a, x) { return a + (x.eur || 0); }, 0);
      rec.push([]); rec.push(['TOTAL', '', L.length + ' take-outs', '', '', '', tq, '', '', '', r2(te), r2(te * AED_PER_EUR), r2(te * USD_PER_EUR)]);
      var w1 = X.utils.aoa_to_sheet(rec); w1['!cols'] = [{ wch: 11 }, { wch: 7 }, { wch: 16 }, { wch: 40 }, { wch: 14 }, { wch: 10 }, { wch: 6 }, { wch: 13 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 12 }];
      X.utils.book_append_sheet(wb, w1, 'Records');
      var byWho = [['Who', 'Take-outs', 'Different parts', 'Pieces', 'Vehicles', 'Value (EUR)', 'Last take-out']];
      usGroup(L, function (x) { return x.who; }).forEach(function (o) { byWho.push([o.k, o.n, Object.keys(o.parts).length, o.qty, Object.keys(o.vehs).length, r2(o.eur), o.last]); });
      var w2 = X.utils.aoa_to_sheet(byWho); w2['!cols'] = [{ wch: 18 }, { wch: 10 }, { wch: 14 }, { wch: 8 }, { wch: 9 }, { wch: 12 }, { wch: 17 }];
      X.utils.book_append_sheet(wb, w2, 'By person');
      var byPart = [['Part', 'NetSuite SKU', 'Model', 'How many', 'Unit cost (EUR)', 'Total cost (EUR)', 'Total cost (AED)', 'Times taken', 'Last taken']];
      usGroup(L, function (x) { return x.p.sku; }).forEach(function (o) { var up = price(o.x.p); byPart.push([o.x.p.name, codeOf(o.x.p), MODEL_TAG[o.x.p.model] || o.x.p.model || '', o.qty, r2(up), up == null ? '' : r2(o.eur), up == null ? '' : r2(o.eur * AED_PER_EUR), o.n, o.last]); });
      var w3 = X.utils.aoa_to_sheet(byPart); w3['!cols'] = [{ wch: 40 }, { wch: 14 }, { wch: 10 }, { wch: 7 }, { wch: 8 }, { wch: 12 }, { wch: 17 }];
      X.utils.book_append_sheet(wb, w3, 'By part');
      X.writeFile(wb, 'Take-outs ' + us.from + ' to ' + us.to + '.xlsx');
      toast('Excel saved: Records, By person, By part', 'good');
    }).catch(function () { toast('The Excel export needs internet the first time. Try again.', 'bad'); })
      .then(function () { btn.disabled = false; });
  };
  /* ---- PRICES tab: all parts, search, change any unit price in place ---- */
  var prModel = '', prLimit = 80, prCur = localStorage.getItem('inv.prCur') || 'EUR';
  var CUR = { EUR: { sign: '€', per: function () { return 1; } }, USD: { sign: '$', per: function () { return USD_PER_EUR; } }, AED: { sign: 'AED', per: function () { return AED_PER_EUR; } } };
  function prSetCur(c) { prCur = CUR[c] ? c : 'EUR'; try { localStorage.setItem('inv.prCur', prCur); } catch (e) {} renderPrices(); }
  function prShow(eur, cur) { return eur == null ? '' : String(Math.round(eur * CUR[cur || prCur].per() * 100) / 100); }   // a € price shown in a currency
  var prRowCur = {};   // currency picked on a row (tap its sign)
  function rowCur(p) { return prRowCur[p.sku] || (priceRaw(p) || {}).cur || prCur; }
  function openPrices(noneOnly) { $('prNone').checked = !!noneOnly; $('prStock').checked = !!noneOnly; prLimit = 80; showTab('price'); }
  function renderPrices() {
    if (!$('prList')) return;
    $('prModels').innerHTML = [['', 'All']].concat(modelList()).map(function (x) {
      return '<button class="chip' + (prModel === x[0] ? ' on' : '') + '" data-pm="' + x[0] + '">' + (x[0] ? '<i class="sw-' + x[0] + '"></i>' : '') + x[1] + '</button>'; }).join('');
    qsa('#prModels [data-pm]').forEach(function (c) { c.onclick = function () { prModel = c.dataset.pm; prLimit = 80; renderPrices(); }; });
    var w = $('prQ').value.trim().toLowerCase().split(/\s+/).filter(Boolean), none = $('prNone').checked, inStock = $('prStock').checked;
    var all = partRows().filter(function (r) { return !r.p.unknown; });
    var rows = all.filter(function (r) {
      if (prModel && r.p.model !== prModel) return false;
      if (none && price(r.p) != null) return false;
      if (inStock && !(r.total > 0)) return false;
      if (!w.length) return true;
      var h = (r.p.name + ' ' + codeOf(r.p) + ' ' + r.p.sku + ' ' + (MODEL_TAG[r.p.model] || '') + ' ' + (MAP_TAG[r.p.model] || '')).toLowerCase();
      return w.every(function (x) { return (SEARCH_SAME[x] || [x]).some(function (y) { return h.indexOf(y) >= 0; }); });
    }).sort(function (a, b) { return (price(a.p) == null) - (price(b.p) == null) ? (price(b.p) == null) - (price(a.p) == null) : b.total - a.total || a.p.name.localeCompare(b.p.name); });
    var noP = all.filter(function (r) { return price(r.p) == null; }), noPS = noP.filter(function (r) { return r.total > 0; }).length;
    $('prSummary').innerHTML = '<div class="fact"><small>Parts shown</small><b>' + rows.length + '</b></div><div class="fact"><small>With a price</small><b>' + (all.length - noP.length) + '</b></div>' +
      '<div class="fact' + (noPS ? ' low' : '') + '"><small>No price (in stock)</small><b>' + noP.length + ' <small>(' + noPS + ')</small></b></div>' +
      '<div class="fact"><small>Rate</small><b style="font-size:var(--fs-md)">1 € = $ ' + USD_PER_EUR + '</b><small>= AED ' + AED_PER_EUR.toFixed(4) + '</small></div>';
    var show = rows.slice(0, prLimit);
    $('prCurBar').innerHTML = '<span>New prices in:</span>' + ['EUR', 'USD', 'AED'].map(function (c) { return '<button type="button" class="' + (prCur === c ? 'on' : '') + '" data-pcur="' + c + '">' + CUR[c].sign + ' ' + c + '</button>'; }).join('') +
      '<small>Each part keeps its own currency (tap its sign to change). Totals convert at 1 € = $ ' + USD_PER_EUR + ' = AED ' + AED_PER_EUR.toFixed(4) + '.</small>';
    qsa('#prCurBar [data-pcur]').forEach(function (b) { b.onclick = function () { prSetCur(b.dataset.pcur); }; });
    $('prList').innerHTML = show.length ? show.map(function (r) {
      var pr = price(r.p);
      return '<div class="ordrow np' + (pr == null ? ' miss' : '') + '" data-sku="' + esc(r.p.sku) + '"><span class="pc-ph' + (r.p.photo_id ? '" data-photo="' + esc(r.p.photo_id) + '"' : ' none"') + '></span>' +
        '<span class="ot"><b>' + esc(r.p.name) + '</b><small class="mono">' + esc(codeOf(r.p)) + ' · ' + esc(MODEL_TAG[r.p.model] || r.p.model) + ' · ' + (r.total > 0 ? r.total + ' pcs' + (pr != null ? ' · value ' + money(pr * r.total) : '') : 'none in stock') + '</small></span>' +
        '<span class="npin"><button type="button" class="curbtn" data-pcy="' + esc(r.p.sku) + '" title="Tap to switch € / $ / AED">' + CUR[rowCur(r.p)].sign + '</button><span class="prbox"><input type="number" inputmode="decimal" step="0.01" min="0" placeholder="no price" value="' + prShow(pr, rowCur(r.p)) + '" data-prp="' + esc(r.p.sku) + '"><small class="preur">' + (rowCur(r.p) !== 'EUR' && pr != null ? '= ' + money(pr) : '') + '</small></span><button type="button" class="pvbtn" data-prs="' + esc(r.p.sku) + '"><svg class="ic" aria-hidden="true"><use href="#i-save"/></svg> </button></span></div>';
    }).join('') : '<p class="hint empty">No part matches.</p>';
    $('prMore').style.display = rows.length > show.length ? '' : 'none'; $('prMore').textContent = 'Show more (' + (rows.length - show.length) + ' left)';
    var save = function (sku) {
      var inp = document.querySelector('#prList [data-prp="' + sku + '"]'), v = inp && inp.value.trim(), old = price(P[sku]);
      if (v === '' && old == null) return toast('Type the price in €', 'bad');
      if (v !== '' && !(Number(v) >= 0)) return toast('Type the price in €', 'bad');
      var cur = rowCur(P[sku]), amt = v === '' ? null : Math.round(Number(v) * 100) / 100;
      var nv = amt == null ? '' : cur === 'EUR' ? String(amt) : amt + ' ' + cur;   // kept as typed: "8.5" or "10 USD"
      var oldRaw = priceRaw(P[sku]);
      if (amt != null && oldRaw && oldRaw.cur === cur && Math.abs(oldRaw.amt - amt) < 0.005) return toast('Same price as before', 'bad');
      var send = function (val) { return api('savePart', { sku: sku, price_eur: val }).then(function () { return val; }); };
      send(nv).catch(function (e) {   // backend not updated yet: it only takes euro numbers, so save the euro amount
        if (e.business && /must be a number/.test(e.message) && cur !== 'EUR') { var eur = String(Math.round(amt / CUR[cur].per() * 10000) / 10000); toast('Saved as € ' + Number(eur).toFixed(2) + ' (deploy the new backend to keep $ / AED prices).', 'good'); return send(eur); }
        throw e;
      }).then(function (saved) {
        nv = saved; P[sku].price_eur = nv;
        var row = document.querySelector('#prList .np[data-sku="' + sku + '"]'); if (row) { row.classList.remove('miss'); row.classList.add('done'); }
        var e2 = price(P[sku]);
        toast(P[sku].name + ': ' + (nv === '' ? 'price removed' : priceText(P[sku]) + (priceRaw(P[sku]).cur !== 'EUR' ? ' (= ' + money(e2) + ' today)' : '')), 'good');
        var pe = row && row.querySelector('.preur'); if (pe) pe.textContent = nv !== '' && priceRaw(P[sku]).cur !== 'EUR' ? '= ' + money(e2) : '';
        renderPriceBanner();
        var r2 = partRows().filter(function (x) { return x.p.sku === sku; })[0], sm = row && row.querySelector('.ot small');
        if (sm && r2) sm.textContent = codeOf(r2.p) + ' · ' + (MODEL_TAG[r2.p.model] || r2.p.model) + ' · ' + (r2.total > 0 ? r2.total + ' pcs' + (nv !== '' ? ' · value ' + money(price(r2.p) * r2.total) : '') : 'none in stock');
      }).catch(function (e) { toast(e.business ? e.message : 'Saving needs a connection. Try again.', 'bad'); });
    };
    qsa('#prList [data-prs]').forEach(function (b) { b.onclick = function () { save(b.dataset.prs); }; });
    qsa('#prList [data-prp]').forEach(function (inp) {
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); save(inp.dataset.prp); } });
      inp.addEventListener('input', function () { var pe = inp.parentNode.querySelector('.preur'), v = Number(inp.value), c = rowCur(P[inp.dataset.prp]); if (pe) pe.textContent = c !== 'EUR' && inp.value !== '' && v >= 0 ? '= ' + money(v / CUR[c].per()) : ''; });
    });
    qsa('#prList [data-pcy]').forEach(function (b) { b.onclick = function () {   // this part's currency: € → $ → AED
      var sku = b.dataset.pcy, c = { EUR: 'USD', USD: 'AED', AED: 'EUR' }[rowCur(P[sku])], inp = document.querySelector('#prList [data-prp="' + sku + '"]');
      var typed = inp && inp.value !== '' ? Number(inp.value) / CUR[rowCur(P[sku])].per() : null;   // keep the amount, show it in the new currency
      prRowCur[sku] = c; b.textContent = CUR[c].sign;
      if (inp && typed != null) inp.value = prShow(typed, c);
      if (inp) inp.dispatchEvent(new Event('input')); if (inp) inp.focus();
    }; });
    setTimeout(fillPhotos, 0);
  }
  $('prQ').addEventListener('input', function () { prLimit = 80; renderPrices(); });
  $('prNone').addEventListener('change', function () { prLimit = 80; renderPrices(); });
  $('prStock').addEventListener('change', function () { prLimit = 80; renderPrices(); });
  $('prMore').onclick = function () { prLimit += 120; renderPrices(); };
  var npQ = '';
  function showNoPrice(all) {
    var list = noPriceParts(all);
    modal('<h3 class="formtitle">💶 Parts with no price</h3>' +
      '<div class="seg" style="margin-bottom:8px"><button type="button" data-npa="0" class="' + (all ? '' : 'on') + '">In stock (' + noPriceParts(false).length + ')</button><button type="button" data-npa="1" class="' + (all ? 'on' : '') + '">All parts (' + noPriceParts(true).length + ')</button></div>' +
      (list.length ? '<label class="search npsearch"><span aria-hidden="true">🔍</span><input id="npQ" type="search" placeholder="Search name, SKU or model…" autocomplete="off" value="' + esc(npQ) + '"></label>' : '') +
      '<p class="hint" id="npHint">' + (list.length ? 'Type the unit price in € and tap 💾. The stock value updates at once.' : 'Every part ' + (all ? '' : 'in stock ') + 'has a price. 👍') + '</p>' +
      '<div class="ordlist nplist">' + list.map(function (r) {
        return '<div class="ordrow np" data-sku="' + esc(r.p.sku) + '"><span class="pc-ph' + (r.p.photo_id ? '" data-photo="' + esc(r.p.photo_id) + '"' : ' none"') + '></span>' +
          '<span class="ot"><b>' + esc(r.p.name) + '</b><small class="mono">' + esc(codeOf(r.p)) + ' · ' + esc(MODEL_TAG[r.p.model] || r.p.model) + ' · ' + (r.total > 0 ? r.total + ' pcs' : 'none in stock') + (r.auhQty ? ' (' + r.auhQty + ' in Abu Dhabi)' : '') + '</small></span>' +
          (isSup() ? '<span class="npin">€ <input type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" data-npp="' + esc(r.p.sku) + '"><button type="button" class="pvbtn" data-nps="' + esc(r.p.sku) + '"><svg class="ic" aria-hidden="true"><use href="#i-save"/></svg> </button></span>' : '') + '</div>';
      }).join('') + '</div>' +
      (list.length ? '<button type="button" class="pvbtn" id="npCsv" style="margin-top:8px">⬇ Save this list (CSV)</button>' : '') +
      '<div class="btns"><button type="button" class="big" data-x="close">Close</button></div>');
    qsa('#modalBody [data-npa]').forEach(function (b) { b.onclick = function () { showNoPrice(b.dataset.npa === '1'); }; });
    var npFilter = function () {   // search inside the list: every word must match (name, SKU, model)
      var w = npQ.trim().toLowerCase().split(/\s+/).filter(Boolean), shown = 0;
      qsa('#modalBody .np').forEach(function (row) {
        var pt = P[row.dataset.sku] || {}, h = (pt.name + ' ' + codeOf(pt) + ' ' + pt.sku + ' ' + (MODEL_TAG[pt.model] || '')).toLowerCase();
        var ok = w.every(function (x) { return (SEARCH_SAME[x] || [x]).some(function (y) { return h.indexOf(y) >= 0; }); });
        row.style.display = ok ? '' : 'none'; if (ok) shown++;
      });
      if ($('npHint') && w.length) $('npHint').textContent = shown ? shown + ' of ' + list.length + ' match. Type the price in € and tap 💾.' : 'Nothing matches "' + npQ.trim() + '".';
      else if ($('npHint') && list.length) $('npHint').textContent = 'Type the unit price in € and tap 💾. The stock value updates at once.';
    };
    if ($('npQ')) { $('npQ').addEventListener('input', function () { npQ = this.value; npFilter(); }); npFilter(); setTimeout(function () { if ($('npQ') && window.innerWidth > 700) $('npQ').focus(); }, 50); }
    var save = function (sku) {
      var inp = document.querySelector('#modalBody [data-npp="' + sku + '"]'), v = inp && inp.value.trim();
      if (!v || !(Number(v) >= 0)) { if (inp) inp.focus(); return toast('Type the price in €', 'bad'); }
      api('savePart', { sku: sku, price_eur: String(Math.round(Number(v) * 100) / 100) }).then(function () {
        P[sku].price_eur = String(Math.round(Number(v) * 100) / 100);
        var row = document.querySelector('#modalBody .np[data-sku="' + sku + '"]'); if (row) { row.classList.add('done'); row.querySelector('.npin').innerHTML = '<b class="okp">✅ ' + money(Number(v)) + '</b>'; }
        toast(P[sku].name + ': ' + money(Number(v)), 'good'); renderPriceBanner(); if (current === 'stock') renderStock();
      }).catch(function (e) { toast(e.business ? e.message : 'Saving needs a connection. Try again.', 'bad'); });
    };
    qsa('#modalBody [data-nps]').forEach(function (b) { b.onclick = function () { save(b.dataset.nps); }; });
    qsa('#modalBody [data-npp]').forEach(function (inp) { inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); save(inp.dataset.npp); } }); });
    if ($('npCsv')) $('npCsv').onclick = function () {
      var q = csvQ;
      var lines = [['Model', 'Name', 'NetSuite SKU', 'Pieces in stock', 'Abu Dhabi pcs', 'Unit price (EUR)', 'Internal code']];
      list.forEach(function (r) { lines.push([MODEL_TAG[r.p.model] || r.p.model, r.p.name, codeOf(r.p), r.total, r.auhQty || '', '', r.p.sku]); });
      lines = dropAuh(lines).map(function (x) { return x.map(q).join(','); });
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })); a.download = 'Parts with no price ' + today() + '.csv';
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    };
    setTimeout(fillPhotos, 0);
  }
  /** Boxes that have no spot on a rack (cartons live in the workshop or Abu Dhabi, so they don't count). */
  function noPlaceBoxes() {
    var m = mapData();
    return Object.keys(BOXES).filter(function (k) { if (isCarton_(k) || !(BOXES[k] || []).length) return false; /* same rule as the Racks tab list: empty boxes need a spot too */ var pl = placeOf(k); return !pl || !rackOn(m, pl.rack); });
  }
  function renderPlaceBanner() {
    if (!$('placeBanner')) return;
    var n = noPlaceBoxes().length;
    $('placeBanner').innerHTML = n ? '<button type="button" class="orderbar placebar" id="placeOpen"><b>📍 ' + n + ' box' + (n > 1 ? 'es have' : ' has') + ' no place on a rack</b><span>registered, but nobody knows where they are kept</span><i>Set places ›</i></button>' : '';
    if ($('placeOpen')) $('placeOpen').onclick = function () {
      rkOpen.__none = true; $('rkSearch').value = ''; showTab('racks');
      setTimeout(function () { var d = document.querySelector('#rkList [data-rk="__none"]'); if (d) { d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, 80);
      toast('Tap a box to set its place on a rack', 'good');
    };
  }
  /** Blue bins and white boxes with nothing in them (cartons are left out). */
  function emptyBoxes() {
    var m0 = mapData();
    return Object.keys(BOXES).filter(function (k) { return !isCarton_(k) && (BOXES[k] || []).length && !inBox(k).some(function (l) { return num(l.qty) > 0; }); })
      .sort(function (a, b) { var pa = placeOf(a), pb = placeOf(b), ra = pa && rackOn(m0, pa.rack), rb = pb && rackOn(m0, pb.rack);
        if (!!ra !== !!rb) return ra ? -1 : 1; return (ra && rb ? rackCmp(ra, rb) || pa.shelf - pb.shelf || pa.slot - pb.slot : 0) || a.localeCompare(b, undefined, { numeric: true }); });
  }
  function renderEmptyBanner() {
    if (!$('emptyBanner')) return;
    var n = emptyBoxes().length;
    $('emptyBanner').innerHTML = n ? '<button type="button" class="orderbar emptybar" id="emptyOpen"><b>🗑 ' + n + ' empty box' + (n > 1 ? 'es' : '') + '</b><span>blue bins / white boxes with nothing inside</span><i>See list ›</i></button>' : '';
    if ($('emptyOpen')) $('emptyOpen').onclick = function () { bellClose(); showEmptyBoxes(); };
  }
  function showEmptyBoxes() {
    var list = emptyBoxes(), m0 = mapData();
    modal('<h3 class="formtitle">🗑 Empty boxes (' + list.length + ')</h3><p class="hint">Blue bins and white boxes with nothing inside. Delete the ones you don\'t use any more. Their codes are never given to a new box again.</p>' +
      '<div class="stklist">' + (list.length ? list.map(function (k) { var pl = placeOf(k), r = pl && rackOn(m0, pl.rack);
        return '<div class="stkrow" data-erow="' + esc(k) + '"><b class="mono">' + esc(k) + '</b><small>' + esc(KIND[kindOf(k)].name) + ' · ' + (r ? 'Rack ' + esc(rackNo(r)) + ' · shelf ' + pl.shelf + ' · box ' + pl.slot : 'no rack') + '</small>' + (isSup() ? '<button type="button" class="pvbtn del" data-edel="' + esc(k) + '"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Delete</button>' : '') + '</div>'; }).join('') : '<p class="hint empty">No empty boxes. 👍</p>') + '</div>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Close</button>' + (isSup() && list.length ? '<button type="button" class="big bad" data-x="stay" id="edelAll"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Delete all ' + list.length + '</button>' : '') + '</div>');
    var del = function (codes, btn, done) {
      var i = 0, next = function () {
        if (i >= codes.length) { toast(codes.length + ' empty box' + (codes.length > 1 ? 'es' : '') + ' deleted', 'good'); return refresh().then(done); }
        var c = codes[i++]; if (btn) btn.textContent = 'Deleting ' + i + ' of ' + codes.length + '…'; rememberCode(c);
        return api('deleteBox', { loc: c, device: cfg.device }).then(function () { var row = document.querySelector('[data-erow="' + c + '"]'); if (row) row.remove(); return next(); });
      };
      next().catch(function (e) { if (btn) btn.disabled = false; toast(e.business ? e.message : 'Needs a connection. Try again.', 'bad'); });
    };
    qsa('#modalBody [data-edel]').forEach(function (b) { b.onclick = function () { b.disabled = true; del([b.dataset.edel], null, function () { renderEmptyBanner(); }); }; });
    if ($('edelAll')) $('edelAll').onclick = function (ev, ok) {
      if (!ok) return ask('Delete all ' + list.length + ' empty boxes? Their codes will not be used again.', 'Delete them', function () { $('edelAll').onclick(null, true); }, true);
      this.disabled = true; del(list, this, function () { closeModal(); renderEmptyBanner(); });
    };
  }
  function renderLabelBanner() {
    renderPriceBanner(); renderPlaceBanner(); renderEmptyBanner();
    var n = isSup() ? needLabel().length : 0;
    var RD = stkRound(), nsc = RD ? stkNotScanned().length : 0;
    $('labelBanner').innerHTML = RD ? '<div class="orderbar labelbar stkbar run"><b>🔎 Sticker check running</b><span>' + (stkBoxes().length - nsc) + ' of ' + stkBoxes().length + ' scanned · ' + nsc + ' not scanned yet</span><span class="stkbtns"><button type="button" class="pvbtn go" id="stkCheck"><svg class="ic" aria-hidden="true"><use href="#i-scan"/></svg> Continue scanning</button></span></div>'
      : n ? '<div class="orderbar labelbar stkbar"><b>🏷 ' + n + ' box' + (n > 1 ? 'es have' : ' has') + ' no sticker yet</b><span>print them together, or check the racks</span><span class="stkbtns"><button type="button" class="pvbtn" id="stkCheck">🔎 Sticker check</button><button type="button" class="pvbtn go" id="labelOpen"><svg class="ic" aria-hidden="true"><use href="#i-labels"/></svg> Print them ›</button></span></div>'
      : '<div class="orderbar labelbar stkbar ok"><b>🏷 Every box has a sticker</b><span class="stkbtns"><button type="button" class="pvbtn" id="stkCheck">🔎 Sticker check</button></span></div>';
    if ($('stkCheck')) $('stkCheck').onclick = function () { stickerCheck(); };
    if ($('labelOpen')) $('labelOpen').onclick = function () { printBoxLabels(needLabel(), function () { renderLabelBanner(); }); };
  }
  /* 🔎 Sticker check = a scan round.  Start it, walk the racks with the camera open and scan every box you see:
   * each scanned box counts as "has its sticker".  Boxes not scanned when you tap Finish get flagged NO STICKER
   * (they go into "Print them").  The round is kept on this device: inv.stkRound = {start: 'YYYY-MM-DD'}. */
  function stkEnd() { try { delete memStore[sk('inv.stkRound')]; } catch (e) {} try { localStorage.removeItem(sk('inv.stkRound')); } catch (e) {} }
  function stkRound() { var r = load('inv.stkRound', null); return r && r.start ? r : null; }
  function stkScanned(loc) { var r = stkRound(), rows = BOXES[normLoc_(loc)] || []; return !!r && rows.length > 0 && rows.every(function (x) { return x.label_printed && String(x.label_printed) >= r.start; }); }
  function stkBoxes() { return Object.keys(BOXES).filter(function (k) { return !isCarton_(k) && (BOXES[k] || []).length; }); }
  function stkNotScanned() {
    var m0 = mapData();
    return stkBoxes().filter(function (k) { return !stkScanned(k); }).sort(function (a, b) { var pa = placeOf(a), pb = placeOf(b), ra = pa && rackOn(m0, pa.rack), rb = pb && rackOn(m0, pb.rack);
      if (!!ra !== !!rb) return ra ? -1 : 1; return (ra && rb ? rackCmp(ra, rb) || pa.shelf - pb.shelf || pa.slot - pb.slot : 0) || a.localeCompare(b, undefined, { numeric: true }); });
  }
  /** A box code from whatever the camera read (the label's QR holds the box code). */
  function boxFromScan(text) {
    var t = String(text || '').trim(), c = normLoc_(t); if (BOXES[c]) return c;
    var m = /([A-Z0-9]{1,5}-[A-Z]?\d{1,4}(?:-[A-Z]\d{1,3}(?:-[A-Z]\d{1,3})?)?(?:-[A-Z])?)/i.exec(t.toUpperCase());
    return m && BOXES[normLoc_(m[1])] ? normLoc_(m[1]) : '';
  }
  /** Camera that keeps scanning: calls onCode(text) for every code it reads, until stop() is called. */
  var stkStop = null;
  function contScan(box, onCode, onErr) {
    var stopped = false, stream = null, timer = null, h5 = null, seen = {};
    var hit = function (txt) { var now = Date.now(); if (seen[txt] && now - seen[txt] < 4000) return; seen[txt] = now; onCode(txt); };
    var stop = function () { stopped = true; clearTimeout(timer); if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; if (h5) { try { h5.stop().catch(function () {}); } catch (e) {} h5 = null; } box.innerHTML = ''; };
    if (!window.isSecureContext || !navigator.mediaDevices) { onErr('The camera needs the installed app or an https page.'); return stop; }
    var fallback = function () {
      box.innerHTML = '<div id="stkReader"></div>';
      loadScript(SCAN_LIB).then(function () { if (stopped) return; h5 = new Html5Qrcode('stkReader'); return h5.start({ facingMode: 'environment' }, { fps: 10, qrbox: 230 }, function (t) { hit(t); }); })
        .catch(function (e) { onErr('Camera not available: ' + (e && e.message || e)); });
    };
    if ('BarcodeDetector' in window) {
      BarcodeDetector.getSupportedFormats().then(function (sup) {
        var det = new BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'data_matrix'].filter(function (f) { return sup.indexOf(f) >= 0; }) });
        return navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false }).then(function (st) {
          if (stopped) { st.getTracks().forEach(function (t) { t.stop(); }); return; }
          stream = st; box.innerHTML = '<video playsinline muted autoplay></video><div class="stkaim"></div>'; var v = box.querySelector('video'); v.srcObject = st;
          return v.play().then(function () {
            var tick = function () { if (stopped) return; det.detect(v).then(function (codes) { (codes || []).forEach(function (c) { hit(c.rawValue); }); }).catch(function () {}).then(function () { timer = setTimeout(tick, 150); }); };
            tick();
          });
        });
      }).catch(function (e) { if (e && e.name === 'NotAllowedError') onErr('Camera permission was refused. Allow it in the settings.'); else fallback(); });
    } else fallback();
    return stop;
  }
  /** Print the labels of these boxes in one go (blue bin stickers + white box labels), then ask if they printed OK. */
  function printBoxLabels(locs, after) {
    var chosen = locs.map(function (k) { return labelBox(k); }).filter(Boolean);
    if (!chosen.length) return toast('Nothing to print', 'bad');
    withQr().then(function () {
      $('printArea').innerHTML = labelPages('RKBOX', chosen);
      setTimeout(function () {
        window.print();
        modal('<h3 class="formtitle">Did the ' + chosen.length + ' labels print OK?</h3><p class="hint">' + esc(locs.slice(0, 40).join(', ')) + (locs.length > 40 ? ' …' : '') + '</p><p class="hint">Yes: they count as having a sticker (stick them on the boxes).</p>' +
          '<div class="btns"><button type="button" class="big" data-x="no">No, keep them on the list</button><button type="button" class="big ok" data-x="yes">Yes, mark printed</button></div>', function (x) {
          if (x !== 'yes') { if (after) after(); return; }
          var i = 0, next = function () {
            if (i >= locs.length) { toast(locs.length + ' labels marked printed', 'good'); renderLabelBanner(); return refresh().then(function () { if (after) after(); }); }
            var c = locs.slice(i, i + 400); i += c.length;
            return api('markPrinted', { locs: c }).then(function () { c.forEach(function (k) { (BOXES[k] || []).forEach(function (r) { r.label_printed = today(); }); }); return next(); });
          };
          next().catch(function (e) { toast(e.business ? e.message : 'Needs a connection. Try again.', 'bad'); });
        });
      }, 150);
    });
  }
  function stickerCheck() {
    var R = stkRound();
    if (!R) {   // not running: explain and start
      var n = stkBoxes().length;
      modal('<h3 class="formtitle">🔎 Sticker check</h3><p>Walk the racks with the camera open and <b>scan every box you see</b>. Each scan = that box has its sticker.</p>' +
        '<p>When you tap <b>Finish</b>, every box you <b>did not scan</b> (' + n + ' boxes to check) is flagged <span class="nostk">NO STICKER</span> and goes into <b>Print them</b>.</p>' +
        '<p class="hint">You can stop and continue later. A box whose label can\'t be read: type its code, or tap ✅ Has it in the list.</p>' +
        '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big go" data-x="stay" id="stkStart">▶ Start the check</button></div>');
      $('stkStart').onclick = function () { save('inv.stkRound', { start: today(), at: new Date().toISOString() }); renderLabelBanner(); stickerCheck(); };
      return;
    }
    var log = [];
    var list = function () {
      var miss = stkNotScanned(), tot = stkBoxes().length;
      $('stkCount').innerHTML = '<b>' + (tot - miss.length) + '</b> of ' + tot + ' scanned · <b class="bad">' + miss.length + '</b> not scanned yet';
      $('stkList').innerHTML = miss.length ? miss.slice(0, 250).map(function (k) { var pl = placeOf(k), r = pl && rackOn(mapData(), pl.rack), rows = inBox(k);
        return '<div class="stkrow" data-row="' + esc(k) + '"><span class="nostk">NOT SCANNED</span><b class="mono">' + esc(k) + '</b><small>' + (r ? 'Rack ' + esc(rackNo(r)) + ' · shelf ' + pl.shelf + ' · box ' + pl.slot : 'no rack') + (rows[0] ? ' · ' + esc(P[rows[0].sku].name) : '') + '</small><button type="button" class="pvbtn" data-stky="' + esc(k) + '"><svg class="ic" aria-hidden="true"><use href="#i-check"/></svg> Has it</button></div>'; }).join('') : '<p class="hint">🎉 Every box is scanned.</p>';
      qsa('#stkList [data-stky]').forEach(function (b) { b.onclick = function () { mark(b.dataset.stky, 'tap'); }; });
      if ($('stkPrintAll')) { $('stkPrintAll').innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-labels"/></svg> Print these ' + miss.length + ' labels'; $('stkPrintAll').style.display = miss.length ? '' : 'none'; }
    };
    var mark = function (code, how) {
      var loc = boxFromScan(code);
      if (!loc) { $('stkMsg').innerHTML = '<span class="bad">⚠ "' + esc(String(code).slice(0, 30)) + '" is not a box in the app.</span>'; beep(false); return; }
      if (stkScanned(loc)) { $('stkMsg').innerHTML = '✔ <b>' + esc(loc) + '</b> was already scanned.'; return; }
      beep(true); log.unshift(loc);
      $('stkMsg').innerHTML = '✅ <b>' + esc(loc) + '</b> has its sticker.';
      $('stkLog').innerHTML = log.slice(0, 10).map(function (x) { return '<span class="y">✅ ' + esc(x) + '</span>'; }).join('');
      (BOXES[loc] || []).forEach(function (r) { r.label_printed = today(); });   // counts at once; the server is told below
      var row = document.querySelector('#stkList [data-row="' + loc + '"]'); if (row) row.remove(); list();
      api('markPrinted', { locs: [loc] }).then(function () { var ns = noStickLocal(); if (ns[loc]) { delete ns[loc]; save('inv.noSticker', ns); } renderLabelBanner(); })
        .catch(function (e) { (BOXES[loc] || []).forEach(function (r) { r.label_printed = ''; }); list(); $('stkMsg').innerHTML = '<span class="bad">' + esc(loc) + ' not saved: ' + esc(e.business ? e.message : 'no connection') + '. Scan it again.</span>'; });
    };
    modal('<h3 class="formtitle">🔎 Sticker check <small class="stkdate">started ' + esc(R.start) + '</small></h3>' +
      '<p class="hint" id="stkCount"></p>' +
      '<div class="stkcam" id="stkCam"></div>' +
      '<div class="stkcambtns"><button type="button" class="big go" id="stkCamGo"><svg class="ic" aria-hidden="true"><use href="#i-scan"/></svg> Open the scanner</button></div>' +
      '<div class="scanrow"><input id="stkQ" class="scan" placeholder="Or type a box code, then Enter" autocomplete="off" autocapitalize="characters"></div>' +
      '<p class="hint" id="stkMsg">Scan the QR on each box. The camera stays open: just move to the next box.</p><div class="stklog" id="stkLog"></div>' +
      '<div class="stkhead"><label class="lbl">Not scanned yet · rack by rack</label><button type="button" class="pvbtn go" id="stkPrintAll"><svg class="ic" aria-hidden="true"><use href="#i-labels"/></svg> Print these labels</button></div><div class="stklist" id="stkList"></div>' +
      '<div class="btns three"><button type="button" class="big" data-x="close">Close (continue later)</button><button type="button" class="big bad" data-x="stay" id="stkFinish">🏁 Finish the check</button><button type="button" class="big" data-x="stay" id="stkCancel">✕ Cancel the check</button></div>');
    list();
    var camOn = function () {
      $('stkCamGo').textContent = '■ Stop the scanner'; $('stkCam').classList.add('on');
      stkStop = contScan($('stkCam'), function (t) { mark(t, 'scan'); }, function (msg) { $('stkMsg').innerHTML = '<span class="bad">' + esc(msg) + '</span>'; camOff(); });
    };
    var camOff = function () { if (stkStop) { stkStop(); stkStop = null; } if ($('stkCamGo')) $('stkCamGo').innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-scan"/></svg> Open the scanner'; if ($('stkCam')) $('stkCam').classList.remove('on'); };
    $('stkCamGo').onclick = function () { if (stkStop) camOff(); else camOn(); };
    $('stkPrintAll').onclick = function () { camOff(); printBoxLabels(stkNotScanned(), function () { if (stkRound()) stickerCheck(); }); };
    $('stkQ').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); mark(this.value, 'type'); this.value = ''; } });
    $('stkCancel').onclick = function (ev, ok) {
      if (!ok) return ask('Cancel this sticker check? Nothing gets flagged. Boxes you scanned stay marked as having a sticker.', 'Cancel the check', function () { $('stkCancel').onclick(null, true); });
      camOff(); stkEnd(); closeModal(); renderLabelBanner(); renderAll(); toast('Sticker check cancelled', 'good');
    };
    $('stkFinish').onclick = function (ev, ok) {
      var miss = stkNotScanned();
      if (!miss.length) { camOff(); stkEnd(); closeModal(); renderLabelBanner(); renderAll(); return toast('🎉 Every box has its sticker. Check finished.', 'good'); }
      if (!ok) return ask(miss.length + ' boxes were not scanned. Flag them all as NO STICKER (to print their labels)?', 'Flag them', function () { $('stkFinish').onclick(null, true); });
      camOff(); var btn = $('stkFinish'), i = 0, local = false; btn.disabled = true;
      var next = function () {
        if (i >= miss.length) {
          stkEnd(); closeModal(); renderLabelBanner(); renderAll();
          doneBanner('🏁 Sticker check finished', miss.length + ' boxes flagged NO STICKER. Tap 🖨 Print them on the Parts tab.' + (local ? ' (Saved on this device: deploy the new backend to share it.)' : ''));
          return;
        }
        var chunk = miss.slice(i, i + 400); i += chunk.length; btn.textContent = 'Flagging ' + i + ' of ' + miss.length + '…';
        api('markNoSticker', { locs: chunk }).catch(function (e) { if (!(e.business && /Unknown request/.test(e.message || ''))) throw e; var ns = noStickLocal(); chunk.forEach(function (k) { ns[k] = today(); }); save('inv.noSticker', ns); local = true; })
          .then(function () { chunk.forEach(function (k) { (BOXES[k] || []).forEach(function (r) { r.label_printed = ''; }); }); next(); })
          .catch(function (e) { btn.disabled = false; btn.textContent = '🏁 Finish the check'; toast(e.business ? e.message : 'Needs a connection. Try again.', 'bad'); });
      };
      next();
    };
  }
  var lastTot = {}, chgAt = {};   // stock shown last time on each part card: a changed number pulses for 2.5 s (still visible after its window closes)
  function bumped(sku, v) { if (lastTot[sku] != null && lastTot[sku] !== v) chgAt[sku] = Date.now(); lastTot[sku] = v; return Date.now() - (chgAt[sku] || 0) < 2500; }
  function renderTake() {
    renderSupSum();
    renderOrderBanner();
    renderLabelBanner();
    var q = $('scanInput').value.trim(), onlyStock = $('inStockOnly').checked, hidOut = 0;
    $('modelCards').innerHTML = MODEL_CARDS.map(function (m) {
      var parts = snap.parts.filter(function (p) { return p.model === m.k; });
      var inStock = parts.filter(function (p) { return stockOf(p.sku).total > 0; }).length;
      return '<button type="button" class="mcard m-' + m.k + (gridModel === m.k ? ' on' : '') + '" data-model="' + m.k + '"><span class="mband"></span><span class="mt">' + m.t + '</span>' +
        '<span class="ms">' + m.s + '</span><span class="mc">' + parts.length + ' parts · ' + inStock + ' in stock</span></button>';
    }).join('');
    qsa('#modelCards [data-model]').forEach(function (b) { b.onclick = function () { gridModel = gridModel === b.dataset.model ? '' : b.dataset.model; gridLimit = 48; renderTake(); }; });

    renderQuickPicks(q);
    if (booting()) { $('modelCards').innerHTML = '<div class="skel skmc"></div><div class="skel skmc"></div><div class="skel skmc"></div><div class="skel skmc"></div>'; $('partGrid').innerHTML = skelCards(8); $('gridCount').textContent = ''; $('gridMore').classList.add('hidden'); return; }
    var up = q.toUpperCase();
    var list = matchParts(q).filter(function (p) { return (!gridModel || fitsModel(p, gridModel)) && (!onlyStock || stockOf(p.sku).total > 0); });
    list.sort(function (a, b) {
      var ea = a.sku === up || a.ns_sku === q, eb = b.sku === up || b.ns_sku === q;
      return (eb - ea) || (stockOf(b.sku).total > 0) - (stockOf(a.sku).total > 0) || a.name.localeCompare(b.name);
    });
    var m = MODEL_CARDS.filter(function (x) { return x.k === gridModel; })[0];
    $('gridTitle').textContent = (m ? m.t + ' parts' : 'All parts') + (q ? ' matching "' + q + '"' : '');
    $('gridCount').textContent = list.length;
    $('partGrid').innerHTML = list.length ? list.slice(0, gridLimit).map(function (p) {
      var st = stockOf(p.sku);
      return '<button type="button" class="pc" data-sku="' + esc(p.sku) + '">' +
        (p.photo_id ? '<span class="pc-ph" data-photo="' + esc(p.photo_id) + '"><i>No photo yet</i></span>' : '<span class="pc-ph none"><i>No photo yet</i></span>') +
        '<span class="pc-b"><span class="pc-code">' + esc(codeOf(p)) + '</span><span class="pc-n">' + esc(p.name) + '</span>' +
        '<span class="pc-m"><i class="dot sw-' + esc(p.model) + '"></i>' + esc(MODEL_TAG[p.model] || p.model) + '</span>' +
        '<span class="pc-pw">' + [price(p) == null ? '' : '€ ' + price(p).toFixed(2), num(p.weight_g) > 0 ? esc(p.weight_g) + ' g' : ''].filter(Boolean).join(' · ') + '</span>' +
        '<span class="pc-s' + (st.total > 0 ? (st.low ? ' low' : ' ok') : '') + '">' + (st.total > 0 ? '<b' + (bumped(p.sku, st.total) ? ' class="bump"' : '') + '>' + st.total + '</b> in ' + esc(st.locs.length === 1 ? st.locs[0].loc : st.locs.length + ' boxes') : 'Not in stock') + '</span></span></button>';
    }).join('') : (onlyStock && (hidOut = matchParts(q).filter(function (p) { return !gridModel || fitsModel(p, gridModel); }).length) ?
      '<p class="hint">' + hidOut + ' part' + (hidOut === 1 ? '' : 's') + ' match' + (hidOut === 1 ? 'es' : '') + ' but ' + (hidOut === 1 ? 'is' : 'are') + ' not in stock. <button type="button" class="pvbtn" id="showOut">Show ' + (hidOut === 1 ? 'it' : 'them') + '</button></p>' :
      '<p class="hint empty">No parts found. Check the SKU, or try part of the name.</p>');
    if ($('showOut')) $('showOut').onclick = function () { $('inStockOnly').checked = false; renderTake(); };
    $('gridMore').classList.toggle('hidden', list.length <= gridLimit);
    $('gridMore').textContent = 'Show more (' + (list.length - gridLimit) + ' more)';
    qsa('#partGrid .pc').forEach(function (b) { b.onclick = function () { openPart(b.dataset.sku); }; });
    setTimeout(fillPhotos, 0);   // photos of the cards just drawn (also after a model tap or a search)
    renderRecent();
  }
  $('scanInput').addEventListener('input', function () { gridLimit = 48; renderTake(); });
  /** Supervisor's 4 cards on top of Parts: what needs doing, each one opens its screen. */
  function renderSupSum() {
    var box = $('supSum'); if (!isSup() || booting() || !snap.parts.length) { box.innerHTML = ''; return; }
    var c = [['alert', toOrder().length, 'to order', 'ord', toOrder().length ? 'bad' : ''], ['ship', incList().filter(function (x) { return !x.got; }).length, 'invoices coming', 'ship', ''],
      ['tag', needLabel().length, 'need a sticker', 'labels', needLabel().length ? 'warn' : ''], ['count', dueRounds().length, 'counts due', 'count', dueRounds().length ? 'warn' : '']];
    box.innerHTML = '<div class="supsum">' + c.map(function (x) { return '<button type="button" class="ss ' + x[4] + '" data-ss="' + x[3] + '">' + ic(x[0]) + '<b>' + x[1] + '</b><span>' + x[2] + '</span></button>'; }).join('') + '</div>';
    qsa('#supSum [data-ss]').forEach(function (b) { b.onclick = function () { if (b.dataset.ss === 'ord') openOrderList(); else { showTab(b.dataset.ss); window.scrollTo(0, 0); } }; });
  }
  /** Under an empty search: the parts opened last on this device, and the parts used most (from the consumption import). */
  function renderQuickPicks(q) {
    var box = $('quickPicks'); if (q) { box.innerHTML = ''; return; }
    var chip = function (p) { return '<button type="button" class="chip qp" data-qp="' + esc(p.sku) + '"><i class="dot sw-' + esc(p.model) + '"></i>' + esc(p.name.length > 28 ? p.name.slice(0, 27) + '…' : p.name) + '</button>'; };
    var recent = load('inv.recentParts', []).map(function (k) { return P[k]; }).filter(Boolean).slice(0, 6);
    var most = snap.parts.filter(function (p) { return num(p.ytd_consumed) > 0; }).sort(function (a, b) { return num(b.ytd_consumed) - num(a.ytd_consumed); }).slice(0, 6);
    box.innerHTML = (recent.length ? '<div class="qprow"><span>🕘 Recent</span>' + recent.map(chip).join('') + '</div>' : '') +
      (most.length ? '<div class="qprow"><span>🔥 Most used</span>' + most.map(chip).join('') + '</div>' : '');
    qsa('#quickPicks [data-qp]').forEach(function (b) { b.onclick = function () { openPart(b.dataset.qp); }; });
  }

  /* ---------------- Search by photo ----------------
   * Runs on this device: an image model (MobileNet) turns every part photo into a "fingerprint"; a new picture is compared
   * with all of them and the closest parts are shown.
   * Fast after the first time: the model is kept on the device (IndexedDB, ~14 MB) and so are the fingerprints
   * (Cache Storage 'stocks-vis-v1'); only new or changed photos are learned.  The matcher gets ready in the background
   * while the camera is open, and on later app starts once it has been used on this device. */
  var VIS_CACHE = 'stocks-vis-v1', VIS_IDB = 'indexeddb://stocks-mobilenet-v2', visModel = null, visLoading = null;
  var visIndex = {}, visIndexLoaded = null, visBuilding = null;   // visIndex: photo id -> {tag, v: Float32Array}
  function visLoad() {
    if (visModel) return Promise.resolve(visModel);
    if (visLoading) return visLoading;
    var fromHub = false;
    return (visLoading = loadScript('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js')
      .then(function () { return loadScript('https://cdn.jsdelivr.net/npm/@tensorflow-models/mobilenet@2.1.1/dist/mobilenet.min.js'); })
      .then(function () {   // the copy kept on this device first (0.1 s), else download it once (~14 MB) and keep it
        return window.mobilenet.load({ version: 2, alpha: 1.0, modelUrl: VIS_IDB, inputRange: [0, 1] })
          .catch(function () { fromHub = true; return window.mobilenet.load({ version: 2, alpha: 1.0 }); });
      })
      .then(function (m) {
        visModel = m;
        if (fromHub) m.model.save(VIS_IDB).catch(function () {});
        var c = document.createElement('canvas'); c.width = c.height = 224; m.infer(c, true).dispose();   // warm up (first run is slow)
        try { localStorage.setItem('inv.visUsed', '1'); } catch (e) {}
        return m;
      }, function (e) { visLoading = null; throw e; }));
  }
  function imgOf(src) {
    return new Promise(function (ok, bad) { var i = new Image(); i.onload = function () { ok(i); }; i.onerror = function () { bad(new Error('Not a picture')); }; i.src = src; });
  }
  /** Square 224 px canvas of the picture: whole picture (padded white) or a centre crop (frac < 1). */
  function visCanvas(img, frac) {
    var c = document.createElement('canvas'); c.width = c.height = 224; var g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 224, 224);
    var w = img.naturalWidth || img.videoWidth || img.width, h = img.naturalHeight || img.videoHeight || img.height;
    if (frac >= 1) { var s = 224 / Math.max(w, h); g.drawImage(img, (224 - w * s) / 2, (224 - h * s) / 2, w * s, h * s); }
    else { var side = Math.min(w, h) * frac; g.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 224, 224); }
    return c;
  }
  function visVec(img, frac) {
    var t = visModel.infer(visCanvas(img, frac), true), d = t.dataSync(), v = new Float32Array(d.length), n = 0, i;
    t.dispose();
    for (i = 0; i < d.length; i++) n += d[i] * d[i];
    n = Math.sqrt(n) || 1; for (i = 0; i < d.length; i++) v[i] = d[i] / n;
    return v;
  }
  function visKey(id) { return new URL('__vis/' + encodeURIComponent(id), location.href).href; }
  function visCacheOk() { return window.caches && /^https?:/.test(location.protocol); }
  /** Which copy of a photo a fingerprint belongs to (changes when the photo is replaced). */
  function visTag(id) { return String(load('inv.photoVer', {})[id] || ''); }
  /** All saved fingerprints, read in one go. */
  function visReadAll() {
    if (visIndexLoaded) return visIndexLoaded;
    if (!visCacheOk()) return (visIndexLoaded = Promise.resolve());
    return (visIndexLoaded = caches.open(VIS_CACHE).then(function (c) {
      return c.keys().then(function (ks) {
        return Promise.all(ks.map(function (k) {
          return c.match(k).then(function (r) {
            var id = decodeURIComponent(k.url.split('/__vis/')[1] || ''), tag = r.headers.get('X-Tag');
            return r.arrayBuffer().then(function (b) { if (id && tag != null) visIndex[id] = { tag: tag, v: new Float32Array(b) }; });
          });
        }));
      });
    }).catch(function () {}));
  }
  function visPut(id, tag, v) {
    visIndex[id] = { tag: tag, v: v };
    if (visCacheOk()) caches.open(VIS_CACHE).then(function (c) { return c.put(visKey(id), new Response(v.buffer.slice(0), { headers: { 'X-Tag': tag } })); }).catch(function () {});
  }
  function visList() {
    var list = [];
    (snap.parts || []).forEach(function (p) { if (P[p.sku]) photosOf(p).forEach(function (id) { list.push({ sku: p.sku, id: id }); }); });
    return list;
  }
  /** Learns the part photos that have no fingerprint yet.  progress(done, total) after each one. */
  function visBuild(progress) {
    if (visBuilding) { if (progress) visBuilding.listeners.push(progress); return visBuilding.run; }
    var listeners = progress ? [progress] : [];
    var run = Promise.all([visLoad(), visReadAll()]).then(function () {
      var todo = visList().filter(function (it) { var x = visIndex[it.id]; return !x || x.tag !== visTag(it.id); });
      if (!todo.length) return;
      if (todo.length > 5 && mode() !== 'DEMO') syncPhotos(true);   // many to learn: download the photos in bulk (40 per request), not one by one
      var i = 0;
      var step = function () {
        if (i >= todo.length) return;
        var it = todo[i++];
        return getPhoto(it.id).then(function (d) {
          if (!d) return;
          return imgOf(d).then(function (img) { visPut(it.id, visTag(it.id), visVec(img, 1)); });
        }).catch(function () {}).then(function () {
          listeners.forEach(function (f) { f(i, todo.length); });
          return i % 6 === 0 ? new Promise(function (ok) { setTimeout(ok, 0); }) : null;   // let the screen breathe
        }).then(step);
      };
      return step();
    });
    visBuilding = { run: run, listeners: listeners };
    return run.then(function () { visBuilding = null; }, function (e) { visBuilding = null; throw e; });
  }
  function visDot(a, b) { var s = 0, n = Math.min(a.length, b.length); for (var i = 0; i < n; i++) s += a[i] * b[i]; return s; }
  /** The closest parts for the query fingerprints q, from everything learned so far. */
  function visRank(q) {
    var best = {};
    visList().forEach(function (it) {
      var x = visIndex[it.id]; if (!x) return;
      var sc = Math.max(visDot(q[0], x.v), visDot(q[1], x.v));
      if (!(best[it.sku] >= sc)) best[it.sku] = sc;
    });
    return Object.keys(best).sort(function (a, b) { return best[b] - best[a]; }).slice(0, 8).map(function (k) { return { sku: k, s: best[k] }; });
  }
  /** Get ready quietly: on app start (once used on this device) and when the camera opens. */
  function visWarm() {
    if (!signedIn() || (navigator.connection && navigator.connection.saveData)) return;
    visBuild().catch(function () {});
  }
  setTimeout(function () { if (localStorage.getItem('inv.visUsed')) { var go = function () { visWarm(); }; if (window.requestIdleCallback) requestIdleCallback(go, { timeout: 8000 }); else go(); } }, 6000);

  /* The search keeps going when its window is hidden: a small pill at the bottom shows how far it is,
   * turns green when the matches are found, and opens them again with one tap. */
  var picState = null;   // {src, msg, frac, top: [{sku, s}], done, hidden}
  function picShow() {
    var st = picState; if (!st) return;
    st.hidden = false; picPill();
    modal('<h3 class="formtitle">🖼 Search by photo</h3><div class="picq"><img id="picQ" alt=""><div><p class="hint" id="picMsg"></p><div class="picbar"><i id="picBar"></i></div></div></div><div id="picRes" class="ordlist"></div>' +
      '<div class="btns three"><button type="button" class="big" id="picHide">⤵ Hide</button><button type="button" class="big" data-x="close" id="picClose">Close</button><button type="button" class="big ok" data-x="stay" id="picAgain"><svg class="ic" aria-hidden="true"><use href="#i-photo"/></svg> Another</button></div>');
    $('picQ').src = st.src;
    $('picHide').onclick = function () { picHide(); };
    $('picClose').addEventListener('click', function () { if (picState === st) { picState = null; picPill(); } });
    $('picAgain').onclick = function () { picState = null; picPill(); picChoose(); };
    picRender();
  }
  function picHide() {
    if (!picState) return;
    picState.hidden = true; closeModal(); picPill();
    toast(picState.done ? 'Photo search hidden. Tap the green bar to see it.' : 'Searching in the background. Keep working, the bar turns green when it is done.', 'good');
  }
  function picRender() {
    var st = picState; if (!st) return;
    if ($('picMsg')) $('picMsg').textContent = st.msg;
    if ($('picBar')) $('picBar').style.width = Math.round((st.frac || 0) * 100) + '%';
    if ($('picRes') && $('picRes').dataset.key !== (st.top || []).map(function (x) { return x.sku; }).join()) {
      $('picRes').dataset.key = (st.top || []).map(function (x) { return x.sku; }).join();
      $('picRes').innerHTML = (st.top || []).map(function (x, n) {
        var p = P[x.sku]; if (!p) return '';
        var sk = stockOf(x.sku), pct = Math.max(1, Math.min(99, Math.round((x.s - .25) / .6 * 100)));
        return '<button type="button" class="ordrow" data-pick="' + esc(x.sku) + '"><span class="pc-ph" data-photo="' + esc(p.photo_id) + '"></span>' +
          '<span class="ot"><b>' + esc(p.name) + '</b><small class="mono">' + esc(codeOf(p)) + ' · ' + esc(MODEL_TAG[p.model] || p.model) + ' · ' + (sk.total > 0 ? sk.total + ' in stock' : 'none in stock') + '</small></span>' +
          '<span class="oq' + (n === 0 ? ' best' : '') + '">' + pct + '%<small>match</small></span></button>';
      }).join('');
      qsa('#picRes [data-pick]').forEach(function (bt) { bt.onclick = function () { picState = null; picPill(); closeModal(); showTab('take'); openPart(bt.dataset.pick); }; });
      setTimeout(fillPhotos, 0);
    }
    picPill();
  }
  /** The bar at the bottom while the search window is hidden. */
  function picPill() {
    var st = picState, el = $('picPill');
    if (!st || !st.hidden) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('button'); el.type = 'button'; el.id = 'picPill'; document.body.appendChild(el); el.onclick = function () { picShow(); }; }
    el.className = st.done ? 'done' : '';
    el.innerHTML = '<img alt="" src="' + st.src + '"><span>' + (st.done
      ? (st.top && st.top.length ? '<b>✅ Photo search done</b><small>' + esc((P[st.top[0].sku] || {}).name || '') + ' and ' + (st.top.length - 1) + ' more · tap to see</small>' : '<b>Photo search done</b><small>tap to see</small>')
      : '<b>🔎 Searching by photo… ' + Math.round((st.frac || 0) * 100) + '%</b><small>keep working · tap to open</small>') + '</span><i class="x" title="Stop">✕</i>';
    el.querySelector('.x').onclick = function (e) { e.stopPropagation(); picState = null; picPill(); };
  }
  function picSearch(file) {
    if (!file || !/^image\//.test(file.type || 'image/')) return toast('Choose a picture', 'bad');
    picRun(URL.createObjectURL(file));
  }
  function picRun(src) {
    var st = picState = { src: src, msg: 'Getting the picture matcher ready…', frac: 0, top: [], done: false, hidden: false };
    picShow();
    var upd = function (msg, frac) { if (picState !== st) return; if (msg != null) st.msg = msg; if (frac != null) st.frac = frac; picRender(); };
    var q;
    var rank = function () { if (picState === st && q) st.top = visRank(q); };
    Promise.all([visLoad(), visReadAll()]).then(function () {
      upd('Looking at your picture…', .1);
      return imgOf(src);
    }).then(function (img) {
      q = [visVec(img, 1), visVec(img, .7)];   // whole picture and the middle (the part is usually in the middle)
      rank(); upd(null, null);                 // at once, from the photos already learned
      return visBuild(function (d, n) { if (d % 20 === 0) rank(); upd('Learning new part photos ' + d + ' of ' + n + ' (only once)…', d / n); });
    }).then(function () {
      if (picState !== st) return;
      rank(); st.done = true;
      upd(st.top.length ? 'Closest parts first. Tap the right one.' : 'No part photos yet. Add photos to parts first (Setup → Part photos).', 1);
      if (st.hidden) { try { navigator.vibrate && navigator.vibrate([120, 60, 120]); } catch (e) {} beep(true); }
    }).catch(function (e) {
      st.done = true; upd((e && e.message ? e.message + '. ' : '') + 'The first photo search needs internet (to get the matcher).', 0);
    });
  }
  /** Live camera: aim at the part, tap the round button. */
  var picStream = null;
  function picStop() { if (picStream) { picStream.getTracks().forEach(function (t) { t.stop(); }); picStream = null; } }
  var picShot = null;   // what to do with the snapped picture (null: search by photo)
  function picCamera(onShot, title) {
    picShot = typeof onShot === 'function' ? onShot : null;
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { $('picCap').value = ''; return $('picCap').click(); }   // phone's own camera app
    if (!picShot) visWarm();   // get the matcher ready while aiming
    modal('<h3 class="formtitle">' + esc(title || '📸 Snap the part') + '</h3><div id="picCamBox"><video id="picVid" playsinline muted autoplay></video><div class="picaim"></div></div>' +
      '<p class="hint" id="picCamHint">Part in the middle, plain background, good light.</p>' +
      '<div class="piccam"><button type="button" class="pvbtn" id="picGal"><svg class="ic" aria-hidden="true"><use href="#i-photo"/></svg> Gallery</button><button type="button" class="picsnap" id="picSnap" aria-label="Take the photo"></button><button type="button" class="pvbtn" data-x="close">✕ Close</button></div>');
    var closeIt = function () { picStop(); };
    $('modal').addEventListener('click', function h(e) { if (e.target.dataset && e.target.dataset.x === 'close') { closeIt(); $('modal').removeEventListener('click', h); } });
    $('picGal').onclick = function () { picStop(); if (picShot) { closeModal(); $('regFile').value = ''; return $('regFile').click(); } $('picFile').value = ''; $('picFile').click(); };
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false }).then(function (st) {
      picStream = st; var v = $('picVid'); if (!v) return picStop(); v.srcObject = st; return v.play();
    }).catch(function (e) {
      picStop();
      if ($('picCamHint')) $('picCamHint').textContent = e && e.name === 'NotAllowedError' ? 'Camera permission was refused. Allow it in the settings, or use 🖼 Gallery.' : 'Camera not available here. Use 🖼 Gallery.';
    });
    $('picSnap').onclick = function () {
      var v = $('picVid'); if (!v || !v.videoWidth) return toast('Camera is not ready yet', 'bad');
      var c = document.createElement('canvas'), s = Math.min(1, 960 / Math.max(v.videoWidth, v.videoHeight));
      c.width = Math.round(v.videoWidth * s); c.height = Math.round(v.videoHeight * s); c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      picStop(); var shot = c.toDataURL('image/jpeg', .85); if (picShot) { var f = picShot; picShot = null; return f(shot); } picRun(shot);
    };
  }
  /** Two ways: snap it live, or a picture from the gallery / a folder. */
  function picChoose() {
    visWarm();
    modal('<h3 class="formtitle">🖼 Search by photo</h3><p class="hint">Find a part from a picture, no name or SKU needed.</p>' +
      '<div class="picways"><button type="button" class="picway" id="pwCam"><span>📸</span><b>Snap the part</b><small>live camera</small></button>' +
      '<button type="button" class="picway" id="pwGal"><span>🖼</span><b>Gallery or folder</b><small>a picture you already have</small></button></div>' +
      '<p class="hint">On a computer you can also paste a picture (Ctrl+V) or drop it on the search bar.</p>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button></div>');
    $('pwCam').onclick = function () { picCamera(); };
    $('pwGal').onclick = function () { $('picFile').value = ''; $('picFile').click(); };
  }
  $('picSearch').onclick = picChoose;
  $('picFile').onchange = function () { if (this.files[0]) picSearch(this.files[0]); };
  $('picCap').onchange = function () {
    var f = this.files[0]; if (!f) return;
    if (picShot) { var cb = picShot; picShot = null; var r = new FileReader(); r.onload = function () { cb(r.result); }; r.readAsDataURL(f); return; }
    picSearch(f);
  };
  // a picture pasted (Ctrl+V) or dropped on the search box searches by photo too
  $('scanInput').addEventListener('paste', function (e) {
    var f = [].slice.call((e.clipboardData || {}).files || []).filter(function (x) { return /^image\//.test(x.type); })[0];
    if (f) { e.preventDefault(); picSearch(f); }
  });
  qsa('#tab-take .findbar').forEach(function (fb) {
    fb.addEventListener('dragover', function (e) { e.preventDefault(); fb.classList.add('drop'); });
    fb.addEventListener('dragleave', function () { fb.classList.remove('drop'); });
    fb.addEventListener('drop', function (e) { fb.classList.remove('drop'); var f = [].slice.call(e.dataTransfer.files || []).filter(function (x) { return /^image\//.test(x.type); })[0]; if (f) { e.preventDefault(); picSearch(f); } });
  });

  $('inStockOnly').addEventListener('change', function () { gridLimit = 48; renderTake(); });
  $('gridMore').onclick = function () { gridLimit += 48; renderTake(); };

  function renderRecent() {
    var mine = queue.slice(-25).reverse();
    $('todayN').textContent = mine.length || '';
    $('recent').innerHTML = mine.length ? mine.map(function (q) {
      var st = { wait: ['wait', 'Waiting'], sent: ['sent', 'Saved'], err: ['err', 'Failed'], held: ['wait', 'Check'] }[q.status] || ['', q.status];
      var sku = q.p.sku || (L[q.p.loc] || {}).sku;
      return '<div class="item"><span class="swatch sw-' + esc((P[sku] || {}).model || 'UNI') + '"></span><div class="grow"><div class="t1">' + esc(q.label) + '</div>' +
        '<div class="t2">' + esc(q.ts.slice(11, 16)) + ' · ' + esc(q.p.loc || '') + (q.p.to_loc ? ' → ' + esc(q.p.to_loc) : '') + (q.p.vehicle ? ' · ' + esc(q.p.vehicle) : '') + (q.by ? ' · ' + esc(q.by) : '') + (q.err ? ' · ' + esc(q.err) : '') + '</div></div>' +
        '<span class="pill ' + st[0] + '">' + st[1] + '</span></div>';
    }).join('') : '<p class="hint empty">Nothing yet today.</p>';
  }

  /** A box with one part: go straight on.  A box with several parts: show what is inside and let the user tap one. */
  /** Supervisor: take pieces off a box because of a mistake (wrong entry, double add).  Not counted as used:
   *  saved as a count correction (a supervisor count that is approved at once), so it shows in History as ADJUST. */
  function askRemove(sku, box) {
    var p = P[sku], locs = (BY[sku] || []).slice();
    if (!locs.length) return toast('This part is not in any box', 'bad');
    var cur = locs.filter(function (l) { return l.loc === box; })[0] || locs[0];
    var draw = function () {
      modal('<h3 class="formtitle">✏ Fix quantity</h3><p class="hint"><b>' + esc(p.name) + '</b> · ' + esc(codeOf(p)) + '<br>Typed too many or too few? Enter the <b>right</b> number. It is <b>not</b> counted as used or damaged; History shows it as a correction by you.</p>' +
        '<label class="lbl">From which box?</label><div class="chips">' + locs.map(function (l) { return '<button type="button" class="chip' + (l === cur ? ' on' : '') + '" data-rmb="' + esc(l.loc) + '">' + esc(l.loc) + ' · ' + num(l.qty) + '</button>'; }).join('') + '</div>' +
        '<label class="lbl">Right quantity in ' + esc(cur.loc) + '</label><div class="stepper"><button type="button" data-step="-1">−</button><input id="rmQty" type="number" inputmode="numeric" min="0" value="' + num(cur.qty) + '"><button type="button" data-step="1">+</button></div>' +
        '<p class="hint" id="rmAfter"></p>' +
        '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="rmGo">Save</button></div>');
      var upd = function () { var t = Math.max(0, Math.round(num($('rmQty').value))), d = t - num(cur.qty); $('rmAfter').textContent = cur.loc + ': ' + num(cur.qty) + ' → ' + t + (d ? ' (' + (d > 0 ? '+' : '') + d + ')' : ' (no change)'); };
      $('rmQty').addEventListener('input', upd); qsa('#modalBody .stepper button').forEach(function (b) { b.addEventListener('click', function () { setTimeout(upd, 0); }); }); upd();
      qsa('#modalBody [data-rmb]').forEach(function (b) { b.onclick = function () { cur = locs.filter(function (l) { return l.loc === b.dataset.rmb; })[0]; draw(); }; });
      $('rmGo').onclick = function () {
        var have = num(cur.qty), target = Math.round(num($('rmQty').value)), id = 'RM' + uid();
        if ($('rmQty').value === '' || target < 0) return toast('Enter the right quantity', 'bad');
        if (target === have) return toast('Same as now, nothing to change', 'bad');
        // instant: the new number shows now; the two server steps (count, then accept it) are sent in order in the background
        var fix = { loc: cur.loc, sku: sku, qty: String(target), was: String(have) };
        enqueue('count', { id: id, loc: cur.loc, sku: sku, counted: target, attempt: 2, counter: 'Quantity fixed (' + cfg.user + ')', _setQty: fix }, '✏ ' + p.name + ' ' + cur.loc + ' ' + have + ' → ' + target);
        enqueue('resolveCount', { id: id, accept: true, counted: target, device: cfg.device, _setQty: fix }, '✏ ' + cur.loc + ' fixed');
        closeModal(); if (sel && sel.sku === sku) renderPart();
        toast(cur.loc + ' fixed: ' + have + ' → ' + target + '. Logged as a correction, not as used.', 'good');
      };
    };
    draw();
  }
  /** Supervisor: delete a part from the catalogue.  Only when it has no stock; its empty lines in boxes go too (the boxes stay). */
  function askDeletePart(sku) {
    var p = P[sku]; if (!p) return;
    var locs = (BY[sku] || []), pcs = locs.reduce(function (a, l) { return a + num(l.qty); }, 0);
    if (pcs !== 0) return modal('<h3 class="formtitle">🗑 Cannot delete yet</h3><p><b>' + esc(p.name) + '</b> still has <b>' + pcs + ' pcs</b> in stock (' + esc(locs.filter(function (l) { return num(l.qty); }).map(function (l) { return l.loc + ': ' + num(l.qty); }).join(', ')) + ').</p><p class="hint">Move the pieces to the right part or fix the quantity to 0 first. A part with stock is never deleted.</p><div class="btns"><button type="button" class="big" data-x="close">OK</button></div>');
    modal('<h3 class="formtitle">🗑 Delete part?</h3><p><b>' + esc(p.name) + '</b> · ' + esc(codeOf(p)) + ' · ' + esc(MODEL_TAG[p.model] || p.model) + '</p>' +
      '<div class="warn">It is removed from the parts list. ' + (locs.length ? 'Its empty line' + (locs.length > 1 ? 's' : '') + ' in ' + esc(locs.map(function (l) { return l.loc; }).join(', ')) + ' go' + (locs.length > 1 ? '' : 'es') + ' too; the box' + (locs.length > 1 ? 'es stay' : ' stays') + ' with ' + (locs.length > 1 ? 'their' : 'its') + ' other parts. ' : '') + 'History keeps its old movements. This cannot be undone.</div>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big bad" data-x="stay" id="dpGo"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Delete part</button></div>');
    var armed = false;
    $('dpGo').onclick = function () {
      if (!armed) { armed = true; this.textContent = 'Tap again to delete'; return; }
      this.disabled = true;
      api('deletePart', { sku: sku }).then(function () { closeModal(); sel = null; toast(p.name + ' deleted', 'good'); return refresh(); })
        .catch(function (e) { $('dpGo').disabled = false; toast(/Unknown request/.test(e.message || '') ? 'The server needs the new backend (Core.gs, New version) first.' : (e.business ? e.message : 'Needs a connection. Try again.'), 'bad'); });
    };
  }
  /** Supervisor: change a part's name and the SKU people see (the NetSuite code).  The hidden app code (p.sku) stays,
   *  so boxes, history and labels keep pointing at the same part. */
  function askEditPart(sku) {
    var p = P[sku]; if (!p) return;
    modal('<h3 class="formtitle">✏ Edit part</h3><p class="hint">Model ' + esc(MODEL_TAG[p.model] || p.model) + ' · app code <span class="mono">' + esc(p.sku) + '</span> (stays the same)</p>' +
      '<label class="lbl" for="epName">Name</label><input id="epName" type="text" value="' + esc(p.name) + '">' +
      '<label class="lbl" for="epNs">SKU (NetSuite code)</label><input id="epNs" type="text" class="mono" value="' + esc(p.ns_sku || '') + '" placeholder="e.g. 4001234">' +
      '<p class="hint">Old labels still scan. Reprint the labels if you want the new name or SKU on them.</p>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="epGo">Save</button></div>');
    $('epGo').onclick = function () {
      var name = $('epName').value.trim(), ns = $('epNs').value.trim().toUpperCase();
      if (!name) return toast('Enter the part name', 'bad');
      if (name === p.name && ns === (p.ns_sku || '')) return toast('Nothing changed', 'bad');
      var dup = ns && Object.keys(P).filter(function (k) { return k !== sku && String(P[k].ns_sku || '').toUpperCase() === ns; })[0];
      if (dup) return toast('SKU ' + ns + ' is already used by ' + P[dup].name, 'bad');
      $('epGo').disabled = true;
      api('savePart', { sku: sku, name: name, ns_sku: ns }).then(function () {
        p.name = name; p.ns_sku = ns; closeModal(); renderAll(); if (sel && sel.sku === sku) renderPart();
        toast('Saved: ' + name + (ns ? ' · ' + ns : ''), 'good'); return refresh();
      }).catch(function (e) { $('epGo').disabled = false; toast(e.business ? e.message : 'Saving needs a connection. Try again.', 'bad'); });
    };
  }
  /** Move: the whole box to a new place, or some pieces into another box. */
  function askMove(loc, after) {
    loc = normLoc_(loc);
    modal('<h3 class="formtitle">⇄ Move ' + esc(loc) + '</h3>' +
      '<div class="btns" style="flex-direction:column"><button type="button" class="big ok" data-x="stay" id="mvWhole"><svg class="ic" aria-hidden="true"><use href="#i-pin"/></svg> Move the whole box<br><small>to another rack, shelf or spot (a taken spot swaps the two boxes)</small></button>' +
      '<button type="button" class="big" data-x="stay" id="mvSome">⇄ Move some parts to another box<br><small>for example take 5 pieces and put them in another box</small></button>' +
      '<button type="button" class="big" data-x="close">Cancel</button></div>');
    $('mvWhole').onclick = function () { askPlace(loc, after); };
    $('mvSome').onclick = function () { askMoveParts(loc, after); };
  }
  function askMoveParts(loc, after) {
    loc = normLoc_(loc);
    var rows = inBox(loc).filter(function (r) { return num(r.qty) > 0; });
    if (!rows.length) return toast(loc + ' is empty, nothing to move', 'bad');
    var cur = rows[0], to = '';
    var draw = function () {
      var p = P[cur.sku], have = num(cur.qty);
      var others = (BY[cur.sku] || []).filter(function (l) { return l.loc !== loc; });
      modal('<h3 class="formtitle">⇄ Move parts out of ' + esc(loc) + '</h3>' +
        (rows.length > 1 ? '<label class="lbl">Which part?</label><div class="chips">' + rows.map(function (r) { return '<button type="button" class="chip' + (r === cur ? ' on' : '') + '" data-mpp="' + esc(r.sku) + '">' + esc(P[r.sku].name) + ' · ' + num(r.qty) + '</button>'; }).join('') + '</div>'
          : '<p class="hint"><b>' + esc(p.name) + '</b> · ' + esc(codeOf(p)) + ' · ' + have + ' pcs in it</p>') +
        '<label class="lbl">How many?</label><div class="stepper"><button type="button" data-step="-1">−</button><input id="mpQty" type="number" inputmode="numeric" min="1" max="' + have + '" value="' + Math.min(5, have) + '"><button type="button" data-step="1">+</button></div>' +
        '<p class="hint"><button type="button" class="pvbtn" id="mpAll">All ' + have + '</button></p>' +
        '<label class="lbl" for="mpTo">To which box? (type or scan its code)</label><input id="mpTo" class="mono" type="text" autocapitalize="characters" list="mpList" placeholder="e.g. ' + (isTote_(loc) ? 'C1-B012' : 'C1-B012') + '" value="' + esc(to) + '">' +
        '<datalist id="mpList">' + Object.keys(BOXES).filter(function (k) { return k !== loc; }).map(function (k) { return '<option value="' + esc(k) + '">'; }).join('') + '</datalist>' +
        (others.length ? '<p class="hint">Boxes that already have this part:</p><div class="chips">' + others.map(function (l) { return '<button type="button" class="chip" data-mpt="' + esc(l.loc) + '">' + esc(l.loc) + ' · ' + num(l.qty) + '</button>'; }).join('') + '</div>' : '') +
        '<p class="hint" id="mpAfter"></p>' +
        '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="mpGo">Move</button></div>');
      var upd = function () {
        var n = Math.round(num($('mpQty').value)), t = normLoc_($('mpTo').value || '');
        $('mpAfter').textContent = loc + ': ' + have + ' → ' + Math.max(0, have - n) + (t ? ' · ' + t + ': ' + num((lk(t, cur.sku) || {}).qty) + ' → ' + (num((lk(t, cur.sku) || {}).qty) + n) + (BOXES[t] ? '' : ' (new box)') : '');
      };
      $('mpQty').addEventListener('input', upd); $('mpTo').addEventListener('input', function () { to = $('mpTo').value; upd(); });
      qsa('#modalBody .stepper button').forEach(function (b) { b.addEventListener('click', function () { setTimeout(upd, 0); }); });
      $('mpAll').onclick = function () { $('mpQty').value = have; upd(); };
      qsa('#modalBody [data-mpp]').forEach(function (b) { b.onclick = function () { cur = rows.filter(function (r) { return r.sku === b.dataset.mpp; })[0]; draw(); }; });
      qsa('#modalBody [data-mpt]').forEach(function (b) { b.onclick = function () { to = b.dataset.mpt; $('mpTo').value = to; upd(); }; });
      upd();
      $('mpGo').onclick = function () {
        var n = Math.round(num($('mpQty').value)), t = normLoc_($('mpTo').value || '');
        if (!signedIn()) return showSignIn();
        if (n < 1) return toast('Enter how many', 'bad');
        if (n > have) return toast(loc + ' only has ' + have, 'bad');
        if (!KIND[kindOf(t)].re.test(t)) { $('mpTo').focus(); return toast('Type the box code, like C1-B012 or C1-T004', 'bad'); }
        if (t === loc) return toast('Choose a different box', 'bad');
        var isNew = !BOXES[t];
        enqueue('moveStock', { id: uid(), type: 'TRANSFER', sku: cur.sku, from: loc, to: t, loc: loc, to_loc: t, qty: n, device: cfg.device }, '⇄ ' + n + ' ' + p.name + ' ' + loc + ' → ' + t);
        closeModal(); renderAll();
        toast('Moved ' + n + ' × ' + p.name + ': ' + loc + ' → ' + t + (isNew ? ' (new box: print its label later in Labels)' : ''), 'good');
        if (isNew && mapData().racks.length) { setTimeout(function () { askPlace(t, after); }, 400); } else if (typeof after === 'function') after();
      };
    };
    draw();
  }
  /** A box was set up as the wrong kind (white box instead of blue bin, or the other way round).
   *  Everything in it moves into a new box of the other kind, in the same place on the rack; the old box is removed. */
  function askChangeKind(loc) {
    loc = normLoc_(loc);
    var from = kindOf(loc), to = from === 'TOTE' ? 'BIN' : 'TOTE', rows = inBox(loc).filter(function (r) { return num(r.qty) > 0; });
    var m0 = /^(A200|C1|OK|UNI|SN1)-[BT]\d+$/.exec(loc), pre = m0 ? m0[1] : ({ NB2: 'A200', NB3: 'C1', OK4: 'OK', UNI: 'UNI', SN1: 'SN1' }[(P[(rows[0] || {}).sku] || {}).model] || 'UNI');
    var letter = to === 'TOTE' ? 'T' : 'B', mx = 0;
    Object.keys(BOXES).forEach(function (k) { var mm = new RegExp('^' + pre + '-' + letter + '(\\d+)$').exec(k); if (mm) mx = Math.max(mx, Number(mm[1])); });
    var code = pre + '-' + letter + ('00' + (mx + 1)).slice(-3), pl = placeOf(loc), place = pl ? pl.rack + '/' + pl.shelf + '/' + pl.slot : '';
    var name = { BIN: 'blue bin', TOTE: 'white box' };
    modal('<h3 class="formtitle">⇄ Make ' + esc(loc) + ' a ' + name[to] + '</h3>' +
      '<p class="hint">' + esc(loc) + ' is a <b>' + name[from] + '</b>. Everything in it moves into a <b>' + name[to] + '</b>' + (place ? ' in the same place (' + esc(placeText(pl)) + ')' : '') + '. Stock stays the same.</p>' +
      '<p class="hint">' + (rows.length ? rows.map(function (r) { return esc(P[r.sku].name) + ' <b>' + num(r.qty) + ' pcs</b>'; }).join(' · ') : '<i>empty</i>') + '</p>' +
      '<label class="lbl" for="ckCode">New ' + name[to] + ' code</label><input id="ckCode" class="mono" type="text" autocapitalize="characters" value="' + esc(code) + '">' +
      '<p class="hint">' + (isSup() ? 'The old ' + name[from] + ' ' + esc(loc) + ' is removed.' : 'The old ' + name[from] + ' stays empty (a supervisor can delete it).') + ' Print the new label in Labels.</p>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="ckGo">⇄ Change it</button></div>');
    $('ckGo').onclick = function (ev, ok) {
      var nc = normLoc_($('ckCode').value);
      if (!KIND[to].re.test(nc)) return toast('A ' + name[to] + ' code looks like ' + KIND[to].eg, 'bad');
      if (nc === loc) return toast('Choose a different code', 'bad');
      if (BOXES[nc] && inBox(nc).length && !ok) return ask(nc + ' already has parts in it. Put these in too?', 'Put them in', function () { $('ckGo').onclick(null, true); });
      rows.forEach(function (r) {
        enqueue('moveStock', { id: uid(), type: 'TRANSFER', sku: r.sku, from: loc, to: nc, loc: loc, to_loc: nc, qty: num(r.qty), device: cfg.device }, '⇄ ' + num(r.qty) + ' ' + P[r.sku].name + ' ' + loc + ' → ' + nc);
      });
      if (place) enqueue('setPlace', { id: uid(), loc: nc, place: place }, '📍 ' + nc + ' → ' + place);
      if (isSup()) { rememberCode(loc); enqueue('deleteBox', { id: uid(), loc: loc, device: cfg.device }, '🗑 ' + loc); }
      closeModal(); sel = null; renderAll();
      toast(loc + ' → ' + name[to] + ' ' + nc + '. Print its label in Labels.', 'good');
      doneBanner('✅ ' + loc + ' is now ' + name[to] + ' ' + nc, rows.length ? rows.map(function (r) { return num(r.qty) + ' pcs ' + P[r.sku].name; }).join(' · ') : '');
    };
  }
  /** Supervisor: delete a box or bin made by mistake.  Tap twice to confirm. */
  function askDeleteBox(loc) {
    loc = normLoc_(loc);
    var rows = inBox(loc), pcs = rows.reduce(function (a, r) { return a + num(r.qty); }, 0);
    modal('<h3 class="formtitle">🗑 Delete box ' + esc(loc) + '?</h3>' +
      '<p class="hint">' + (rows.length ? rows.map(function (r) { return esc(P[r.sku].name) + ' <b>(' + num(r.qty) + ')</b>'; }).join(' · ') : '<i>empty</i>') + '</p>' +
      '<div class="warn">Only for a box made by mistake. The box, its place and its label are removed.' + (pcs ? ' The <b>' + pcs + ' pcs</b> in it are taken off the stock (History shows "Box deleted").' : '') + '<br>Wrong number only? Use <b>✏ Fix quantity</b> instead.</div>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big bad" data-x="stay" id="delGo"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Delete</button></div>');
    var armed = false;
    $('delGo').onclick = function () {
      if (!armed) { armed = true; $('delGo').textContent = 'Tap again to delete ' + loc; return; }
      $('delGo').disabled = true;
      (rememberCode(loc), api('deleteBox', { loc: loc, device: cfg.device })).then(function () {
        closeModal(); sel = null; toast(loc + ' deleted.', 'good'); return refresh();
      }).catch(function (e) {
        $('delGo').disabled = false;
        toast(/Unknown request/.test(e.message || '') ? 'The server needs the new backend files first (paste and deploy).' : (e.business ? e.message : 'Deleting needs a connection. Try again.'), 'bad');
      });
    };
  }
  function chooseInBox(box, cb, filter) {
    var rows = inBox(box).filter(filter || function () { return true; });
    if (!rows.length) return toast('Nothing usable in ' + box, 'bad');
    if (rows.length === 1) return cb(rows[0]);
    modal('<h3 class="formtitle">' + esc(normLoc_(box)) + ' · ' + KIND[kindOf(box)].name + '</h3><p class="hint">' + rows.length + ' parts in this box. Tap one.</p>' +
      '<div class="ordlist">' + rows.map(function (l, i) {
        var pt = P[l.sku];
        return '<button type="button" class="ordrow" data-i="' + i + '"><span class="pc-ph' + (pt.photo_id ? '" data-photo="' + esc(pt.photo_id) + '"' : ' none"') + '></span>' +
          '<span class="ot"><b>' + esc(pt.name) + '</b><small class="mono">' + esc(codeOf(pt)) + ' · ' + esc(MODEL_TAG[pt.model] || pt.model) + '</small></span>' +
          '<span class="oq">' + num(l.qty) + '<small>pcs</small></span></button>';
      }).join('') + '</div><div class="btns"><button type="button" class="big" data-x="close">Close</button></div>');
    qsa('#modalBody .ordrow').forEach(function (b) { b.onclick = function () { closeModal(); cb(rows[num(b.dataset.i)]); }; });
    setTimeout(fillPhotos, 0);
  }
  /** Scan / Enter in the search box: a box label or exact SKU opens the part; otherwise the grid shows matches. */
  function scanTake(code) {
    var r = resolve(code);
    if (r && r.loc) {
      if (!r.rows.length) { beep(false); return toast(r.box + ' is an empty box. Open a part and use Add stock.', 'bad'); }
      beep(true); $('scanInput').value = '';
      return chooseInBox(r.box, function (l) { openPart(l.sku, l.loc); });
    }
    if (r && r.sku) { beep(true); $('scanInput').value = ''; return openPart(r.sku); }
    var hits = matchParts(code);
    if (hits.length === 1) { beep(true); $('scanInput').value = ''; return openPart(hits[0].sku); }
    $('scanInput').value = code; showTab('take');
    if (!hits.length) { beep(false); toast('Not found: ' + code, 'bad'); }
  }

  /* --- part page --- */
  function openPart(sku, box) {
    var rp = load('inv.recentParts', []).filter(function (k) { return k !== sku; }); rp.unshift(sku); save('inv.recentParts', rp.slice(0, 8));   // for the search's "Recent" row
    var st = stockOf(sku);
    sel = { sku: sku, box: box || (st.locs.filter(function (l) { return num(l.qty) > 0; })[0] || st.locs[0] || {}).loc || '', mode: null };
    renderPart();
  }
  function boxChips(st, pick) {
    var list = pick ? st.locs.filter(pick) : st.locs;
    if (!list.length) return '<p class="hint empty">No box with this part yet.</p>';
    return '<div class="boxes">' + list.map(function (l) {
      var mx = Math.max.apply(null, list.map(function (x) { return num(x.qty); }).concat([1]));
      return '<button type="button" class="boxchip' + (l.loc === sel.box ? ' on' : '') + '" data-box="' + esc(l.loc) + '" style="--q:' + Math.round(100 * Math.max(0, num(l.qty)) / mx) + '%">' + (isCarton_(l.loc) && siteOf(l.loc).site === 'AUH' ? '<span class="ktag kc"><i></i>🏭 Abu Dhabi</span>' : kindTag(kindOf(l.loc))) + '<b class="mono">' + esc(l.loc) + '</b><span>' + num(l.qty) + ' pcs</span></button>';
    }).join('') + '</div>';
  }
  function qtyField(v) {
    return '<label class="lbl">How many?</label><div class="stepper"><button type="button" data-step="-1">−</button><input id="fQty" type="number" inputmode="numeric" min="1" value="' + (v || 1) + '"><button type="button" data-step="1">+</button></div>';
  }
  /* Where to put a part: the app makes the label code, so nobody has to think one up.
   * The code says which vehicle it is for and counts up per model: C1-B001, C1-B002 ... (blue bins), C1-T001 ... (white boxes);
   * A200-..., OK-... (OKAI 400C) and UNI-... (shared parts) the same.  Labels are printed later from the Labels tab. */
  /** Highest number ever used per code start (C1-B, A200-T, CT- …), deleted boxes included: server setting boxHigh + this device. */
  function boxHigh() {
    var row = ((snap && snap.settings) || []).filter(function (x) { return x.key === 'boxHigh'; })[0], srv = {};
    try { srv = row ? JSON.parse(row.value) || {} : {}; } catch (e) { srv = {}; }
    var loc = load('inv.boxHigh', {}), out = {};
    Object.keys(srv).concat(Object.keys(loc)).forEach(function (k) { out[k] = Math.max(num(srv[k]), num(loc[k]), out[k] || 0); });
    return out;
  }
  function rememberCode(code) {   // this device remembers deleted codes too (until the backend keeps them)
    var m = /^(.*?)(\d+)$/.exec(normLoc_(code)); if (!m) return;
    var h = load('inv.boxHigh', {}); h[m[1]] = Math.max(num(h[m[1]]), Number(m[2])); save('inv.boxHigh', h);
  }
  function nextCode(kind, model) {
    var pre = (CODE_MODEL[model] || 'UNI') + '-' + (kind === 'TOTE' ? 'T' : 'B'), max = num(boxHigh()[pre]), free = null;
    snap.locations.forEach(function (l) {
      var id = normLoc_(l.loc); if (id.indexOf(pre) !== 0) return;
      var n = Number(id.slice(pre.length)); if (!(n > 0)) return;
      max = Math.max(max, n);
      // an empty box is NOT re-used for a new box: a new box always gets a new number (empty boxes: 🔔 → delete them)
    });
    queue.forEach(function (q) { var to = q.p && normLoc_(q.p.loc || q.p.to || ''); if (to && to.indexOf(pre) === 0) max = Math.max(max, Number(to.slice(pre.length)) || 0); });   // not sent yet
    return normLoc_(pre + ('00' + (max + 1)).slice(-Math.max(3, String(max + 1).length)));
  }
  /** Boxes of this kind and model that already hold other parts: a part can be put in with them (mixed box).
   *  Newest codes first, at most 6. */
  function sharedBoxes(kind, model, mine) {
    var pre = (CODE_MODEL[model] || 'UNI') + '-' + (kind === 'TOTE' ? 'T' : 'B'), have = {};
    (mine || []).forEach(function (l) { have[normLoc_(l.loc)] = 1; });
    return Object.keys(BOXES).filter(function (k) { return k.indexOf(pre) === 0 && !have[k] && inBox(k).length; })
      .sort(function (a, b) { return b.localeCompare(a, undefined, { numeric: true }); }).slice(0, 6)
      .map(function (k) { return { loc: k, n: inBox(k).length }; });
  }
  function boxInput(label, st) {
    var k = sel.kind, sp = k === 'BIN' ? sel.spot || '' : '', kn = sp ? SPOTS[sp].name : KIND[k].name;
    var mine = st.locs.filter(function (l) { return kindOf(l.loc) === k && (!sp || spotOf(l.loc) === sp); });
    var auto = nextCode(k, (P[sel.sku] || {}).model);
    if (!sel.pick || kindOf(sel.pick) !== k) sel.pick = auto;   // new stock goes into a NEW box unless you pick one that already exists
    var chip = function (id, top, sub, cls) {
      return '<button type="button" class="pickbox' + (cls || '') + (id === sel.pick ? ' on' : '') + '" data-pick="' + esc(id) + '"><small>' + top + '</small><b class="mono">' + esc(id) + '</b>' + (sub ? '<span>' + sub + '</span>' : '') + '</button>';
    };
    var h = '<label class="lbl">' + label + '</label><div class="kinds">' + ['BIN', 'TOTE'].map(function (x) {
        return '<button type="button" class="kindbtn ' + KIND[x].cls + (x === k && !sp ? ' on' : '') + '" data-kind="' + x + '"><i></i>' + KIND[x].name + '</button>';
      }).join('') + Object.keys(SPOTS).map(function (x) {
        return '<button type="button" class="kindbtn kspot' + (x === sp ? ' on' : '') + '" data-kind="BIN" data-spot="' + x + '">' + SPOTS[x].icon + ' ' + SPOTS[x].name + '</button>';
      }).join('') + (sel.mode === 'ADD' ? '<button type="button" class="kindbtn kauh" id="addAuh"><svg class="ic" aria-hidden="true"><use href="#i-auh"/></svg> Abu Dhabi</button>' : '') + '</div><div class="picks">';
    if (mine.every(function (l) { return l.loc !== auto; })) h += chip(auto, '＋ New ' + kn.toLowerCase(), sp ? 'next free number · then pick the ' + kn.toLowerCase() + ' spot' : 'next free number · label to print', ' new newbig');
    h += '</div>';
    var shared = sharedBoxes(k, (P[sel.sku] || {}).model, mine).filter(function (b) { return !sp || spotOf(b.loc) === sp; });
    if (mine.length) h += '<label class="lbl picklbl">Or add to a ' + kn.toLowerCase() + ' that already has this part (' + mine.length + ')</label><div class="picks">' +
      mine.map(function (l) { return chip(l.loc, 'Already has it', num(l.qty) + ' pcs' + (inBox(l.loc).length > 1 ? ' · ' + inBox(l.loc).length + ' parts inside' : '')); }).join('') + '</div>';
    if (shared.length) h += '<label class="lbl picklbl">Or share a ' + kn.toLowerCase() + ' with other parts</label><div class="picks">' +
      shared.map(function (b) { return chip(b.loc, 'Shared', b.n + ' part' + (b.n > 1 ? 's' : '') + ' inside', ' shared'); }).join('') + '</div>';
    h += '<details class="more typebox"><summary>Or scan / type a label</summary><div class="scanrow"><input id="boxInput" class="scan" placeholder="e.g. ' + KIND[k].eg + '" value="' + esc(sel.pick) + '" autocomplete="off" autocapitalize="characters"><button type="button" class="cam" data-cam="boxInput" title="Scan box label"><svg class="ic" aria-hidden="true"><use href="#i-scan"/></svg> </button></div></details>';
    return h;
  }
  function vehField(required) {
    return '<label class="lbl" for="vehInput">Scooter / bike ID' + (required ? '' : ' (optional)') + '</label><div class="scanrow"><input id="vehInput" placeholder="Scan the vehicle QR or type it" autocomplete="off" autocapitalize="characters"><button type="button" class="cam" data-cam="vehInput" title="Scan vehicle QR"><svg class="ic" aria-hidden="true"><use href="#i-scan"/></svg> </button></div>';
  }
  function renderPart() {
    var p = P[sel.sku]; if (!p) return;
    var st = stockOf(p.sku), mode = sel.mode, h = '';
    h += '<div class="pd"><div class="pd-top">' +
      '<div class="pd-left">' + (p.photo_id ? '<div class="pd-ph" data-photo="' + esc(p.photo_id) + '"><i>No photo yet</i></div>' : '<div class="pd-ph none"><i>No photo yet</i></div>') +
      (photosOf(p).length > 1 ? '<div class="phstrip">' + photosOf(p).map(function (id, i) { return '<button type="button" class="phth' + (i === 0 ? ' main' : '') + '" data-phid="' + esc(id) + '" data-photo="' + esc(id) + '" title="' + (i === 0 ? 'Main photo' : 'Photo ' + (i + 1)) + '"></button>'; }).join('') + '</div>' : '') +
      '<div class="phcount">' + photosOf(p).length + ' / ' + MAX_PHOTOS + ' photos' + (photosOf(p).length ? ' · tap a photo to see it big' : '') + '</div>' +
      (photosOf(p).length < MAX_PHOTOS ? '<div class="photobtns"><button type="button" class="photobtn" id="photoCam"><svg class="ic" aria-hidden="true"><use href="#i-scan"/></svg> ' + (p.photo_id ? 'Add photo' : 'Take photo') + '</button><button type="button" class="photobtn" id="photoGal"><svg class="ic" aria-hidden="true"><use href="#i-photo"/></svg> From gallery</button></div>' : '<div class="phcount">Full: delete a photo to add another.</div>') +
      '<input type="file" id="photoCamPick" accept="image/*" capture="environment" hidden><input type="file" id="photoPick" accept="image/*" multiple hidden></div>' +
      '<div class="pd-info"><span class="mtag m-' + esc(p.model) + '"><i class="dot sw-' + esc(p.model) + '"></i>' + esc(MODEL_TAG[p.model] || p.model) + ' · ' + esc((MODELS[p.model] || {}).name || '') + '</span>' +
      '<h3>' + esc(p.name) + '</h3><div class="pd-sku">SKU <b class="mono">' + esc(codeOf(p)) + '</b></div>' +
      '<div class="pd-total' + (st.low ? ' low' : '') + '">' + (st.total > 0 ? '<b>' + st.total + '</b> in stock' : st.locs.length ? '<b>0</b> in stock' : 'Not in stock yet') + (st.low ? ' <span class="pill err">ORDER</span>' : '') + '</div>' +
      '<details class="ordlvl"><summary>Order when ' + reorderLevel_(p) + ' or fewer left' + (String(p.reorder_at || '') === '' ? ' (default)' : '') + ' · change</summary>' +
      '<div class="stepper sm"><button type="button" data-step="-1">−</button><input id="ordLevel" type="number" inputmode="numeric" min="0" value="' + reorderLevel_(p) + '"><button type="button" data-step="1">+</button></div>' +
      '<button type="button" class="photobtn" id="ordSave">Save order level</button></details></div></div>' +
      '<div class="pd-facts"><div><small>Price' + (priceRaw(p) && priceRaw(p).cur !== 'EUR' ? ' (' + esc(priceText(p)) + ')' : '') + '</small><b>' + (price(p) == null ? '—' : '€ ' + price(p).toFixed(2)) + '</b>' + (price(p) == null ? '' : '<small>AED ' + (price(p) * AED_PER_EUR).toFixed(2) + ' · $ ' + (price(p) * USD_PER_EUR).toFixed(2) + '</small>') + '</div>' +
      '<div><small>Weight</small><b>' + (num(p.weight_g) > 0 ? esc(p.weight_g) + ' g' : '—') + '</b></div>' +
      '<div><small>HS code</small><b class="mono">' + (p.hs_code ? esc(p.hs_code) : '—') + '</b></div>' +
      '<div class="pd-mat"><small>Material</small><b>' + (matName(p) ? esc(MATERIALS[p.material]) : '—') + '</b>' + (isSup() ? '<span class="matchips">' + Object.keys(MATERIALS).map(function (k) { return '<button type="button" class="chip' + (p.material === k ? ' on' : '') + '" data-mat="' + k + '">' + MATERIALS[k] + '</button>'; }).join('') + '</span>' : '') + '</div></div>' +
      (p.notes && !/^Catalogue code /.test(p.notes) ? '<p class="hint">' + esc(p.notes.replace(/ · Catalogue code \S+$/, '')) + '</p>' : '');
    if (!mode) {
      h += (st.locs.length ? '<label class="lbl">Where it is</label>' + boxChips(st) : '') +
        (st.locs.length ? '<div class="wayrow"><button type="button" class="photobtn wayBtn" id="doWay"><svg class="ic" aria-hidden="true"><use href="#i-map"/></svg> Show me the way</button><button type="button" class="photobtn" id="doPlace"><svg class="ic" aria-hidden="true"><use href="#i-pin"/></svg> Box place</button>' + (sel.box && !isCarton_(sel.box) ? '<button type="button" class="photobtn" id="doKind">⇄ ' + (kindOf(sel.box) === 'TOTE' ? 'Make it a blue bin' : 'Make it a white box') + '</button>' : '') + '</div>' : '') +
        '<div class="bigacts"><button type="button" class="big go" id="doOut">− Take out</button><button type="button" class="big ok" id="doAdd">+ Add stock</button></div>' +
        '<button type="button" class="big auhbtn" id="doAuh"><svg class="ic" aria-hidden="true"><use href="#i-auh"/></svg> Add to Abu Dhabi warehouse' + (function () { var a = (BY[p.sku] || []).filter(function (l) { return isCarton_(l.loc) && siteOf(l.loc).site === 'AUH'; }).reduce(function (x, l) { return x + num(l.qty); }, 0); return a ? ' <small>(' + a + ' there now)</small>' : ''; })() + '</button>' +
        '<details class="more"><summary>More</summary><div class="moreacts"><button type="button" data-mode="RETURN">↩ Return</button><button type="button" data-mode="SCRAP">✕ Damaged</button><button type="button" data-mode="MOVE">⇄ Move to another box</button>' + (isSup() ? '<button type="button" id="doRemove" class="rmv"><svg class="ic" aria-hidden="true"><use href="#i-edit"/></svg> Fix quantity (mistake)</button><button type="button" id="doDelBox" class="rmv"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Delete this box</button><button type="button" id="doEditPart"><svg class="ic" aria-hidden="true"><use href="#i-edit"/></svg> Edit name / SKU</button><button type="button" id="doDelPart" class="rmv"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Delete part</button>' : '') + '</div></details>';
    } else {
      var title = { OUT: 'Take out', ADD: 'Add stock', RETURN: 'Return unused parts', SCRAP: 'Write off damaged parts', MOVE: 'Move to another box' }[mode];
      h += '<h4 class="formtitle">' + title + '</h4>';
      if (mode === 'OUT' || mode === 'SCRAP') h += '<label class="lbl">From which box?</label>' + boxChips(st, function (l) { return l.type === 'BIN' || num(l.qty) > 0; });
      if (mode === 'RETURN') h += '<label class="lbl">Back into which box?</label>' + boxChips(st, function (l) { return l.type === 'BIN'; });
      if (mode === 'MOVE') h += '<label class="lbl">From which box?</label>' + boxChips(st, function (l) { return num(l.qty) > 0; }) + boxInput('Move to a', st);
      if (mode === 'ADD') h += boxInput('Put it in a', st);
      h += qtyField(1);
      if (mode === 'RETURN' || mode === 'OUT') h += vehField(false);   // which scooter / bike the part went to (kept in the take-out record)
      if (mode === 'SCRAP') h += '<label class="lbl" for="noteInput">What is wrong? (optional)</label><input id="noteInput" placeholder="e.g. cracked in transit">';
      h += '<div class="btns"><button type="button" class="big" id="doBack">Back</button><button type="button" class="big ' + (mode === 'SCRAP' ? 'bad' : mode === 'OUT' ? 'go' : 'ok') + '" id="doGo">' + title + '</button></div>' +
        '<p class="hint">Logged under your name: ' + esc(cfg.user || '-') + '</p>';
    }
    h += '</div>';
    modal(h);
    qsa('#modalBody [data-box]').forEach(function (b) {
      b.onclick = function () { sel.box = b.dataset.box; qsa('#modalBody [data-box]').forEach(function (x) { x.classList.toggle('on', x === b); }); if ($('boxInput') && mode === 'ADD') $('boxInput').value = sel.box; };
    });
    qsa('#modalBody [data-cam]').forEach(function (b) { b.onclick = function () { openCam(b.dataset.cam); }; });
    if ($('photoCam')) $('photoCam').onclick = function () { $('photoCamPick').click(); };    // opens the camera straight away
    qsa('[data-mat]').forEach(function (b) { b.onclick = function () {   // tap again to clear
      setMaterial(p, p.material === b.dataset.mat ? '' : b.dataset.mat).then(function () { renderPart(); renderAll(); }, function () { });
    }; });
    $('ordSave').onclick = function () {
      var v = Math.max(0, Math.round(num($('ordLevel').value)));
      api('setReorder', { sku: p.sku, level: v }).then(function () {
        p.reorder_at = String(v); toast('Order ' + p.name + ' when ' + v + ' or fewer are left', 'good'); renderPart(); renderAll();
      }).catch(function (e) { toast(e.business ? e.message : 'Saving needs a connection. Try again.', 'bad'); });
    };
    if ($('photoGal')) $('photoGal').onclick = function () { $('photoPick').click(); };       // picks a saved photo
    $('photoCamPick').onchange = $('photoPick').onchange = function () {
      var fs = Array.prototype.slice.call(this.files || []); this.value = '';
      var room = MAX_PHOTOS - photosOf(p).length;
      if (fs.length > room) toast('Only ' + room + ' more photo' + (room === 1 ? '' : 's') + ' fit. The first ' + room + ' are saved.', 'bad');
      fs = fs.slice(0, room);
      var next = function () { var f = fs.shift(); if (f) uploadPhoto(p.sku, f, next); };   // one after the other
      next();
    };
    qsa('#modalBody [data-phid]').forEach(function (b) { b.onclick = function (e) { e.stopPropagation(); photoViewer(p.sku, b.dataset.phid); }; });
    var mainPh = document.querySelector('#modalBody .pd-ph[data-photo]');
    if (mainPh && photosOf(p).length) { mainPh.dataset.pv = '1'; mainPh.onclick = function (e) { e.stopPropagation(); photoViewer(p.sku, p.photo_id); }; }
    if ($('addAuh')) $('addAuh').onclick = function () { askAddAuh(sel.sku); };   // Add stock → straight into the Abu Dhabi warehouse list
    qsa('#modalBody [data-kind]').forEach(function (b) { b.onclick = function () { var q = $('fQty').value; sel.kind = b.dataset.kind; sel.spot = b.dataset.spot || ''; sel.pick = null; renderPart();
      if (sel.spot && !mapData().racks.some(function (r) { return layersOf(r).some(function (x, i) { return layerSpot(r, i) === sel.spot; }); })) toast('No ' + SPOTS[sel.spot].name.toLowerCase() + ' spots on the map yet. Add them in Map → ✏ Edit (🗄 Drawer cabinet / ▦ Wall bins).', 'bad'); $('fQty').value = q; }; });
    qsa('#modalBody [data-pick]').forEach(function (b) { b.onclick = function () {
      var code = b.dataset.pick, prev = sel.pick;
      if (mixOthers(code, sel.sku).length && sel.mixOk !== code) {   // a box with other parts: ask before choosing it
        sel.pick = code; $('boxInput').value = code; boxDest();
        return askMix(code, function () { sel.mixOk = code; toast('OK, it goes into ' + code + ' with the other parts', 'good'); }, function () { mixToNew(); });
      }
      sel.pick = code; $('boxInput').value = sel.pick; boxDest();
    }; });
    mixToNew = function () {   // back to a new box of the same kind
      var auto = nextCode(sel.kind, (P[sel.sku] || {}).model); sel.pick = auto; sel.mixOk = null;
      if ($('boxInput')) { $('boxInput').value = auto; boxDest(); }
      toast('OK, a new ' + KIND[sel.kind].name.toLowerCase() + ' ' + auto, 'good');
    };
    /* Only ONE choice is lit: the tile whose code is in the label box.  Typing or scanning another label turns the tiles off,
     * and a line says exactly where the stock goes (that box is what gets saved). */
    var boxDest = function () {
      var inp = $('boxInput'); if (!inp) return;
      var code = normLoc_(inp.value), kind = sel.kind, ok = code && KIND[kind].re.test(code), rows = ok ? inBox(code) : [];
      qsa('#modalBody [data-pick]').forEach(function (x) { x.classList.toggle('on', ok && normLoc_(x.dataset.pick) === code); });
      if (ok) sel.pick = code;
      var d = $('boxDestLine'); if (!d) { d = document.createElement('p'); d.id = 'boxDestLine'; d.className = 'boxdest'; var sr = inp.closest('.scanrow') || inp; sr.parentNode.insertBefore(d, sr.nextSibling); }
      var details = inp.closest('details'); if (details && code && !(qsa('#modalBody [data-pick].on').length)) details.open = true;
      if (!code) { d.className = 'boxdest bad'; d.textContent = 'Type or scan a ' + KIND[kind].name.toLowerCase() + ' label, or tap one above.'; }
      else if (!ok) { d.className = 'boxdest bad'; d.textContent = '⚠ ' + code + ' is not a ' + KIND[kind].name.toLowerCase() + ' label (looks like ' + KIND[kind].eg + ').'; }
      else if (BOXES[code]) { var mineQ = rows.filter(function (r) { return r.sku === sel.sku; })[0];
        d.className = 'boxdest ok'; d.innerHTML = '➜ Goes into <b class="mono">' + esc(code) + '</b> · existing ' + esc(KIND[kindOf(code)].name.toLowerCase()) + (rows.length ? ' · ' + (mineQ ? 'has ' + num(mineQ.qty) + ' of this part' + (rows.length > 1 ? ' + ' + (rows.length - 1) + ' other part' + (rows.length > 2 ? 's' : '') : '') : rows.length + ' other part' + (rows.length > 1 ? 's' : '') + ' inside: ' + esc(rows.map(function (r) { return P[r.sku].name; }).slice(0, 2).join(', '))) : ' · empty') + (placeOf(code) ? ' · ' + esc(placeText(placeOf(code))) : ''); }
      else { d.className = 'boxdest new'; d.innerHTML = '➜ Goes into <b class="mono">' + esc(code) + '</b> · <b>new</b> ' + esc(KIND[kind].name.toLowerCase()) + ' (not used yet)'; }
      if ($('doGo') && mode === 'ADD') $('doGo').textContent = 'Add stock' + (ok ? ' → ' + code : '');
    };
    if ($('boxInput')) { $('boxInput').addEventListener('input', boxDest); boxDest(); }
    if (!mode) {
      $('doOut').onclick = function () {
        if (!st.locs.some(function (l) { return num(l.qty) > 0; }) && !st.locs.length) return toast('No stock of this part yet. Use Add stock first.', 'bad');
        sel.mode = 'OUT'; renderPart();
      };
      if ($('doWay')) $('doWay').onclick = function () { var sku = p.sku, box = sel.box; closeModal(); sel = null; showWay(sku, box); };
      if ($('doKind')) $('doKind').onclick = function () { askChangeKind(sel.box); };
      if ($('doPlace')) $('doPlace').onclick = function () {
        var sku = p.sku, box = sel.box || (st.locs[0] && st.locs[0].loc);
        if (!box) return toast('Tap a box first', 'bad');
        askPlace(box, function () { openPart(sku, box); });
      };
      $('doAuh').onclick = function () { askAddAuh(p.sku); };
      $('doAdd').onclick = function () { sel.mode = 'ADD'; sel.pick = null; sel.mixOk = null; sel.kind = sel.box ? kindOf(sel.box) : 'BIN'; sel.spot = sel.box && sel.kind === 'BIN' ? spotOf(sel.box) : ''; renderPart(); };
      if ($('doRemove')) $('doRemove').onclick = function () { var sku = p.sku, box = sel.box; askRemove(sku, box); };
      if ($('doEditPart')) $('doEditPart').onclick = function () { askEditPart(p.sku); };
      if ($('doDelPart')) $('doDelPart').onclick = function () { askDeletePart(p.sku); };
      if ($('doDelBox')) $('doDelBox').onclick = function () { var box = sel.box || ((BY[p.sku] || [])[0] || {}).loc; if (!box) return toast('Tap a box first', 'bad'); askDeleteBox(box); };
      qsa('#modalBody [data-mode]').forEach(function (b) {
        b.onclick = function () {
          if (b.dataset.mode !== 'RETURN' && !st.locs.length) return toast('This part is not in any box yet.', 'bad');
          if (b.dataset.mode === 'RETURN' && !st.locs.some(function (l) { return l.type === 'BIN'; })) return toast('This part has no bin to return to. Use Add stock.', 'bad');
          sel.mode = b.dataset.mode; sel.pick = null;
          sel.kind = sel.box && kindOf(sel.box) === 'TOTE' ? 'BIN' : 'TOTE'; sel.spot = '';   // moving: usually white box -> blue bin
          renderPart();
        };
      });
    } else {
      $('doBack').onclick = function () { sel.mode = null; renderPart(); };
      $('doGo').onclick = submitPart;
      if ($('vehInput')) $('vehInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); this.value = vehicleFrom(this.value); } });
    }
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('.stepper button'); if (!b) return;
    var inp = b.parentNode.querySelector('input'); inp.value = Math.max(inp.id === 'ordLevel' ? 0 : 1, num(inp.value) + num(b.dataset.step));
  });

  /** Straight into the Abu Dhabi warehouse list: this part, how many, which pallet, a new carton or one already there.
   *  Saved like a received shipment (document number, or "old stock" when there is none). */
  function askAddAuh(sku) {
    var p = P[sku]; if (!p) return;
    var auh = cartonsNow().filter(function (c) { return c.st.site === 'AUH'; }).sort(function (a, b) { return (a.st.pallet || 0) - (b.st.pallet || 0) || a.loc.localeCompare(b.loc); });
    var f = { qty: '', pallet: '', carton: 'NEW', doc: '', date: today() };
    var mine = auh.filter(function (c) { return c.rows.some(function (r) { return r.sku === sku; }); })[0];
    if (mine) { f.carton = mine.loc; f.pallet = mine.st.pallet || ''; }
    var draw = function () {
      var newCode = nextCarton(), sel2 = f.carton === 'NEW' ? null : auh.filter(function (c) { return c.loc === f.carton; })[0];
      modal('<h3 class="formtitle">🏭 Add to Abu Dhabi warehouse</h3><p class="hint"><b>' + esc(p.name) + '</b> · ' + esc(codeOf(p)) + ' · ' + esc(MODEL_TAG[p.model] || p.model) + '<br>Goes on the Abu Dhabi list in a carton, not in a bin. It counts in Stock.</p>' +
        '<label class="lbl" for="auQty">How many pieces</label><div class="stepper"><button type="button" data-step="-1">−</button><input id="auQty" type="number" inputmode="numeric" min="1" value="' + esc(f.qty) + '" placeholder="0"><button type="button" data-step="1">+</button></div>' +
        '<label class="lbl">Carton</label><div class="chips" id="auCts"><button type="button" class="chip' + (f.carton === 'NEW' ? ' on' : '') + '" data-auct="NEW"><svg class="ic" aria-hidden="true"><use href="#i-plus"/></svg> New carton ' + esc(newCode) + '</button>' +
          auh.map(function (c) { var has = c.rows.filter(function (r) { return r.sku === sku; })[0];
            return '<button type="button" class="chip' + (f.carton === c.loc ? ' on' : '') + '" data-auct="' + esc(c.loc) + '">' + esc(c.loc) + ' · ' + (c.st.pallet ? 'P' + c.st.pallet : 'no pallet') + (has ? ' · has ' + num(has.qty) : '') + '</button>'; }).join('') + '</div>' +
        (sel2 ? '<p class="hint">' + esc(sel2.loc) + ' is on ' + (sel2.st.pallet ? 'pallet ' + sel2.st.pallet : 'no pallet') + ' · holds ' + sel2.rows.map(function (r) { return esc(P[r.sku].name) + ' ' + num(r.qty); }).join(', ') + '</p>'
          : '<label class="lbl" for="auPal">Pallet number</label><input id="auPal" type="number" inputmode="numeric" min="1" value="' + esc(f.pallet) + '" placeholder="e.g. 3">') +
        '<div class="two"><div><label class="lbl" for="auDoc">TO / PO number (optional)</label><input id="auDoc" class="mono" type="text" autocapitalize="characters" value="' + esc(f.doc) + '" placeholder="empty = old stock"></div>' +
        '<div><label class="lbl" for="auDate">Date</label><input id="auDate" type="date" value="' + esc(f.date) + '"></div></div>' +
        '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="auGo"><svg class="ic" aria-hidden="true"><use href="#i-auh"/></svg> Save to Abu Dhabi</button></div>');
      var keep = function () { f.qty = $('auQty').value; if ($('auPal')) f.pallet = $('auPal').value; f.doc = $('auDoc').value; f.date = $('auDate').value; };
      qsa('#auCts [data-auct]').forEach(function (b) { b.onclick = function () { keep(); f.carton = b.dataset.auct; draw(); }; });
      $('auGo').onclick = function () {
        keep();
        var q = Math.round(num(f.qty));
        if (!(q > 0)) { $('auQty').focus(); return toast('Enter how many pieces', 'bad'); }
        var carton = f.carton === 'NEW' ? newCode : f.carton, pal = f.carton === 'NEW' ? String(f.pallet || '').replace(/\D/g, '') : String((sel2 && sel2.st.pallet) || '');
        var doc = f.doc.trim().toUpperCase(), opening = !doc, type = /^TO/.test(doc) ? 'TO' : /^PO/.test(doc) ? 'PO' : 'OTHER';
        $('auGo').disabled = true;
        api('receiveShipment', { id: 'SH' + uid(), doc_type: opening ? 'OTHER' : type, doc_no: opening ? 'OPENING-' + (f.date || today()) : doc, doc_date: '', received_date: f.date || today(), supplier: '', site: 'AUH', pallet: pal,
          notes: opening ? 'Added from the part screen (old stock)' : 'Added from the part screen', cartons: [{ loc: carton, lines: [{ sku: sku, qty: q }] }], device: cfg.device })
          .then(function () {
            closeModal();
            toast(q + ' × ' + p.name + ' saved in Abu Dhabi · ' + carton + (pal ? ' · pallet ' + pal : ''), 'good');
            doneBanner('🏭 ' + q + ' pcs added to Abu Dhabi', p.name + ' · carton ' + carton + (pal ? ' · pallet ' + pal : '') + '. See it in the Abu Dhabi tab.');
            return refresh();
          }).catch(function (e) { if ($('auGo')) $('auGo').disabled = false; toast(/Unknown request/.test(e.message || '') ? 'The server needs the new backend files first (paste and deploy).' : (e.business ? e.message : 'Saving needs a connection. Try again.'), 'bad'); });
      };
    };
    draw();
  }
  /** Take or pick a photo on the phone: made small, saved for this part, shown on every phone. */
  function uploadPhoto(sku, file, then) {
    if (!signedIn()) return showSignIn();
    var btns = qsa('.photobtns .photobtn'); btns.forEach(function (b) { b.disabled = true; }); if (btns[0]) btns[0].textContent = 'Saving photo…';
    var reader = new FileReader();
    reader.onload = function () {
      shrink(reader.result, 480, .75).then(function (d) { return d && d.length < 49000 ? d : shrink(reader.result, 320, .6); }).then(function (d) {
        if (!d) throw new Error('That file is not a photo');
        return api('setPhoto', { sku: sku, data: d, action: 'add' }).then(function (r) {
          photoMem[r.id] = d; cachePut(r.id, d);
          if (P[sku]) { P[sku].photo_id = r.photo_id != null ? r.photo_id : r.id; if (r.more_photos != null) P[sku].more_photos = r.more_photos; }
          toast('Photo saved for every phone (' + photosOf(P[sku] || {}).length + ' / ' + MAX_PHOTOS + ')', 'good');
          if (then) setTimeout(then, 50);
          if (sel && sel.sku === sku) renderPart();
          renderAll();
        });
      }).catch(function (e) {
        if (!e.business && window.console) console.warn('photo upload', e);
        toast(e.business ? e.message : 'Saving a photo needs a connection. Try again.', 'bad');
        btns.forEach(function (b) { b.disabled = false; }); if (btns[0]) btns[0].innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-scan"/></svg> Take photo';
      });
    };
    reader.readAsDataURL(file);
  }

  /** Parts in box `code` other than `sku` (mixing them needs a yes). */
  function mixOthers(code, sku) { return BOXES[normLoc_(code)] ? inBox(code).filter(function (r) { return r.sku !== sku && num(r.qty) > 0; }) : []; }
  /** Yellow question in the Add / Move form, before anything is saved: mix this part into a box that holds other parts? */
  function askMix(code, onYes, onNo) {
    var others = mixOthers(code, sel.sku), old = $('mixAsk'); if (old) old.remove();
    if (!others.length) return onYes();
    var d = document.createElement('div'); d.id = 'mixAsk'; d.className = 'mixask';
    d.innerHTML = '<b>⚠ Mix it with box <span class="mono">' + esc(code) + '</span>?</b><p>It already holds: ' + others.map(function (r) { return esc(P[r.sku].name) + ' <b>(' + num(r.qty) + ' pcs)</b>'; }).join(', ') + '.<br>' + esc((P[sel.sku] || {}).name || 'This part') + ' will be in the same box.</p>' +
      '<div class="mixbtns"><button type="button" class="big bad" id="mixYes">Yes, mix them in ' + esc(code) + '</button><button type="button" class="big" id="mixNo">No, use a new box</button></div>';
    var btns = document.querySelector('#modalBody .btns'); if (btns) btns.parentNode.insertBefore(d, btns); else $('modalBody').appendChild(d);
    d.scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('mixYes').onclick = function () { d.remove(); onYes(); };
    $('mixNo').onclick = function () { d.remove(); onNo(); };
  }
  var mixToNew = function () {};
  function submitPart() {
    var p = P[sel.sku], mode = sel.mode, qty = Math.round(num($('fQty').value));
    if (!signedIn()) return showSignIn();
    if (qty < 1) return toast('Enter how many', 'bad');
    var box = sel.box, item;
    if (mode === 'ADD' || mode === 'MOVE') {
      var to = normLoc_($('boxInput').value);
      if (!KIND[sel.kind].re.test(to)) { $('boxInput').focus(); return toast('A ' + KIND[sel.kind].name.toLowerCase() + ' label looks like ' + KIND[sel.kind].eg + (sel.kind === 'BIN' ? ' (or R1-S1-B02-A)' : ''), 'bad'); }
      if (sel.mixOk !== to && mixOthers(to, p.sku).length) return askMix(to, function () { sel.mixOk = to; submitPart(); }, function () { mixToNew(); });
      if (mode === 'ADD') {
        item = { id: uid(), type: 'RECEIVE', sku: p.sku, loc: to, qty: qty, device: cfg.device };
        var kn2 = (sel.kind === 'BIN' && sel.spot ? SPOTS[sel.spot].name : KIND[sel.kind].name).toLowerCase();
        enqueue('putAway', item, '+' + qty + ' ' + p.name + ' → ' + kn2 + ' ' + to);
        var isNew = !L[to];
        toast('Added ' + qty + ' × ' + p.name + ' to ' + kn2 + ' ' + to + (isNew ? ' (new: print its label later in Labels)' : ''), 'good');
        if (!placeOf(to) && mapData().racks.length) {   // one time only: where does this box sit?
          var later = function () {}; later.later = true;
          later.spot = sel.kind === 'BIN' ? sel.spot || '' : '';
          setTimeout(function () { askPlace(to, later); }, 350);
        }
      } else {
        if (!box) return toast('Tap the box to move from', 'bad');
        if (to === box) return toast('Choose a different box', 'bad');
        item = { id: uid(), type: 'TRANSFER', sku: p.sku, from: box, to: to, loc: box, to_loc: to, qty: qty, device: cfg.device };
        if (qty >= num((lk(box, p.sku) || {}).qty)) setTimeout(function () { toast('All moved: ' + box + ' no longer holds ' + p.name + '.', 'good'); }, 1800);
        enqueue('moveStock', item, '⇄ ' + qty + ' ' + p.name + ' ' + box + ' → ' + to);
        toast('Moved ' + qty + ' from ' + KIND[kindOf(box)].name.toLowerCase() + ' ' + box + ' to ' + KIND[sel.kind].name.toLowerCase() + ' ' + to, 'good');
      }
    } else {
      if (!box || !lk(box, p.sku)) return toast('Tap the box first', 'bad');
      var veh = $('vehInput') ? vehicleFrom($('vehInput').value) : '';
      item = { id: uid(), type: mode, loc: box, sku: p.sku, qty: qty, vehicle: veh, note: $('noteInput') ? $('noteInput').value.trim() : '', device: cfg.device };
      var verb = { OUT: '−', RETURN: '+', SCRAP: '✕ −' }[mode];
      enqueue('move', item, verb + qty + ' ' + p.name);
      toast(verb + qty + ' ' + p.name + ' · ' + box + ' now ' + num(lk(box, p.sku).qty), 'good');
      var nowLoc = lk(box, p.sku);
      if (nowLoc.type === 'BIN' && num(nowLoc.min) > 0 && num(nowLoc.qty) <= num(nowLoc.min) && mode !== 'RETURN') {
        var totes = (BY[p.sku] || []).filter(function (l) { return l.type === 'TOTE' && num(l.qty) > 0; });
        setTimeout(function () { toast('Low stock in blue bin ' + box + ' (' + num(nowLoc.qty) + ' left). ' + (totes.length ? 'Refill it from white box ' + totes[0].loc + ' (More → Move).' : 'Reorder.'), 'bad'); }, 1800);
      }
    }
    closeModal(); sel = null; renderAll();
  }

  /* ---------------- RESTOCK ---------------- */
  var rsMode = 'open', rs = null;
  qsa('#restockSeg button').forEach(function (b) {
    b.onclick = function () {
      rsMode = b.dataset.rs; qsa('#restockSeg button').forEach(function (x) { x.classList.toggle('on', x === b); });
      $('restockHint').textContent = rsMode === 'open' ? 'Scan the white box. Its stock moves into the blue bin.' : 'Count the parts, put them in the white box, close it, then scan its label and enter the count.';
      rs = null; renderRestock();
    };
  });
  function scanRestock(code) {
    var r = resolve(code), loc = r && r.loc;
    var go = function (l) { rs = { loc: l.loc, sku: l.sku }; $('rsQty').value = Math.max(1, num(l.qty)); renderRestock(); };
    if (r && r.sku) loc = (BY[r.sku] || []).filter(function (l) { return l.type === 'TOTE' && (rsMode === 'seal' || num(l.qty) > 0); })[0];
    if (!loc || loc.type !== 'TOTE') { beep(false); toast(r ? 'No white box found for that. Scan the white box label.' : 'Not found: ' + code, 'bad'); return; }
    if (r && r.sku) { beep(true); return go(loc); }
    if (!inBox(loc.loc).length) { beep(false); toast(loc.loc + ' is empty. Use Add stock on a part first.', 'bad'); return; }
    beep(true); chooseInBox(loc.loc, go);
  }
  /** Restock list: what you type filters the white boxes (box code, part, SKU, rack).  Empty: refill suggestions. */
  function rsPlaceTxt(loc) { var pl = placeOf(loc); return pl ? 'Rack ' + rackNoOf(pl.rack) + ' · shelf ' + pl.shelf + ' · box ' + pl.slot : 'no place set'; }
  function rsPick(loc, sku, dest) {
    rs = { loc: loc, sku: sku }; var l = lk(loc, sku);
    $('rsQty').value = Math.max(1, num(l && l.qty)); $('restockInput').value = ''; renderRestock();
    if (dest && $('rsDest')) $('rsDest').value = dest;
    if (dest) { var b = lk(dest, sku); if (b && num(b.min) > 0) $('rsQty').value = Math.max(1, Math.min(num(l.qty), num(b.min) * 2 - num(b.qty))); }
    $('restockCard').scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  function renderRsList() {
    var box = $('rsList'); if (!box) return;
    if (rs) { box.innerHTML = ''; return; }
    var q = $('restockInput').value.trim().toLowerCase(), words = q ? q.split(/\s+/) : [], rows = [];
    var totes = [];
    Object.keys(BOXES).forEach(function (k) { (BOXES[k] || []).forEach(function (l) { if (l.type === 'TOTE' && P[l.sku] && (rsMode === 'seal' || num(l.qty) > 0)) totes.push(l); }); });
    if (words.length) {
      rows = totes.filter(function (l) {
        var p = P[l.sku], hay = (l.loc + ' ' + p.name + ' ' + codeOf(p) + ' ' + p.sku + ' ' + (MODEL_TAG[p.model] || '') + ' ' + rsPlaceTxt(l.loc) + ' ' + (l.place || '')).toLowerCase();
        return words.every(function (w) { return hay.indexOf(w) >= 0; });
      }).slice(0, 30).map(function (l) { return { l: l }; });
      box.innerHTML = '<div class="rsh">' + (rows.length ? rows.length + ' white box' + (rows.length === 1 ? '' : 'es') + ' match' : 'No white box matches. Try a box code (C1-T006), a part name or a rack (R03).') + '</div>' + rsRows(rows);
    } else if (rsMode === 'open') {
      // refill suggestions: blue bins at or below their minimum that a white box can refill
      var bins = [];
      Object.keys(BOXES).forEach(function (k) { (BOXES[k] || []).forEach(function (b) { if (b.type === 'BIN' && P[b.sku] && num(b.min) > 0 && num(b.qty) <= num(b.min)) bins.push(b); }); });
      bins.forEach(function (b) {
        var src = totes.filter(function (t) { return t.sku === b.sku; }).sort(function (a, c) { return num(a.qty) - num(c.qty); })[0];   // emptiest box first
        if (src) rows.push({ l: src, bin: b });
      });
      rows.sort(function (a, c) { return num(a.bin.qty) / num(a.bin.min) - num(c.bin.qty) / num(c.bin.min); });
      box.innerHTML = '<div class="rsh">' + (rows.length ? '🔔 <b>' + rows.length + ' blue bin' + (rows.length === 1 ? '' : 's') + ' to refill</b> · tap one, or type a box code, part or rack above' : '✅ No blue bin needs a refill right now. Type a box code, part or rack above to find a white box.') + '</div>' + rsRows(rows.slice(0, 30));
    } else box.innerHTML = '<div class="rsh">Type a box code, part or rack above, or scan the white box.</div>';
    if (!words.length) { box.insertAdjacentHTML('afterbegin', rsRacksHtml()); bindRsRacks(); }
    qsa('#rsList [data-rsl]').forEach(function (b) { b.onclick = function () { rsPick(b.dataset.rsl, b.dataset.sku, b.dataset.bin || ''); }; });
    setTimeout(fillPhotos, 0);
  }
  /** Restock: pick a rack, see it from the front, tap a white box to restock from it (or a blue bin to refill it). */
  var rsRack = null;
  function rsRacksHtml() {
    var m = mapData(); if (!m.racks.length) return '';
    var racks = m.racks.slice().sort(rackCmp);
    var last = localStorage.getItem('inv.lastRack');
    if (!rsRack || !rackOn(m, rsRack)) rsRack = (last && rackOn(m, last)) ? last : racks[0].id;
    var r = rackOn(m, rsRack);
    return '<div class="rsracks card"><label class="lbl">Racks · tap a white box to restock from it, or a blue bin to refill it</label><div class="rsrow">' +
      racks.map(function (x) { return '<button type="button" class="rs' + (x.id === rsRack ? ' on' : '') + '" data-rsr="' + esc(x.id) + '" style="border-color:' + mkCol(rackModelOf(x)) + '">' + esc(rackNo(x)) + '</button>'; }).join('') + '</div>' +
      '<h4 style="margin:8px 0 2px">Rack ' + esc(rackNo(r)) + ' from the front' + (MAP_TAG[rackModelOf(r)] ? ' · ' + esc(MAP_TAG[rackModelOf(r)]) : '') + '</h4>' +
      '<div class="rkpic" id="rsPic" style="border:0;padding:0">' + rackSvg(r, null, '', rackOcc(r.id)) + '</div></div>';
  }
  function bindRsRacks() {
    var m = mapData();
    qsa('#rsList [data-rsr]').forEach(function (b) { b.onclick = function () { rsRack = b.dataset.rsr; renderRsList(); }; });
    var on = document.querySelector('#rsList .rs.on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'center' });
    var svg = document.querySelector('#rsPic svg'), r = rackOn(m, rsRack); if (!svg || !r) return;
    svg.addEventListener('click', function (e) {
      var pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; var q2 = pt.matrixTransform(svg.getScreenCTM().inverse());
      var hit = rackHit(r, q2.x, q2.y); if (!hit) return;
      pickShared(rackOcc(r.id), hit.shelf + '/' + hit.slot, function (loc) { if (loc) rsTapBox(loc); });
    });
    function rsTapBox(loc) {
      var rows = inBox(loc); if (!rows.length) return toast(loc + ' is empty', 'bad');
      var l = rows[0];
      if (l.type === 'TOTE') return rsPick(loc, l.sku);
      var src = (BY[l.sku] || []).filter(function (t) { return t.type === 'TOTE' && (rsMode === 'seal' || num(t.qty) > 0); }).sort(function (a, c) { return num(a.qty) - num(c.qty); })[0];
      if (!src) return toast('No white box has ' + P[l.sku].name + ' to refill ' + loc, 'bad');
      rsPick(src.loc, l.sku, loc);
    }
  }
  function rsRows(rows) {
    return '<div class="ordlist">' + rows.map(function (r) {
      var l = r.l, p = P[l.sku];
      return '<button type="button" class="ordrow rsrow" data-rsl="' + esc(l.loc) + '" data-sku="' + esc(l.sku) + '"' + (r.bin ? ' data-bin="' + esc(r.bin.loc) + '"' : '') + '>' +
        '<span class="pc-ph' + (p.photo_id ? '" data-photo="' + esc(p.photo_id) + '"' : ' none"') + '></span>' +
        '<span class="ot"><b>' + esc(p.name) + '</b><small class="mono">' + esc(codeOf(p)) + ' · ' + esc(MODEL_TAG[p.model] || p.model) + '</small>' +
        '<small>⬜ <b class="mono">' + esc(l.loc) + '</b> · ' + num(l.qty) + ' pcs · ' + esc(rsPlaceTxt(l.loc)) + '</small>' +
        (r.bin ? '<small class="rsbin">🟦 refill <b class="mono">' + esc(r.bin.loc) + '</b>: ' + num(r.bin.qty) + ' left (min ' + num(r.bin.min) + ')</small>' : '') + '</span>' +
        '<span class="oq">' + (r.bin ? '⇪' : '›') + '</span></button>';
    }).join('') + '</div>';
  }
  $('restockInput').addEventListener('input', function () { if (rs) { rs = null; renderRestock(); } else renderRsList(); });
  function renderRestock() {
    var loc = rs && lk(rs.loc, rs.sku), part = loc && P[loc.sku];
    $('restockCard').classList.toggle('hidden', !part); $('restockForm').classList.toggle('hidden', !part);
    renderRsList();
    if (!part) return;
    $('restockCard').innerHTML = partCard(part, loc);
    var bins = (BY[part.sku] || []).filter(function (l) { return l.type === 'BIN'; });
    $('rsDestRow').style.display = rsMode === 'open' ? '' : 'none';
    $('rsDest').innerHTML = bins.map(function (b) { return '<option value="' + esc(b.loc) + '">' + esc(b.loc) + ' (now ' + num(b.qty) + ')</option>'; }).join('') || '<option value="">No picking bin for this part</option>';
    $('rsQtyLbl').textContent = rsMode === 'open' ? 'Quantity to move into the bin' : 'Counted quantity sealed in the tote';
    $('rsGo').textContent = rsMode === 'open' ? 'Break seal and move to bin' : 'Seal tote';
    if (!$('rsBack')) { var bk = document.createElement('button'); bk.type = 'button'; bk.id = 'rsBack'; bk.className = 'big'; bk.textContent = '← Back to the list'; $('restockForm').appendChild(bk); bk.onclick = function () { rs = null; renderRestock(); }; }
  }
  $('rsGo').onclick = function () {
    var loc = rs && lk(rs.loc, rs.sku); if (!loc) return;
    var part = P[loc.sku], qty = Math.round(num($('rsQty').value));
    if (qty < 1) return toast('Quantity must be 1 or more', 'bad');
    if (!signedIn()) return showSignIn();
    var p;
    if (rsMode === 'open') {
      var dest = $('rsDest').value; if (!dest) return toast('Add a picking bin for this part first (Setup).', 'bad');
      p = { id: uid(), type: 'RESTOCK', loc: loc.loc, to_loc: dest, sku: loc.sku, qty: qty, device: cfg.device };
      enqueue('move', p, '⇪ ' + qty + ' ' + part.name + ' tote → bin');
      toast('Moved ' + qty + ' into ' + dest + '. Write OPENED on the tote.', 'good');
    } else {
      p = { id: uid(), type: 'SEAL', loc: loc.loc, sku: loc.sku, qty: qty, device: cfg.device };
      enqueue('move', p, '▣ Sealed ' + qty + ' ' + part.name);
      toast('Tote ' + loc.loc + ' sealed with ' + qty + '. Print a seal label in Labels.', 'good');
    }
    rs = null; renderRestock();
  };

  /* ---------------- STOCK ---------------- */
  var stockModel = '', stockLoc = '', stockMat = '';
  function partRows() {
    var parts = snap.parts.slice();
    Object.keys(BY).forEach(function (sku) {   // stock in a box whose part is not in the Parts list
      if (!P[sku] && (BY[sku] || []).some(function (l) { return num(l.qty) !== 0; }))
        parts.push({ sku: sku, name: '⚠ Unknown part ' + sku + ' (not in the Parts list)', model: 'UNI', system: '', ns_sku: sku, abc: 'B', unknown: true });
    });
    return parts.map(function (p) {
      var locs = BY[p.sku] || [], bins = locs.filter(function (l) { return l.type === 'BIN'; }), totes = locs.filter(function (l) { return l.type === 'TOTE'; });
      var binQty = bins.reduce(function (a, l) { return a + num(l.qty); }, 0), toteQty = totes.reduce(function (a, l) { return a + num(l.qty); }, 0);
      var cartons = locs.filter(function (l) { return l.type === 'CARTON' || isCarton_(l.loc); }), ctQty = 0, auhQty = 0;
      cartons.forEach(function (l) { var q = num(l.qty); ctQty += q; if (siteOf(l.loc).site === 'AUH') auhQty += q; });
      var total = binQty + toteQty + ctQty, min = reorderLevel_(p), pr = price(p);
      return { p: p, bins: bins, totes: totes, cartons: cartons, binQty: binQty, toteQty: toteQty, ctQty: ctQty, auhQty: auhQty, dxbQty: total - auhQty, total: total, pr: pr, min: min, low: lowOf(p, total, locs.length),
        value: pr == null ? null : pr * total };
    });
  }
  function renderStock() {
    $('modelChips').innerHTML = [''].concat(Object.keys(MODELS)).map(function (k) {
      return '<button class="chip' + (stockModel === k ? ' on' : '') + '" data-m="' + k + '">' + (k ? '<i class="sw-' + k + '"></i>' + k : 'All') + '</button>';
    }).join('');
    qsa('#modelChips .chip').forEach(function (c) { c.onclick = function () { stockModel = c.dataset.m; renderStock(); }; });
    $('locChips').innerHTML = [['', 'All locations'], ['DXB', '📍 ' + WS_NAME + ''], ['AUH', '🏭 Abu Dhabi']].map(function (x) { return '<button class="chip' + (stockLoc === x[0] ? ' on' : '') + '" data-l="' + x[0] + '">' + x[1] + '</button>'; }).join('');
    qsa('#locChips .chip').forEach(function (c) { c.onclick = function () { stockLoc = c.dataset.l; renderStock(); }; });
    $('matChips').innerHTML = [['', 'All materials']].concat(Object.keys(MATERIALS).map(function (k) { return [k, MATERIALS[k]]; }), [['NONE', 'No material yet']]).map(function (x) { return '<button class="chip' + (stockMat === x[0] ? ' on' : '') + '" data-mt="' + x[0] + '">' + x[1] + '</button>'; }).join('');
    qsa('#matChips .chip').forEach(function (c) { c.onclick = function () { stockMat = c.dataset.mt; renderStock(); }; });
    var q = $('stockSearch').value.trim().toLowerCase(), low = $('lowOnly').checked, stocked = $('stockedOnly').checked;
    var rows = partRows().filter(function (r) {
      if (stockModel && !fitsModel(r.p, stockModel)) return false;
      if (low && !r.low) return false;
      if (stockMat && (stockMat === 'NONE' ? !!MATERIALS[r.p.material] : r.p.material !== stockMat)) return false;
      if (stockLoc === 'AUH' && !(r.auhQty > 0)) return false;
      if (stockLoc === 'DXB' && !(r.dxbQty > 0) && !(stocked && r.bins.length)) return false;
      if (stocked && !r.bins.length && !r.totes.length && !r.cartons.length) return false;
      if (q) {
        var hay = (r.p.sku + ' ' + r.p.name + ' ' + r.p.ns_sku + ' ' + r.p.tier_code + ' ' + (r.p.notes || '') + ' ' + r.bins.concat(r.totes).map(function (l) { return l.loc; }).join(' ')).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
    rows.sort(function (a, b) { return (b.low - a.low) || a.p.sku.localeCompare(b.p.sku); });
    var tb = rows.reduce(function (a, r) { return a + r.binQty; }, 0), tt = rows.reduce(function (a, r) { return a + r.toteQty; }, 0);
    var tv = rows.reduce(function (a, r) { return a + (r.value || 0); }, 0);
    var noPrice = rows.filter(function (r) { return r.value == null && r.total > 0; }).length, tc = rows.reduce(function (a, r) { return a + r.ctQty; }, 0), ta = rows.reduce(function (a, r) { return a + r.auhQty; }, 0);
    // boxes that hold these parts (a bin can hold several parts: each box counted once)
    var used = { BIN: {}, TOTE: {}, CARTON: {} };
    rows.forEach(function (r) { r.bins.concat(r.totes, r.cartons).forEach(function (l) { if (num(l.qty) > 0) used[kindOf(l.loc)][normLoc_(l.loc)] = 1; }); });
    var nB = Object.keys(used.BIN).length, nT = Object.keys(used.TOTE).length, nC = Object.keys(used.CARTON).length;
    var dq = rows.reduce(function (a, r) { return a + r.dxbQty; }, 0), dv = rows.reduce(function (a, r) { return a + (r.pr == null ? 0 : r.pr * r.dxbQty); }, 0), av = rows.reduce(function (a, r) { return a + (r.pr == null ? 0 : r.pr * r.auhQty); }, 0);
    $('stockSummary').innerHTML =
      '<div class="fact locf"><small>📍 ' + WS_NAME + ' (workshop)</small><b>' + dq.toLocaleString() + ' pcs</b><small>' + money(dv) + ' · ' + money(dv * AED_PER_EUR, 'AED') + ' · ' + money(dv * USD_PER_EUR, '$') + '</small></div>' +
      '<div class="fact locf auhf"><small>🏭 Abu Dhabi warehouse</small><b>' + ta.toLocaleString() + ' pcs</b><small>' + money(av) + ' · ' + money(av * AED_PER_EUR, 'AED') + ' · ' + money(av * USD_PER_EUR, '$') + '</small></div>' +
      '<div class="fact"><small>Parts shown</small><b>' + rows.length.toLocaleString() + '</b></div>' +
      '<div class="fact"><small>Total pieces</small><b>' + (tb + tt + tc).toLocaleString() + '</b></div>' +
      '<div class="fact"><small>Blue bins with stock</small><b>' + nB.toLocaleString() + '</b><small>' + tb.toLocaleString() + ' pcs</small></div>' +
      '<div class="fact"><small>White boxes with stock</small><b>' + nT.toLocaleString() + '</b><small>' + tt.toLocaleString() + ' pcs</small></div>' +
      (nC ? '<div class="fact"><small>Cartons with stock</small><b>' + nC.toLocaleString() + '</b><small>' + tc.toLocaleString() + ' pcs' + (ta ? ' · ' + ta.toLocaleString() + ' in Abu Dhabi' : '') + '</small></div>' : '') +
      '<div class="fact' + (rows.some(function (r) { return r.low; }) ? ' low' : '') + '"><small>Low stock</small><b>' + rows.filter(function (r) { return r.low; }).length + '</b></div>' +
      '<div class="fact"><small>Stock value' + (noPrice ? ' <a href="#" class="nplink" data-npl="1">(' + noPrice + ' parts have no price ›)</a>' : '') + '</small><b>' + money(tv) + '</b><small>' + money(tv * AED_PER_EUR, 'AED') + ' · ' + money(tv * USD_PER_EUR, '$') + '</small></div>';
    qsa('#stockSummary [data-npl]').forEach(function (b) { b.onclick = function (e) { e.preventDefault(); openPrices(true); }; });
    renderPriceBanner();
    var show = rows;   // all of them: nothing hidden
    var placesOf = function (r) { return r.bins.concat(r.totes, r.cartons).filter(function (l) { return num(l.qty) > 0; }); };
    var totPlaces = rows.reduce(function (a, r) { return a + placesOf(r).length; }, 0);
    if (booting()) { $('stockTable').innerHTML = '<tbody><tr><td>' + skelRows(8) + '</td></tr></tbody>'; return; }
    $('stockTable').innerHTML = '<thead><tr><th></th><th>SKU</th><th>Part</th><th>Kept in</th>' +
      '<th class="n" title="How many blue bins, white boxes and cartons hold this part">Bins / boxes</th>' +
      '<th class="n" title="Pieces in the blue picking bins (' + WS_NAME + ')">Pcs in bins</th>' +
      '<th class="n" title="All pieces in ' + WS_NAME + ': bins, white boxes and workshop cartons">' + WS_NAME + ' pcs</th>' +
      '<th class="n auhn" title="Pieces in cartons at the Abu Dhabi warehouse">Abu Dhabi pcs</th>' +
      '<th class="n" title="All pieces of this part">Total pcs</th>' +
      '<th class="n" title="Reorder level: the part shows LOW when the total is at or below this">Order at</th>' +
      '<th class="n">Value €</th></tr></thead><tbody>' +
      show.map(function (r) {
        var pl = placesOf(r), names = pl.map(function (l) { return l.loc; });
        return '<tr class="' + (r.low ? 'low' : '') + '" data-sku="' + esc(r.p.sku) + '"><td><span class="swatch sw-' + esc(r.p.model) + '" style="height:18px;display:block"></span></td>' +
          '<td class="mono">' + esc(codeOf(r.p)) + '</td><td>' + esc(r.p.name) + (r.low ? ' <span class="pill err">LOW</span>' : '') + '</td>' +
          '<td class="mono kept" title="' + esc(names.join(', ')) + '">' + esc(names.slice(0, 3).join(', ') + (names.length > 3 ? ' +' + (names.length - 3) : '') || '—') + '</td>' +
          '<td class="n">' + pl.length + '</td><td class="n bin">' + r.binQty + '</td><td class="n">' + r.dxbQty + '</td><td class="n auhn">' + (r.auhQty || '') + '</td><td class="n tot">' + r.total + '</td><td class="n mutedn">' + r.min + '</td>' +
          '<td class="n">' + (r.value == null ? '<span class="hint">—</span>' : r.value.toFixed(2)) + '</td></tr>';
      }).join('') + '</tbody><tfoot><tr><td></td><td colspan="3"><b>TOTAL · ' + rows.length.toLocaleString() + ' parts</b> <small>(' + nB + ' blue bins · ' + nT + ' white boxes' + (nC ? ' · ' + nC + ' cartons' : '') + ')</small></td>' +
      '<td class="n"><b>' + totPlaces.toLocaleString() + '</b></td><td class="n"><b>' + tb.toLocaleString() + '</b></td><td class="n"><b>' + dq.toLocaleString() + '</b></td><td class="n"><b>' + ta.toLocaleString() + '</b></td><td class="n"><b>' + (tb + tt + tc).toLocaleString() + '</b></td><td></td><td class="n"><b>' + tv.toFixed(2) + '</b></td></tr></tfoot>';
    qsa('#stockTable tbody tr').forEach(function (tr) { tr.onclick = function () { if (P[tr.dataset.sku]) partDetail(tr.dataset.sku); else toast('This part is not in the Parts list. Register it (Setup) or fix the box.', 'bad'); }; });
    var rr = reportRows(), rt = reportTotals(rr);
    var ck = stockCheck(rr);
    $('repSum').innerHTML = '<p class="rcheck' + (ck.ok && !ck.unknown && !ck.neg ? '' : ' warn') + '">' + esc(stockCheckText(ck)) + '</p>' + (rr.length ? '<details class="more" open><summary>Total per model and group (all stock)</summary><div class="tablewrap">' + repSummaryHtml(rr, rt).replace('<h2 class="rsumh">Summary · total per model and group</h2>', '') + '</div></details>' : '');
    dropAuhCols($('repSum'));
  }
  /* ---------------- BOXES: what is inside every blue bin and white box ----------------
   * One card per box: code, kind, model colour, total pieces, and each part inside (name, SKU, pieces).
   * Tap a part to open it; tap the QR to see the box's sticker. */
  var boxKind = '', boxModel = '', boxLimit = 60, boxNoStk = false;
  function boxModelOf(k, rows) {
    var m = /^(A200|C1|OK|UNI|SN1)-/.exec(k); if (m) return { A200: 'NB2', C1: 'NB3', OK: 'OK4', UNI: 'UNI', SN1: 'SN1' }[m[1]];
    var ms = {}; rows.forEach(function (l) { ms[P[l.sku].model] = 1; }); var keys = Object.keys(ms);
    return keys.length === 1 ? keys[0] : 'UNI';
  }
  /** Racks tab: every rack, how many boxes and pieces it holds, and per shelf what is in each box.  Tap a box to see it on the rack. */
  var rkOpen = {};
  /* ---- Export all racks: rack → shelf (bottom first) → place (left first) → box → parts and pieces.  Empty places are listed too. ---- */
  function shelfKindText(L, i) { var x = L[i]; return isTopLayer(L, i) ? 'small bins (stacked)' : x.t === 'TOTE' ? 'white boxes' : x.size === 'S' ? 'small blue bins' : x.size === 'M' ? 'medium blue bins' : 'blue bins'; }
  function rackExportData() {
    var m = mapData(), racks = m.racks.slice().sort(rackCmp);
    return racks.map(function (r) {
      var L = layersOf(r), occ = rackOcc(r.id), boxes = 0, pcs = 0;
      var shelves = L.map(function (x, i) {
        var places = [];
        for (var k = 1; k <= Math.max(1, num(x.n)); k++) {
          var loc = occ[(i + 1) + '/' + k] || '', rows = loc ? inBox(loc).filter(function (l) { return num(l.qty) !== 0; }) : [];
          if (loc) boxes++;
          rows.forEach(function (l) { pcs += num(l.qty); });
          places.push({ n: k, loc: loc, kind: loc ? KIND[kindOf(loc)].name : '', rows: rows });
        }
        return { n: i + 1, kind: shelfKindText(L, i), size: Math.max(1, num(x.n)), used: places.filter(function (q) { return q.loc; }).length, places: places };
      });
      return { r: r, no: rackNo(r), model: MAP_TAG[rackModelOf(r)] || MODEL_TAG[rackModelOf(r)] || '', shelves: shelves, boxes: boxes, pcs: pcs };
    });
  }
  function rackNoPlaceBoxes() {
    return Object.keys(BOXES).filter(function (k) { return !isCarton_(k) && !placeOf(k) && inBox(k).some(function (l) { return num(l.qty) > 0; }); }).sort();
  }
  $('rkCsv').onclick = function () {
    var data = rackExportData(); if (!data.length) return toast('No racks on the map yet', 'bad');
    var q = csvQ;
    var lines = [['Rack', 'Rack model', 'Shelf (1 = bottom)', 'Shelf type', 'Place (from the left)', 'Box', 'Box kind', 'Part', 'SKU', 'Model', 'Pieces'].join(',')];
    data.forEach(function (d) {
      d.shelves.forEach(function (sh) {
        sh.places.forEach(function (pl) {
          if (!pl.loc) { lines.push([d.no, d.model, sh.n, sh.kind, pl.n, '', 'empty place', '', '', '', ''].map(q).join(',')); return; }
          if (!pl.rows.length) { lines.push([d.no, d.model, sh.n, sh.kind, pl.n, pl.loc, pl.kind, '(empty box)', '', '', 0].map(q).join(',')); return; }
          pl.rows.forEach(function (l) { var pt = P[l.sku] || { name: '⚠ Unknown part ' + l.sku, model: '' };
            lines.push([d.no, d.model, sh.n, sh.kind, pl.n, pl.loc, pl.kind, pt.name, P[l.sku] ? codeOf(pt) : l.sku, MODEL_TAG[pt.model] || pt.model, num(l.qty)].map(q).join(',')); });
        });
        lines.push([d.no, '', sh.n, 'SHELF TOTAL', sh.used + ' of ' + sh.size + ' places used', '', '', '', '', '', sh.places.reduce(function (a, pl) { return a + pl.rows.reduce(function (b, l) { return b + num(l.qty); }, 0); }, 0)].map(q).join(','));
      });
      lines.push([d.no, d.model, '', 'RACK TOTAL', d.shelves.length + ' shelves', d.boxes + ' boxes', '', '', '', '', d.pcs].map(q).join(','));
      lines.push('');
    });
    var np = rackNoPlaceBoxes();
    if (np.length) {
      lines.push(['BOXES WITH NO PLACE ON A RACK'].join(','));
      np.forEach(function (k) { inBox(k).filter(function (l) { return num(l.qty) > 0; }).forEach(function (l) { var pt = P[l.sku];
        lines.push(['(none)', '', '', '', '', k, KIND[kindOf(k)].name, pt.name, codeOf(pt), MODEL_TAG[pt.model] || pt.model, num(l.qty)].map(q).join(',')); }); });
      lines.push('');
    }
    var tb = data.reduce(function (a, d) { return a + d.boxes; }, 0), tp = data.reduce(function (a, d) { return a + d.pcs; }, 0);
    lines.push(['ALL RACKS', data.length + ' racks', '', '', '', tb + ' boxes', '', '', '', '', tp].map(q).join(','));
    lines.push(['Report date', today(), 'Made by', cfg.user || ''].map(q).join(','));
    var blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'Racks ' + today() + '.csv';
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast('Racks exported: ' + data.length + ' racks, ' + tb + ' boxes', 'good');
  };
  /** Excel file: an "All racks" tab, then one tab per rack (rack01, rack02 …), then "No place". */
  function rackSheetName(no, used) {
    var m = /^R0*(\d+)$/i.exec(String(no)), n = m ? 'rack' + ('0' + m[1]).slice(-2) : String(no || 'rack');
    n = n.replace(/[\\\/\?\*\[\]:]/g, '-').slice(0, 31); var b = n, k = 2; while (used[n]) n = (b + ' (' + (k++) + ')').slice(0, 31); used[n] = 1; return n;
  }
  $('rkXlsx').onclick = function () {
    var data = rackExportData(); if (!data.length) return toast('No racks on the map yet', 'bad');
    var btn = this; btn.disabled = true;
    loadScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js').then(function () {
      var X = window.XLSX, wb = X.utils.book_new(), used = { 'All racks': 1, 'No place': 1 };
      var tb = data.reduce(function (a, d) { return a + d.boxes; }, 0), tp = data.reduce(function (a, d) { return a + d.pcs; }, 0);
      var names = data.map(function (d) { return rackSheetName(d.no, used); });
      // first tab: every rack in one line
      var sum = [['Racks · ' + today()], [], ['Rack', 'Tab', 'Model', 'Shelves', 'Places', 'Boxes', 'Pieces']];
      data.forEach(function (d, i) { sum.push([d.no, names[i], d.model, d.shelves.length, d.shelves.reduce(function (a, sh) { return a + sh.size; }, 0), d.boxes, d.pcs]); });
      sum.push([]); sum.push(['ALL RACKS', '', '', '', '', tb, tp]); sum.push([]); sum.push(['Made by', cfg.user || '', '', 'Date', today()]);
      var ws0 = X.utils.aoa_to_sheet(sum); ws0['!cols'] = [{ wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 9 }, { wch: 9 }, { wch: 9 }, { wch: 10 }];
      X.utils.book_append_sheet(wb, ws0, 'All racks');
      // one tab per rack
      data.forEach(function (d, i) {
        var rows = [['Rack ' + d.no + (d.model ? ' · ' + d.model : '') + ' · ' + d.shelves.length + ' shelves · ' + d.boxes + ' boxes · ' + d.pcs + ' pcs'], [],
          ['Shelf (1 = bottom)', 'Shelf type', 'Place (from left)', 'Box', 'Box kind', 'Part', 'SKU', 'Model', 'Pieces']];
        d.shelves.forEach(function (sh) {   // shelf 1 (bottom) first, then 2, 3 …
          sh.places.forEach(function (pl) {
            if (!pl.loc) return rows.push([sh.n, sh.kind, pl.n, '', 'empty place', '', '', '', '']);
            if (!pl.rows.length) return rows.push([sh.n, sh.kind, pl.n, pl.loc, pl.kind, '(empty box)', '', '', 0]);
            pl.rows.forEach(function (l) { var pt = P[l.sku] || { name: '⚠ Unknown part ' + l.sku, model: '' };
              rows.push([sh.n, sh.kind, pl.n, pl.loc, pl.kind, pt.name, P[l.sku] ? codeOf(pt) : l.sku, MODEL_TAG[pt.model] || pt.model || '', num(l.qty)]); });
          });
          rows.push(['Shelf ' + sh.n + ' total', '', sh.used + ' of ' + sh.size + ' used', '', '', '', '', '', sh.places.reduce(function (a, pl) { return a + pl.rows.reduce(function (b, l) { return b + num(l.qty); }, 0); }, 0)]);
          rows.push([]);
        });
        rows.push(['RACK TOTAL', '', '', d.boxes + ' boxes', '', '', '', '', d.pcs]);
        var ws = X.utils.aoa_to_sheet(rows);
        ws['!cols'] = [{ wch: 16 }, { wch: 20 }, { wch: 15 }, { wch: 14 }, { wch: 11 }, { wch: 42 }, { wch: 14 }, { wch: 10 }, { wch: 8 }];
        X.utils.book_append_sheet(wb, ws, names[i]);
      });
      var np = rackNoPlaceBoxes();
      if (np.length) {
        var nr = [['Boxes with no place on a rack'], [], ['Box', 'Box kind', 'Part', 'SKU', 'Model', 'Pieces']];
        np.forEach(function (k) { inBox(k).filter(function (l) { return num(l.qty) > 0; }).forEach(function (l) { var pt = P[l.sku];
          nr.push([k, KIND[kindOf(k)].name, pt.name, codeOf(pt), MODEL_TAG[pt.model] || pt.model, num(l.qty)]); }); });
        var wn = X.utils.aoa_to_sheet(nr); wn['!cols'] = [{ wch: 14 }, { wch: 11 }, { wch: 42 }, { wch: 14 }, { wch: 10 }, { wch: 8 }];
        X.utils.book_append_sheet(wb, wn, 'No place');
      }
      X.writeFile(wb, 'Racks ' + today() + '.xlsx');
      toast('Excel saved: ' + data.length + ' racks, one tab each', 'good');
    }).catch(function () { toast('The Excel export needs internet the first time. Try again, or use CSV.', 'bad'); })
      .then(function () { btn.disabled = false; });
  };
  $('rkPdf').onclick = function () {
    var data = rackExportData(); if (!data.length) return toast('No racks on the map yet', 'bad');
    var tb = data.reduce(function (a, d) { return a + d.boxes; }, 0), tp = data.reduce(function (a, d) { return a + d.pcs; }, 0);
    $('printArea').innerHTML = '<div class="rep rkrep"><h1>Racks · ' + esc(today()) + '</h1><p class="rsum"><b>' + data.length + '</b> racks · <b>' + tb + '</b> boxes · <b>' + tp.toLocaleString() + '</b> pcs · made by ' + esc(cfg.user || '') + '</p>' +
      data.map(function (d) {
        return '<section class="rkp"><h2>Rack ' + esc(d.no) + (d.model ? ' · ' + esc(d.model) : '') + ' <small>' + d.shelves.length + ' shelves · ' + d.boxes + ' boxes · ' + d.pcs.toLocaleString() + ' pcs</small></h2>' +
          '<table><thead><tr><th>Shelf</th><th>Place</th><th>Box</th><th>Part</th><th>SKU</th><th class="n">Pcs</th></tr></thead><tbody>' +
          d.shelves.map(function (sh) {   // shelf 1 (bottom) first, then 2, 3 …
            var spcs = sh.places.reduce(function (a, pl) { return a + pl.rows.reduce(function (b, l) { return b + num(l.qty); }, 0); }, 0);
            return '<tr class="sh"><td colspan="5"><b>Shelf ' + sh.n + (sh.n === 1 ? ' (bottom)' : '') + '</b> · ' + esc(sh.kind) + ' · ' + sh.used + ' of ' + sh.size + ' places used</td><td class="n"><b>' + spcs + '</b></td></tr>' +
              sh.places.map(function (pl) {
                if (!pl.loc) return '<tr class="emp"><td></td><td>' + pl.n + '</td><td colspan="4"><i>empty place</i></td></tr>';
                if (!pl.rows.length) return '<tr><td></td><td>' + pl.n + '</td><td class="mono">' + esc(pl.loc) + '</td><td colspan="3"><i>empty ' + esc(pl.kind.toLowerCase()) + '</i></td></tr>';
                return pl.rows.map(function (l, i) { var pt = P[l.sku] || { name: '⚠ Unknown part ' + l.sku };
                  return '<tr><td></td><td>' + (i ? '' : pl.n) + '</td><td class="mono">' + (i ? '' : esc(pl.loc)) + '</td><td>' + esc(pt.name) + '</td><td class="mono">' + esc(P[l.sku] ? codeOf(pt) : l.sku) + '</td><td class="n">' + num(l.qty) + '</td></tr>'; }).join('');
              }).join('');
          }).join('') + '</tbody></table></section>';
      }).join('') +
      (function () { var np = rackNoPlaceBoxes(); return np.length ? '<section class="rkp"><h2>Boxes with no place on a rack <small>' + np.length + '</small></h2><table><tbody>' + np.map(function (k) {
        return inBox(k).filter(function (l) { return num(l.qty) > 0; }).map(function (l, i) { var pt = P[l.sku]; return '<tr><td class="mono">' + (i ? '' : esc(k)) + '</td><td>' + esc(pt.name) + '</td><td class="mono">' + esc(codeOf(pt)) + '</td><td class="n">' + num(l.qty) + '</td></tr>'; }).join(''); }).join('') + '</tbody></table></section>' : ''; })() +
      '</div>';
    toast('In the print window choose "Save as PDF"', 'good');
    setTimeout(function () { window.print(); }, 300);
  };
  function renderRacks() {
    var m = mapData(), q = $('rkSearch').value.trim().toLowerCase(), words = q ? q.split(/\s+/) : [];
    var byRack = {}, noPlace = [];
    Object.keys(BOXES).forEach(function (k) {
      var rows = inBox(k); if (isCarton_(k) || !(BOXES[k] || []).length) return;   // cartons are in the Shipments tab; empty boxes stay listed   // cartons are in the Shipments tab
      var pl = placeOf(k), b = { loc: k, rows: rows, pl: pl, pcs: rows.reduce(function (a, r) { return a + num(r.qty); }, 0) };
      if (pl && rackOn(m, pl.rack)) (byRack[pl.rack] = byRack[pl.rack] || []).push(b); else noPlace.push(b);
    });
    var hay = function (b) { return (b.loc + ' ' + b.rows.map(function (r) { var p = P[r.sku]; return p.name + ' ' + codeOf(p) + ' ' + p.sku; }).join(' ')).toLowerCase(); };
    var match = function (b) { var h = hay(b); return words.every(function (w) { return h.indexOf(w) >= 0; }); };
    var racks = m.racks.slice().sort(rackCmp);
    var totB = 0, totP = 0, shown = 0;
    var boxRow = function (b) {
      return '<div class="rkrow"><button type="button" class="rkbox" data-rkw="' + esc(b.loc) + '"><span class="mono">' + (b.pl ? '<small style="color:var(--mute)">' + b.pl.slot + '·</small> ' : '') + esc(b.loc) + '</span><span class="rkparts">' +
        (b.rows.length ? b.rows.map(function (r) { var p = P[r.sku]; return '<div>' + esc(p.name) + ' <small class="mono" style="color:var(--mute)">' + esc(codeOf(p)) + '</small> · <b>' + num(r.qty) + ' pcs</b></div>'; }).join('') : '<div><i style="color:var(--mute)">Empty box</i></div>') + '</span></button><button type="button" class="rkmv" data-rkm="' + esc(b.loc) + '" title="Move or swap this box">⇄<small>Move</small></button>' + (isSup() ? '<button type="button" class="rkmv rkdel" data-rkd="' + esc(b.loc) + '" title="Delete this box"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> <small>Delete</small></button>' : '') + '</div>';
    };
    var html = racks.map(function (r) {
      var boxes = (byRack[r.id] || []).sort(function (a, b) { return b.pl.shelf - a.pl.shelf || a.pl.slot - b.pl.slot; });
      var pcs = boxes.reduce(function (a, b) { return a + b.pcs; }, 0), L = layersOf(r), cap = L.reduce(function (a, x) { return a + Math.max(1, num(x.n)); }, 0);
      totB += boxes.length; totP += pcs;
      var nameHit = words.length && words.every(function (w) { return (String(rackNo(r)) + ' ' + (r.name || '') + ' ' + (MAP_TAG[rackModelOf(r)] || '')).toLowerCase().indexOf(w) >= 0; });
      var list = words.length && !nameHit ? boxes.filter(match) : boxes;
      if (words.length && !nameHit && !list.length) return '';
      shown++;
      var parts = {}; boxes.forEach(function (b) { b.rows.forEach(function (x) { parts[x.sku] = 1; }); });
      var shelves = '';
      for (var s = L.length; s >= 1; s--) {
        var on = list.filter(function (b) { return b.pl.shelf === s; });
        if (words.length && !nameHit && !on.length) continue;
        shelves += '<div class="rkshelf"><h4>Shelf ' + s + (s === 1 ? ' (bottom)' : '') + ' · ' + (isTopLayer(L, s - 1) ? 'small bins (stacked)' : L[s - 1].t === 'TOTE' ? 'white boxes' : L[s - 1].size === 'S' ? 'small blue bins' : L[s - 1].size === 'M' ? 'medium blue bins' : 'blue bins') + ' · ' + on.length + ' of ' + L[s - 1].n + ' used</h4>' +
          on.map(boxRow).join('') + '</div>';
      }
      var open = rkOpen[r.id] || (words.length > 0);
      return '<details class="rkcard" data-rk="' + esc(r.id) + '" style="border-left-color:' + mkCol(rackModelOf(r)) + '"' + (open ? ' open' : '') + '><summary><span class="rkn">' + esc(rackNo(r)) + '</span>' +
        '<span class="rkm"><b>' + esc(r.name || (MAP_TAG[rackModelOf(r)] || mkTag(rackModelOf(r)) || 'Rack')) + '</b><br>' + L.length + ' shelves · ' + Object.keys(parts).length + ' different parts</span>' +
        '<span class="rkst"><b>' + boxes.length + '</b>box' + (boxes.length === 1 ? '' : 'es') + ' of ' + cap + '<br>' + pcs + ' pcs</span></summary>' + (open ? '<div class="rkpic' + (rkEdit[r.id] ? ' editing' : '') + '" data-rkp="' + esc(r.id) + '"><h4>' + '<button type="button" class="pvbtn rkedbtn' + (rkEdit[r.id] ? ' on' : '') + '" style="float:right;margin-right:6px" data-rked="' + esc(r.id) + '">' + (rkEdit[r.id] ? '✅ Done editing' : '✏ Edit boxes') + '</button>' + (isSup() ? '<button type="button" class="pvbtn" style="float:right" data-rke="' + esc(r.id) + '"><svg class="ic" aria-hidden="true"><use href="#i-edit"/></svg> Edit shelves</button><button type="button" class="pvbtn" style="float:right;margin-right:6px" data-rksw="' + esc(r.id) + '">⇄ Swap all boxes with…</button>' + (boxes.length ? '<button type="button" class="pvbtn" style="float:right;margin-right:6px;color:var(--red-ink)" data-rkclr="' + esc(r.id) + '">🧹 Clear rack</button>' : '') : '') + 'Rack ' + esc(rackNo(r)) + ' from the front' + (MAP_TAG[rackModelOf(r)] ? ' · ' + esc(MAP_TAG[rackModelOf(r)]) : '') + '</h4>' + rackSvg(r, null, '', rackOcc(r.id)) + '<div class="rkinfo"></div>' + (rkEdit[r.id] ? '<p class="rkedbar">✏ <b>Editing rack ' + esc(rackNo(r)) + '</b> · drag a box onto another spot to swap them · <b>Ctrl</b> + click picks boxes one by one, <b>Shift</b> + click a straight line · then <b>💾 Save</b>. Tap <b>✅ Done editing</b> when finished.</p>' : '<p class="hint"><b>Tap</b> a box to see what is in it. To move boxes, tap <b>✏ Edit boxes</b> first.</p>') + '</div>' : '') + shelves + '</details>';
    }).join('');
    var np = words.length ? noPlace.filter(match) : noPlace;
    if (np.length) html += '<details class="rkcard"' + (rkOpen.__none || words.length ? ' open' : '') + ' data-rk="__none"><summary><span class="rkn">?</span><span class="rkm"><b>Boxes with no place on a rack</b><br>Tap one to set its place</span><span class="rkst"><b>' + np.length + '</b>boxes</span></summary><div class="rkshelf">' + np.map(boxRow).join('') + '</div></details>';
    $('rkSummary').innerHTML = '<b>' + m.racks.length + '</b> racks · <b>' + totB + '</b> boxes on racks · <b>' + totP + '</b> pcs' + (noPlace.length ? ' · ' + noPlace.length + ' boxes with no place' : '');
    $('rkList').innerHTML = html || '<p class="hint empty">Nothing matches. Try a rack number, box code or part name.</p>';
    qsa('#rkList details[data-rk]').forEach(function (d) { d.addEventListener('toggle', function () { var was = !!rkOpen[d.dataset.rk]; rkOpen[d.dataset.rk] = d.open; if (d.open && !was && !d.querySelector('.rkpic') && d.dataset.rk !== '__none') renderRacks(); }); });
    qsa('#rkList [data-rksw]').forEach(function (b) { b.onclick = function (e) { e.stopPropagation(); askSwapRacks(b.dataset.rksw); }; });
    qsa('#rkList [data-rkclr]').forEach(function (b) { b.onclick = function (e) { e.stopPropagation(); askClearRack(b.dataset.rkclr); }; });
    qsa('#rkList [data-rke]').forEach(function (b) { b.onclick = function (e) { e.stopPropagation(); editRackShelves(b.dataset.rke); }; });
    qsa('#rkList [data-rked]').forEach(function (b) { b.onclick = function (e) {
      e.stopPropagation(); var id = b.dataset.rked; rkEdit[id] = !rkEdit[id];
      if (!rkEdit[id] && rkPick.rack === id) resetPick();
      toast(rkEdit[id] ? 'Editing rack ' + rackNoOf(id) + ': drag boxes to move them' : 'Rack ' + rackNoOf(id) + ' locked. Boxes can no longer be moved by accident.' + (Object.keys(dragDraft).length ? ' Remember 💾 Save.' : ''), 'good');
      renderRacks();
    }; });
    qsa('#rkList .rkpic').forEach(function (pc) {   // tap a box in the front view
      var r = rackOn(m, pc.dataset.rkp), svg = pc.querySelector('svg'); if (!r || !svg) return;
      rackDrag(svg, r, { onTap: function (box, hit) { rkShown[r.id] = box ? { box: box } : { hit: hit }; markTapped(); if (box) showBoxInfo(pc.querySelector('.rkinfo'), box, true, renderRacks); else showSpotInfo(pc.querySelector('.rkinfo'), r, hit, renderRacks); }, after: function () { renderAll(); } });
      var was = rkShown[r.id];   // keep what was tapped open after a refresh
      if (was && was.box && BOXES[was.box]) showBoxInfo(pc.querySelector('.rkinfo'), was.box, true, renderRacks, true);
      else if (was && was.hit && !rackOcc(r.id)[was.hit.shelf + '/' + was.hit.slot]) { var el0 = pc.querySelector('.rkinfo'); el0.innerHTML = emptySpotHtml(r, was.hit); qsa('[data-rms]', el0).forEach(function (b) { b.onclick = function () { var a = b.dataset.rms.split('/'); removeEmptySpot(a[0], Number(a[1]), Number(a[2]), renderRacks); }; }); }
    });
    qsa('#rkList [data-rkw]').forEach(function (b) { b.onclick = function () { whereBox(b.dataset.rkw); }; });
    qsa('#rkList [data-rkd]').forEach(function (b) { b.onclick = function () { askDeleteBox(b.dataset.rkd); }; });
    qsa('#rkList [data-rkm]').forEach(function (b) { b.onclick = function () { askMove(b.dataset.rkm, renderRacks); }; });   // any rack, shelf, box; a taken spot swaps the two
  }
  $('rkSearch').addEventListener('input', renderRacks);

  /* ---- Shipments: receive a PO / TO into cartons, keep them aside (workshop) or at the Abu Dhabi warehouse, then spread them into boxes ---- */
  var shSite = 'ALL';
  function cartonsNow() {
    return Object.keys(BOXES).filter(function (k) { return isCarton_(k); }).map(function (k) {
      var rows = inBox(k), st = siteOf(k), doc = ((BOXES[k] || [])[0] || {}).notes || '';
      return { loc: k, rows: rows, st: st, doc: doc, pcs: rows.reduce(function (a, r) { return a + num(r.qty); }, 0) };
    });
  }
  function nextCarton(extra) {
    var mx = num(boxHigh()['CT-']); Object.keys(BOXES).concat(extra || []).forEach(function (k) { var m = /^CT-(\d+)$/.exec(k); if (m) mx = Math.max(mx, Number(m[1])); });
    return 'CT-' + ('000' + (mx + 1)).slice(-4);
  }
  /* ---------------- INCOMING: invoices expected soon (a reminder, no stock yet) ----------------
   * Shared setting 'incoming'.  Invoice pages are saved as photos (ids INC-…), so every phone can open them. */
  /** What is still to come on an invoice: its lines minus what was received from it. */
  function incLeft(x) { var rcv = x.rcv || {}; return (x.lines || []).map(function (l) { return { sku: l.sku, qty: l.qty - (rcv[l.sku] || 0) }; }).filter(function (l) { return l.qty > 0; }); }
  function incLinesHtml(x) {
    if (!(x.lines || []).length) return '';
    var rcv = x.rcv || {}, tot = 0, got = 0;
    var rows = x.lines.map(function (l) { var p = P[l.sku], g = Math.min(rcv[l.sku] || 0, l.qty), done = (rcv[l.sku] || 0) >= l.qty; tot += l.qty; got += g;
      return '<div class="incln' + (done ? ' done' : '') + '"><span>' + (done ? '✅ ' : '') + esc(p ? p.name : l.sku) + '</span><b>' + (rcv[l.sku] || 0) + ' / ' + l.qty + '</b></div>'; }).join('');
    return '<div class="inclines"><div class="incprog"><i style="width:' + Math.round(100 * got / Math.max(1, tot)) + '%"></i></div><small>' + got + ' of ' + tot + ' pcs received</small>' + rows + '</div>';
  }
  function incList() {
    var row = (snap.settings || []).filter(function (r) { return r.key === 'incoming'; })[0], v = [];
    try { v = row ? JSON.parse(row.value) || [] : []; } catch (e) { v = []; }
    // an invoice whose number was already received as a shipment counts as received (also the ones received before 3.86)
    var got = {}; (snap.shipments || []).forEach(function (sh) { got[String(sh.doc_no || '').trim().toUpperCase()] = sh; });
    v = v.map(function (x) { var sh = !x.got && !x.part && x.ref && got[String(x.ref).trim().toUpperCase()]; return sh ? Object.assign({}, x, { got: String(sh.received_date || today()), got_by: sh.received_by || '' }) : x; });
    return v.sort(function (a, b) { return a.eta.localeCompare(b.eta); });
  }
  function incSave(list, msg) {   // shortcut: the whole list is saved at once, so two supervisors editing in the same second can overwrite each other; fine for one office
    var json = JSON.stringify(list);
    return api('saveSetting', { key: 'incoming', value: json }).then(function () {
      var row = (snap.settings = snap.settings || []).filter(function (x) { return x.key === 'incoming'; })[0];
      if (row) row.value = json; else snap.settings.push({ key: 'incoming', value: json, by: cfg.user });
      toast(msg, 'good'); renderShip(); refresh();
    });
  }
  function incWhen(eta) {
    var d = dayDiff(today(), eta);
    return d < 0 ? { t: Math.abs(d) + ' day' + (d === -1 ? '' : 's') + ' late', c: 'late' } : d === 0 ? { t: 'due today', c: 'soon' } : { t: 'in ' + d + ' day' + (d === 1 ? '' : 's'), c: d <= 3 ? 'soon' : '' };
  }
  function renderIncBanner() {   // invoices whose expected date has come: due today or late
    var L = incList().filter(function (x) { return !x.got && dayDiff(today(), x.eta) <= 0; }), n = L.length;
    $('incBanner').innerHTML = n ? '<button type="button" class="orderbar incbarn" id="incDue"><b>🚚 ' + (n === 1 ? esc(L[0].ref || 'An incoming invoice') + ' is ' + incWhen(L[0].eta).t : n + ' incoming invoices are due or late') + '</b><span>' + esc(L.map(function (x) { return (x.ref || 'invoice') + ' · ' + incWhen(x.eta).t; }).slice(0, 3).join(' · ')) + '</span><i>Shipments ›</i></button>' : '';
    if (n) $('incDue').onclick = function () { bellClose(); showTab('ship'); setTimeout(function () { $('incBox').scrollIntoView({ block: 'start' }); }, 100); };
  }
  function renderIncoming() {
    var all = incList(), L = all.filter(function (x) { return !x.got; }), H = all.filter(function (x) { return x.got; }).sort(function (a, b) { return b.got.localeCompare(a.got); });
    var card = function (x) {
        var w = incWhen(x.eta);
        return '<div class="inccard ' + (x.got ? '' : w.c) + '"><div class="incmain"><b>' + esc(x.ref || 'Invoice') + '</b>' + (x.supplier ? ' · ' + esc(x.supplier) : '') +
          (x.got ? '<div class="incwhen"><span class="incbadge">✅ Received</span> ' + esc(x.got) + (x.got_by ? ' by ' + esc(x.got_by) : '') + ' · expected ' + esc(x.eta) + '</div>' :
          '<div class="incwhen"><span class="incbadge">' + esc(w.t) + '</span> expected ' + esc(x.eta) + '</div>' + (x.part ? '<div class="incwhen"><span class="incbadge">📦 Partly received</span> ' + x.part + ' time' + (x.part === 1 ? '' : 's') + ', last ' + esc(x.part_last || '') + '</div>' : '')) +
          (x.note ? '<div class="incnote">' + esc(x.note) + '</div>' : '') + incLinesHtml(x) + '<small>Added by ' + esc(x.by || '-') + ' · ' + esc(x.added || '') + '</small></div>' +
          ((x.pages || []).length ? '<div class="incpages">' + x.pages.map(function (ids, i) { return '<button type="button" class="incpg" data-inc="' + esc(x.id) + '" data-pgi="' + i + '" data-incpg="' + esc(ids) + '" data-photo="' + esc(ids.split(',')[0]) + '" data-pv="1" title="Invoice page ' + (i + 1) + '"></button>'; }).join('') + '</div>' : '') +
          (x.got ? '' : '<div class="incbtns"><button type="button" class="pvbtn" data-incrcv="' + esc(x.id) + '"><svg class="ic" aria-hidden="true"><use href="#i-boxes"/></svg> It arrived: receive it</button><button type="button" class="pvbtn" data-incgot="' + esc(x.id) + '"><svg class="ic" aria-hidden="true"><use href="#i-check"/></svg> Already received</button>' + (isSup() ? '<button type="button" class="pvbtn" data-incdel="' + esc(x.id) + '"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Remove</button>' : '') + '</div>') + '</div>';
    };
    $('incBox').innerHTML = '<div class="inchead"><h3>🚚 Incoming soon' + (L.length ? ' <span class="inccount">' + L.length + '</span>' : '') + '</h3>' +
      (isSup() ? '<button type="button" class="pvbtn" id="incAdd"><svg class="ic" aria-hidden="true"><use href="#i-plus"/></svg> Add an invoice</button>' : '') + '</div>' +
      (L.length ? L.map(card).join('') : '<p class="hint empty">Nothing expected. ' + (isSup() ? 'Tap <b>＋ Add an invoice</b> when an order is on the way, as a reminder.' : '') + '</p>') +
      (H.length ? '<details class="inchist"><summary>✅ Received invoices (' + H.length + ')</summary>' + H.slice(0, 60).map(card).join('') + '</details>' : '');
    if ($('incAdd')) $('incAdd').onclick = askIncoming;
    qsa('#incBox [data-incpg]').forEach(function (b) { b.onclick = function () {
      var x = incList().filter(function (y) { return y.id === b.dataset.inc; })[0], i = Number(b.dataset.pgi), strips = function () { incShow(b.dataset.incpg.split(',')); };
      var fi = x && x.fileOf ? x.fileOf[i] : null, file = fi != null && x.files ? x.files[fi] : null;
      if (!file) return strips();
      var pageNo = x.fileOf.slice(0, i + 1).filter(function (v) { return v === fi; }).length;   // which page of that file
      incOpenFile(file, pageNo, strips);
    }; });
    qsa('#incBox [data-incrcv]').forEach(function (b) { b.onclick = function () {
      var x = incList().filter(function (y) { return y.id === b.dataset.incrcv; })[0]; if (!x) return;
      // once saved, it has arrived: move it to Received invoices (history)
      openReceive({ doc_no: x.ref, supplier: x.supplier, notes: x.note, lines: incLeft(x) }, function (all, cts) { incSave(incList().map(function (y) {
        if (y.id !== x.id) return y;
        var rcv = Object.assign({}, y.rcv || {}); (cts || []).forEach(function (c) { (c.lines || []).forEach(function (l) { rcv[l.sku] = (rcv[l.sku] || 0) + l.qty; }); });
        return all ? Object.assign({}, y, { rcv: rcv, got: today(), got_by: cfg.user }) : Object.assign({}, y, { rcv: rcv, part: (y.part || 0) + 1, part_last: today() }); }), all ? 'Moved to Received invoices' : 'Saved. The invoice stays in Incoming soon for the rest.').catch(function () { toast('Shipment saved, but the invoice is still in Incoming soon. Try again later.', 'bad'); }); });
    }; });
    qsa('#incBox [data-incgot]').forEach(function (b) { b.onclick = function () {   // received earlier without the button: just move it to history, stock does not change
      var id = b.dataset.incgot;
      incSave(incList().map(function (y) { return y.id === id ? Object.assign({}, y, { got: today(), got_by: cfg.user }) : y; }), 'Moved to Received invoices').catch(function (e) { toast(e.business ? e.message : 'Needs a connection. Try again.', 'bad'); });
    }; });
    qsa('#incBox [data-incdel]').forEach(function (b) { b.onclick = function () {
      var x = incList().filter(function (y) { return y.id === b.dataset.incdel; })[0]; if (!x) return;
      modal('<h3>Remove ' + esc(x.ref || 'this invoice') + ' from Incoming soon?</h3><p class="hint">Do this when it has arrived (or was cancelled). Stock does not change.</p><div class="btns"><button class="big" data-x="no">Cancel</button><button class="big bad" data-x="yes"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Remove</button></div>',
        function (k) { if (k === 'yes') incSave(incList().filter(function (y) { return y.id !== x.id; }), 'Removed from Incoming soon').catch(function (e) { toast(e.business ? e.message : 'Needs a connection. Try again.', 'bad'); }); });
    }; });
    fillPhotos();
  }
  /** A page (photo or PDF page) made small enough to save: under 49 000 characters, still readable. */
  /** One invoice page cut into strips top to bottom, each small enough to save (under 49 000 characters).
   *  Text pictures compress badly: a readable page is 120-200 KB, so it is saved as several strips and shown stacked. */
  function incStrips(dataUrl) {
    return new Promise(function (ok) {
      var img = new Image();
      img.onload = function () {
        var W = Math.min(1100, img.width), sc = W / img.width, H = Math.round(img.height * sc), out = [], y = 0, h = 420;
        while (y < H && out.length < 16) {
          var hh = Math.min(h, H - y), c = document.createElement('canvas'); c.width = W; c.height = hh;
          var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, hh); g.drawImage(img, 0, -y, W, H);
          var d = c.toDataURL('image/jpeg', .6);
          if (d.length >= 49000 && h > 60) { h = Math.round(h / 2); continue; }   // too big: a thinner strip
          if (d.length < 49000) out.push(d);
          y += hh; h = 420;
        }
        ok(out);
      };
      img.onerror = function () { ok([]); };
      img.src = dataUrl;
    });
  }
  var incFileMem = {};   // shortcut: originals are kept for this session only, so each opens again from the server after a restart
  function incOpenFile(file, page, fallback) {
    var o = document.createElement('div'); o.className = 'photoBig incview incfile';
    o.innerHTML = '<div class="incbar"><b>' + esc(file.name || 'Invoice') + '</b><a class="pvbtn" id="incDl">⬇ Save file</a><button type="button" class="pvbtn" id="incX">✕ Close</button></div><div class="incstack"><p class="incwait">Opening the invoice…</p></div>';
    o.onclick = function (e) { if (e.target === o) o.remove(); };
    document.body.appendChild(o);
    var esc2 = function (e) { if (e.key === 'Escape') { o.remove(); document.removeEventListener('keydown', esc2); } }; document.addEventListener('keydown', esc2);
    o.querySelector('#incX').onclick = function () { o.remove(); };
    var stack = o.querySelector('.incstack');
    (incFileMem[file.id] ? Promise.resolve(incFileMem[file.id]) : api('file', { id: file.id }).then(function (r) { return (incFileMem[file.id] = r); })).then(function (r) {
      var bin = atob(r.data), u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      var url = URL.createObjectURL(new Blob([u8], { type: r.mime })), dl = o.querySelector('#incDl'); dl.href = url; dl.download = r.name || 'invoice';
      if (!/pdf/.test(r.mime)) { stack.innerHTML = '<img alt="">'; stack.firstChild.src = url; return; }
      return loadScript('https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js').then(function () {
        var lib = window.pdfjsLib; lib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
        return lib.getDocument({ data: u8 }).promise;
      }).then(function (pdf) {
        stack.innerHTML = ''; var px = Math.min(2400, Math.round(stack.clientWidth * (window.devicePixelRatio || 1) * 2)), chain = Promise.resolve();
        for (var k = 1; k <= pdf.numPages; k++) (function (k) { chain = chain.then(function () { return pdf.getPage(k); }).then(function (pg) {
          var v1 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: px / v1.width }), c = document.createElement('canvas');
          c.width = Math.round(vp.width); c.height = Math.round(vp.height); stack.appendChild(c);
          return pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.then(function () { if (k === page && k > 1) c.scrollIntoView(); });
        }); })(k);
        return chain;
      });
    }).catch(function (e) {
      o.remove();
      if (fallback) { toast((e && e.business ? e.message : 'The original needs a connection') + '. Showing the saved copy.', 'bad'); fallback(); }
      else toast(e && e.business ? e.message : 'Opening the invoice needs a connection', 'bad');
    });
  }
  function incShow(ids) {   // all strips of one page, stacked; scroll to read, tap to close
    Promise.all(ids.map(getPhoto)).then(function (list) {
      if (list.some(function (d) { return !d; })) return toast('That page needs a connection to open', 'bad');
      var o = document.createElement('div'); o.className = 'photoBig incview';
      o.innerHTML = '<div class="incstack">' + list.map(function () { return '<img alt="">'; }).join('') + '</div>';
      qsa('img', o).forEach(function (im, i) { im.src = list[i]; });
      o.onclick = function () { o.remove(); }; document.body.appendChild(o);
    });
  }
  function incPdfPages(file) {   // the first 6 pages of a PDF as pictures (pdf.js loaded only when needed)
    var base = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/';
    return loadScript(base + 'pdf.min.js').then(function () {
      var lib = window.pdfjsLib; lib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
      return file.arrayBuffer().then(function (buf) { return lib.getDocument({ data: buf }).promise; });
    }).then(function (pdf) {
      var out = [], n = Math.min(6, pdf.numPages), chain = Promise.resolve();
      for (var k = 1; k <= n; k++) (function (k) { chain = chain.then(function () { return pdf.getPage(k); }).then(function (pg) {
        var v1 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: 1600 / Math.max(v1.width, v1.height) }), c = document.createElement('canvas');
        c.width = vp.width; c.height = vp.height; var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        return pg.render({ canvasContext: g, viewport: vp }).promise.then(function () { out.push(c.toDataURL('image/jpeg', .9)); });
      }); })(k);
      return chain.then(function () { return out; });
    });
  }
  function askIncoming() {
    var f = { ref: '', supplier: '', days: 10, eta: '', note: '', pages: [], fileOf: [], files: [], lines: [{ t: '', q: '' }] }, busy = false, redraw = false;
    var opts = Object.keys(P).map(function (k) { var p = P[k]; return '<option value="' + esc(codeOf(p) + ' · ' + p.name + ' · ' + (MODEL_TAG[p.model] || p.model)) + '">'; }).join('');
    var etaOf = function () { if (f.eta) return f.eta; var d = new Date(); d.setDate(d.getDate() + f.days); return d.toISOString().slice(0, 10); };
    var keep = function () { if (!$('incRef')) return; f.ref = $('incRef').value; f.supplier = $('incFrom').value; f.note = $('incNote').value;
      qsa('#modalBody [data-il]').forEach(function (inp) { f.lines[Number(inp.dataset.il)].t = inp.value; });
      qsa('#modalBody [data-iq]').forEach(function (inp) { f.lines[Number(inp.dataset.iq)].q = inp.value; }); };
    var draw = function () {
      keep();
      modal('<h3 class="formtitle">🚚 Add an incoming invoice</h3><p class="hint" style="margin-top:-4px">A reminder of what is on the way. Stock only changes when you receive it.</p>' +
        '<label class="lbl" for="incRef">Invoice / PO number</label><input id="incRef" value="' + esc(f.ref) + '" placeholder="e.g. INV-2041 or PO 1180" autocomplete="off">' +
        '<label class="lbl" for="incFrom">From (optional)</label><input id="incFrom" value="' + esc(f.supplier) + '" placeholder="Supplier" autocomplete="off">' +
        '<label class="lbl">Expected in</label><div class="chips">' + [7, 10, 14, 20, 30].map(function (d) { return '<button type="button" class="chip' + (!f.eta && f.days === d ? ' on' : '') + '" data-incd="' + d + '">' + d + ' days</button>'; }).join('') +
        '<input type="date" id="incEta" value="' + esc(f.eta) + '" title="Or pick the date"></div><p class="hint">Arrives about <b>' + esc(etaOf()) + '</b></p>' +
        '<label class="lbl">Invoice (photo, screenshot or PDF, up to 6 pages)</label><div class="photobtns"><button type="button" class="photobtn" id="incCam"><svg class="ic" aria-hidden="true"><use href="#i-scan"/></svg> Take photo</button><button type="button" class="photobtn" id="incGal"><svg class="ic" aria-hidden="true"><use href="#i-photo"/></svg> Photo / PDF file</button></div>' +
        '<input type="file" id="incCamPick" accept="image/*" capture="environment" hidden><input type="file" id="incPick" accept="image/*,application/pdf" multiple hidden>' +
        '<div class="incpages">' + f.pages.map(function (pg, i) { return '<span class="incpg" style="background-image:url(' + pg[0] + ')"><button type="button" data-incrm="' + i + '" title="Remove this page">✕</button></span>'; }).join('') + '</div>' +
        '<label class="lbl" for="incNote">Note (optional)</label><textarea id="incNote" rows="2" placeholder="e.g. 200 brake pads, 50 tyres">' + esc(f.note) + '</textarea>' +
        '<label class="lbl">What is on it (optional): the app then shows what has arrived and what is still to come</label><datalist id="incParts">' + opts + '</datalist>' +
        f.lines.map(function (l, i) { var p = partFromText(l.t);
          return '<div class="rcvln"><input data-il="' + i + '" list="incParts" placeholder="Part name or SKU" value="' + esc(l.t) + '"><input data-iq="' + i + '" type="number" inputmode="numeric" min="1" placeholder="Qty" value="' + esc(l.q) + '">' + (f.lines.length > 1 ? '<button type="button" class="pvbtn" data-ild="' + i + '">✕</button>' : '') + '</div>' +
            (l.t && !p ? '<small style="color:var(--bad)">Pick the part from the list</small>' : ''); }).join('') +
        '<button type="button" class="pvbtn" id="incAddLn"><svg class="ic" aria-hidden="true"><use href="#i-plus"/></svg> Add a part</button>' +
        '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" id="incGo" data-x="stay"><svg class="ic" aria-hidden="true"><use href="#i-save"/></svg> Save</button></div>', null, redraw); redraw = true;
      qsa('#modalBody [data-incd]').forEach(function (b) { b.onclick = function () { f.days = Number(b.dataset.incd); f.eta = ''; draw(); }; });
      $('incEta').onchange = function () { f.eta = isoDate(this.value); draw(); };
      $('incCam').onclick = function () { $('incCamPick').click(); };
      $('incGal').onclick = function () { $('incPick').click(); };
      $('incAddLn').onclick = function () { keep(); f.lines.push({ t: '', q: '' }); draw(); };
      qsa('#modalBody [data-ild]').forEach(function (b) { b.onclick = function () { keep(); f.lines.splice(Number(b.dataset.ild), 1); draw(); }; });
      qsa('#modalBody [data-il]').forEach(function (inp) { inp.addEventListener('change', function () { setTimeout(function () { if (inp.isConnected) draw(); }, 0); }); });
      qsa('#modalBody [data-incrm]').forEach(function (b) { b.onclick = function () { f.pages.splice(Number(b.dataset.incrm), 1); f.fileOf.splice(Number(b.dataset.incrm), 1); draw(); }; });
      var add = function (files) {
        keep(); var btn = $('incGal'); btn.disabled = true; btn.textContent = 'Reading…';
        var chain = Promise.resolve();
        [].slice.call(files || []).forEach(function (file) { chain = chain.then(function () {
          if (f.pages.length >= 6) return;
          var isPdf = /pdf$/i.test(file.type) || /\.pdf$/i.test(file.name), fi = null;
          var orig = new Promise(function (ok) { var r = new FileReader(); r.onload = function () { ok(r.result); }; r.onerror = function () { ok(null); }; r.readAsDataURL(file); });
          return orig.then(function (du) {
            if (du && file.size <= 10e6) { fi = f.files.length; f.files.push({ name: file.name || (isPdf ? 'invoice.pdf' : 'invoice.jpg'), mime: isPdf ? 'application/pdf' : (file.type || 'image/jpeg'), data: du.slice(du.indexOf(',') + 1) }); }   // the original, kept as it is
            else if (du) toast(file.name + ' is over 10 MB: only a smaller copy is kept', 'bad');
            return isPdf ? incPdfPages(file) : (du ? [du] : []);
          }).then(function (list) { var c2 = Promise.resolve(); list.forEach(function (d) { c2 = c2.then(function () { if (f.pages.length >= 6) return; return incStrips(d).then(function (st) { if (st.length) { f.pages.push(st); f.fileOf.push(fi); } }); }); }); return c2; });
        }); });
        chain.catch(function () { toast('That file could not be read. Try a photo or screenshot of the invoice.', 'bad'); }).then(draw);
      };
      $('incCamPick').onchange = function () { add(this.files); };
      $('incPick').onchange = function () { add(this.files); };
      $('incGo').onclick = function () {
        keep(); if (busy) return;
        if (!f.ref.trim() && !f.pages.length) { $('incRef').focus(); return toast('Enter the invoice number or add the invoice', 'bad'); }
        var lnBad = null, lines = f.lines.filter(function (l) { return String(l.t).trim() || String(l.q).trim(); }).map(function (l) {
          var p = partFromText(l.t), q = Math.round(num(l.q));
          if (!p) lnBad = lnBad || 'Pick "' + l.t + '" from the parts list'; else if (q < 1) lnBad = lnBad || 'Enter the quantity for ' + p.name;
          return { sku: p ? p.sku : '', qty: q };
        });
        if (lnBad) return toast(lnBad, 'bad');
        busy = true; var go = $('incGo'); go.disabled = true; go.textContent = 'Saving…';
        var id = 'INC-' + Date.now().toString(36), items = [], pageIds = f.pages.map(function (pg, i) {
          return pg.map(function (d, j) { var pid = id + '-' + (i + 1) + '-' + (j + 1); items.push({ id: pid, data: d }); return pid; }).join(',');
        });
        var used = [], remap = {}, saved = [];   // upload only the originals that still have a page in the form
        f.fileOf.forEach(function (v) { if (v != null && remap[v] == null) { remap[v] = used.length; used.push(f.files[v]); } });
        var up = used.reduce(function (pr, file) { return pr.then(function () { return api('saveFile', file).then(function (r) { saved.push({ id: r.id, name: r.name, mime: r.mime }); }); }); }, Promise.resolve())
          .catch(function (e) { if (!(e.business && /Unknown request/.test(e.message || ''))) throw e; saved = null; toast('Server not updated yet: only the small copy is kept', 'bad'); });
        up.then(function () { return items.length ? api('savePhotos', { items: items }) : { saved: 0 }; }).then(function (r) {
          if (items.length && r.saved < items.length) throw Object.assign(new Error('Some invoice pages could not be saved. Try again.'), { business: true });
          items.forEach(function (it) { photoMem[it.id] = it.data; cachePut(it.id, it.data); });
          var list = incList().concat([{ id: id, ref: f.ref.trim().slice(0, 80), supplier: f.supplier.trim().slice(0, 80), eta: etaOf(), note: f.note.trim().slice(0, 500), pages: pageIds, files: saved && saved.length ? saved : [], fileOf: saved && saved.length ? f.fileOf.map(function (v) { return v == null ? null : remap[v]; }) : [], by: cfg.user, added: today(), lines: lines }]);
          return incSave(list, 'Added to Incoming soon: expected ' + etaOf()).then(closeModal);
        }).catch(function (e) { busy = false; go.disabled = false; go.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-save"/></svg> Save'; toast(e.business ? e.message : 'Saving needs a connection. Try again.', 'bad'); });
      };
    };
    draw();
  }

  function renderShip() {
    renderIncoming();
    var all = cartonsNow(), q = $('shSearch').value.trim().toLowerCase(), words = q ? q.split(/\s+/) : [];
    var full = all.filter(function (c) { return c.pcs > 0; });
    var ws = full.filter(function (c) { return c.st.site === 'WS'; }), auh = full.filter(function (c) { return c.st.site === 'AUH'; });
    var sum = function (a) { return a.reduce(function (x, c) { return x + c.pcs; }, 0); };
    $('shSummary').innerHTML = '📦 <b>' + full.length + '</b> cartons with stock · Workshop <b>' + ws.length + '</b> (' + sum(ws) + ' pcs)' + (HAS_AUH ? ' · Abu Dhabi <b>' + auh.length + '</b> (' + sum(auh) + ' pcs)' : '') + '<br><small>All of it counts in Stock and in the full count.</small>';
    $('shSiteChips').innerHTML = [['ALL', 'All'], ['WS', '🔧 Workshop'], ['AUH', '🏭 Abu Dhabi WH']].map(function (x) { return '<button type="button" class="chip' + (shSite === x[0] ? ' on' : '') + '" data-shs="' + x[0] + '">' + x[1] + '</button>'; }).join('');
    qsa('#shSiteChips [data-shs]').forEach(function (b) { b.onclick = function () { shSite = b.dataset.shs; renderShip(); }; });
    var list = full.filter(function (c) {
      if (shSite !== 'ALL' && c.st.site !== shSite) return false;
      if (!words.length) return true;
      var h = (c.loc + ' ' + c.doc + ' ' + siteText(c.st) + ' ' + c.rows.map(function (r) { var p = P[r.sku]; return p.name + ' ' + codeOf(p) + ' ' + p.sku; }).join(' ')).toLowerCase();
      return words.every(function (w) { return h.indexOf(w) >= 0; });
    }).sort(function (a, b) { return a.st.site.localeCompare(b.st.site) || (a.st.pallet || 0) - (b.st.pallet || 0) || a.loc.localeCompare(b.loc); });
    $('shCartons').innerHTML = list.length ? list.map(function (c) {
      return '<div class="ctcard' + (c.st.site === 'AUH' ? ' auh' : '') + '"><div class="cth"><b class="mono">' + esc(c.loc) + '</b><span class="ctsite">' + esc(siteText(c.st)) + '</span><span class="ctdoc">' + esc(/OPENING-/.test(c.doc) ? '📋 Old stock' : c.doc) + ' · ' + c.pcs + ' pcs</span></div>' +
        '<div class="ctlines">' + c.rows.map(function (r) { var p = P[r.sku]; return '<div>' + esc(p.name) + ' <small class="mono" style="color:var(--mute)">' + esc(codeOf(p)) + '</small> · <b>' + num(r.qty) + ' pcs</b></div>'; }).join('') + '</div>' +
        '<div class="ctbtns"><button type="button" class="pvbtn" data-ctd="' + esc(c.loc) + '">⇄ Put into a box (restock)</button><button type="button" class="pvbtn" data-ctm="' + esc(c.loc) + '"><svg class="ic" aria-hidden="true"><use href="#i-ship"/></svg> Change where it is kept</button><button type="button" class="pvbtn" data-ctl="' + esc(c.loc) + '"><svg class="ic" aria-hidden="true"><use href="#i-tag"/></svg> Sticker</button></div></div>';
    }).join('') : '<p class="hint">' + (all.length ? 'No carton matches.' : 'No cartons yet. Tap <b>＋ Receive a shipment</b> when a delivery arrives.') + '</p>';
    qsa('#shCartons [data-ctd]').forEach(function (b) { b.onclick = function () { askMoveParts(b.dataset.ctd, renderShip); }; });
    qsa('#shCartons [data-ctm]').forEach(function (b) { b.onclick = function () { askCartonSite(b.dataset.ctm); }; });
    qsa('#shCartons [data-ctl]').forEach(function (b) { b.onclick = function () {   // straight to the Labels tab with this carton ticked
      var sg = document.querySelector('#labelSeg [data-lb=CARTON]'); showTab('labels'); if (sg) sg.click();
      lbSel[b.dataset.ctl] = true; $('labelNew').checked = false; renderLabels(); toast('Carton ' + b.dataset.ctl + ' is ticked. Tap print.', 'good');
    }; });
    var sh = (snap.shipments || []).slice().reverse();
    $('shList').innerHTML = sh.length ? sh.slice(0, 60).map(function (r) {
      return '<div class="shrow"><b>' + (/^OPENING-/.test(r.doc_no) ? '📋 Old stock registered' : esc({ PO: 'Purchase order', TO: 'Transfer order', OTHER: 'Document' }[r.doc_type] || r.doc_type) + ' ' + esc(r.doc_no)) + '</b>' + (r.supplier ? ' · from ' + esc(r.supplier) : '') +
        '<br><small>Received ' + esc(r.received_date) + (r.doc_date ? ' · order date ' + esc(r.doc_date) : '') + ' · ' + esc(r.site === 'AUH' ? 'Abu Dhabi WH' + (r.pallet ? ' pallet ' + r.pallet : '') : 'Workshop') + ' · by ' + esc(r.received_by) + '</small>' +
        '<br><small class="mono">' + esc(r.cartons) + '</small> <small>· ' + esc(r.lines) + ' lines · ' + esc(r.pcs) + ' pcs</small>' + (r.notes ? '<br><small>' + esc(r.notes) + '</small>' : '') + '</div>';
    }).join('') : '<p class="hint empty">No shipments received yet.</p>';
  }
  $('shSearch').addEventListener('input', renderShip);

  /* ---------------- ABU DHABI ----------------
   * Everything in cartons kept at the Abu Dhabi warehouse (place AUH or AUH/P<pallet>): per model, by part or by pallet. */
  var auhModel = 'ALL', auhView = 'part';
  function renderAuh() {
    var cartons = cartonsNow().filter(function (c) { return c.st.site === 'AUH' && c.pcs > 0; });
    var q = $('auhSearch').value.trim().toLowerCase(), words = q ? q.split(/\s+/) : [];
    // every carton line, with its model
    var lines = [];
    cartons.forEach(function (c) { c.rows.forEach(function (r) { if (num(r.qty) > 0 && P[r.sku]) { var pr = price(P[r.sku]); lines.push({ c: c, sku: r.sku, p: P[r.sku], qty: num(r.qty), pr: pr, eur: pr == null ? 0 : pr * num(r.qty), noPrice: pr == null }); } }); });
    var byModel = {}, valModel = {}; lines.forEach(function (l) { byModel[l.p.model] = (byModel[l.p.model] || 0) + l.qty; valModel[l.p.model] = (valModel[l.p.model] || 0) + l.eur; });
    var sumEur = function (ls) { return ls.reduce(function (a, l) { return a + l.eur; }, 0); };
    var pallets = {}; cartons.forEach(function (c) { pallets[c.st.pallet || 0] = 1; });
    var skus = {}; lines.forEach(function (l) { skus[l.sku] = 1; });
    var tot = lines.reduce(function (a, l) { return a + l.qty; }, 0), totEur = sumEur(lines), np = {}; lines.forEach(function (l) { if (l.noPrice) np[l.sku] = 1; });
    $('auhSummary').innerHTML = '<div class="fact auhval"><small>Value in Abu Dhabi' + (Object.keys(np).length ? ' (' + Object.keys(np).length + ' parts have no price)' : '') + '</small><b>' + money(totEur) + '</b><small>' + money(totEur * AED_PER_EUR, 'AED') + ' · ' + money(totEur * USD_PER_EUR, '$') + '</small></div>' +
      '<div class="fact"><small>Pieces</small><b>' + tot.toLocaleString() + '</b></div><div class="fact"><small>Different parts</small><b>' + Object.keys(skus).length + '</b></div>' +
      '<div class="fact"><small>Cartons</small><b>' + cartons.length + '</b></div><div class="fact"><small>Pallets</small><b>' + Object.keys(pallets).filter(function (k) { return k !== '0'; }).length + '</b></div>';
    $('auhModels').innerHTML = [['ALL', 'All models', tot, totEur]].concat(modelList({ NB2: 'A200 e-bike' }).map(function (x) { return [x[0], x[1], byModel[x[0]] || 0, valModel[x[0]] || 0]; }))
      .map(function (x) { return '<button type="button" class="chip mchip m-' + x[0] + (auhModel === x[0] ? ' on' : '') + '" data-am="' + x[0] + '">' + (x[0] !== 'ALL' ? '<i class="mdot"></i>' : '') + esc(x[1]) + ' <small>' + x[2].toLocaleString() + ' pcs · ' + money(x[3]) + '</small></button>'; }).join('');
    qsa('#auhModels [data-am]').forEach(function (b) { b.onclick = function () { auhModel = b.dataset.am; renderAuh(); }; });
    qsa('#auhView [data-av]').forEach(function (b) { b.classList.toggle('on', b.dataset.av === auhView); });
    var show = lines.filter(function (l) {
      if (auhModel !== 'ALL' && l.p.model !== auhModel) return false;
      if (!words.length) return true;
      var h = (l.p.name + ' ' + codeOf(l.p) + ' ' + l.p.sku + ' ' + l.c.loc + ' pallet ' + (l.c.st.pallet || '') + ' p' + (l.c.st.pallet || '') + ' ' + l.c.doc + ' ' + (MODEL_TAG[l.p.model] || '')).toLowerCase();
      return words.every(function (w) { return (SEARCH_SAME[w] || [w]).some(function (x) { return h.indexOf(x) >= 0; }); });
    });
    var palTxt = function (c) { return c.st.pallet ? 'P' + c.st.pallet : 'no pallet'; };
    var html = '';
    if (!cartons.length) html = '<p class="hint empty">Nothing registered in Abu Dhabi yet. Tap <b>📋 Register old stock</b> for cartons that are already there, or <b>＋ Receive into Abu Dhabi</b> for a new delivery.</p>';
    else if (!show.length) html = '<p class="hint empty">Nothing matches.</p>';
    else if (auhView === 'part') {
      var g = {};
      show.forEach(function (l) { (g[l.sku] = g[l.sku] || { p: l.p, qty: 0, eur: 0, pr: l.pr, at: [] }); g[l.sku].qty += l.qty; g[l.sku].eur += l.eur; g[l.sku].at.push(l); });
      html = Object.keys(g).sort(function (a, b) { return (g[a].p.model).localeCompare(g[b].p.model) || g[a].p.name.localeCompare(g[b].p.name); }).map(function (k) {
        var x = g[k], ws = stockOf(k).total - x.qty;
        return '<div class="auhpart m-' + esc(x.p.model) + '"><span class="pc-ph' + (x.p.photo_id ? '" data-photo="' + esc(x.p.photo_id) + '"' : ' none"') + '></span>' +
          '<div class="ot"><b>' + esc(x.p.name) + '</b><small class="mono">' + esc(codeOf(x.p)) + ' · ' + esc(MODEL_TAG[x.p.model] || x.p.model) + (ws > 0 ? ' · ' + ws + ' more in ' + WS_NAME + '' : '') + '</small>' +
          '<div class="auhat">' + x.at.map(function (l) { return '<button type="button" class="auhct" data-auc="' + esc(l.c.loc) + '"><b class="mono">' + esc(l.c.loc) + '</b> ' + esc(palTxt(l.c)) + ' · <b>' + l.qty + '</b></button>'; }).join('') + '</div></div>' +
          '<div class="auhq">' + x.qty.toLocaleString() + '<small>pcs</small><span class="auhv">' + (x.pr == null ? 'no price' : money(x.eur)) + '</span>' + (x.pr == null ? '' : '<small>' + money(x.pr) + ' each</small>') + '</div></div>';
      }).join('');
    } else {
      var pg = {};
      show.forEach(function (l) { var k = l.c.st.pallet || 0; (pg[k] = pg[k] || {}); (pg[k][l.c.loc] = pg[k][l.c.loc] || { c: l.c, ls: [] }).ls.push(l); });
      html = Object.keys(pg).sort(function (a, b) { return Number(a || 9999) - Number(b || 9999); }).map(function (k) {
        var cts = pg[k], pcs = 0, pe = 0; Object.keys(cts).forEach(function (ck) { cts[ck].ls.forEach(function (l) { pcs += l.qty; pe += l.eur; }); });
        return '<div class="auhpal"><h3>' + (Number(k) ? '🟫 Pallet ' + k : '🟫 No pallet number') + ' <small>' + Object.keys(cts).length + ' carton' + (Object.keys(cts).length === 1 ? '' : 's') + ' · ' + pcs.toLocaleString() + ' pcs · <b>' + money(pe) + '</b></small></h3>' +
          Object.keys(cts).sort().map(function (ck) { var x = cts[ck];
            return '<div class="ctcard auh"><div class="cth"><b class="mono">' + esc(ck) + '</b><span class="ctdoc">' + esc(/OPENING-/.test(x.c.doc) ? '📋 Old stock' : x.c.doc) + '</span><span class="ctval">' + money(sumEur(x.ls)) + '</span></div>' +
              '<div class="ctlines">' + x.ls.map(function (l) { return '<div><i class="mdot m-' + esc(l.p.model) + '"></i>' + esc(l.p.name) + ' <small class="mono" style="color:var(--mute)">' + esc(codeOf(l.p)) + '</small> · <b>' + l.qty + ' pcs</b> <small style="color:var(--mute)">' + (l.noPrice ? 'no price' : money(l.eur)) + '</small></div>'; }).join('') + '</div>' +
              '<div class="ctbtns"><button type="button" class="pvbtn" data-auc="' + esc(ck) + '">⋯ Actions</button></div></div>';
          }).join('') + '</div>';
      }).join('');
    }
    $('auhList').innerHTML = html;
    qsa('#auhList [data-auc]').forEach(function (b) { b.onclick = function () { auhCarton(b.dataset.auc); }; });
    setTimeout(fillPhotos, 0);
  }
  /** One Abu Dhabi carton: what is in it, and what to do with it. */
  function auhCarton(loc) {
    var c = cartonsNow().filter(function (x) { return x.loc === loc; })[0]; if (!c) return;
    modal('<h3 class="formtitle">📦 ' + esc(loc) + ' · ' + esc(siteText(c.st)) + '</h3><p class="hint">' + esc(/OPENING-/.test(c.doc) ? '📋 Old stock (registered)' : c.doc) + '</p>' +
      '<div class="ordlist">' + c.rows.filter(function (r) { return num(r.qty) > 0; }).map(function (r) { var p = P[r.sku];
        var pr = price(p); return '<div class="ordrow"><span class="pc-ph' + (p.photo_id ? '" data-photo="' + esc(p.photo_id) + '"' : ' none"') + '></span><span class="ot"><b>' + esc(p.name) + '</b><small class="mono">' + esc(codeOf(p)) + ' · ' + esc(MODEL_TAG[p.model] || p.model) + ' · ' + (pr == null ? 'no price' : money(pr * num(r.qty))) + '</small></span><span class="oq">' + num(r.qty) + '<small>pcs</small></span></div>'; }).join('') + '</div>' +
      '<div class="btns three"><button type="button" class="big" id="aucMove">⇄ Take parts out</button><button type="button" class="big" id="aucSite"><svg class="ic" aria-hidden="true"><use href="#i-ship"/></svg> Pallet / place</button><button type="button" class="big" data-x="close">Close</button></div>');
    $('aucMove').onclick = function () { closeModal(); askMoveParts(loc, renderAuh); };
    $('aucSite').onclick = function () { closeModal(); askCartonSite(loc); };
    setTimeout(fillPhotos, 0);
  }
  $('auhSearch').addEventListener('input', renderAuh);
  qsa('#auhView [data-av]').forEach(function (b) { b.onclick = function () { auhView = b.dataset.av; renderAuh(); }; });
  $('auhRecv').onclick = function () { openReceive({ site: 'AUH' }); };
  $('auhOld').onclick = function () { openReceive({ site: 'AUH', doc_type: 'OPEN' }); };
  /** Move a carton between the workshop and the Abu Dhabi warehouse, or to another pallet. */
  function askCartonSite(loc) {
    var st = siteOf(loc), site = st.site;
    var draw = function () {
      modal('<h3 class="formtitle">🚚 Where is ' + esc(loc) + ' kept?</h3><div class="rcv"><div class="seg2"><button type="button" data-cs="WS" class="' + (site === 'WS' ? 'on' : '') + '">🔧 Workshop (set aside)</button><button type="button" data-cs="AUH" class="' + (site === 'AUH' ? 'on' : '') + '"><svg class="ic" aria-hidden="true"><use href="#i-auh"/></svg> Abu Dhabi WH</button></div>' +
        (site === 'AUH' ? '<label class="lbl" for="csPal">Pallet number</label><input id="csPal" type="number" inputmode="numeric" min="1" value="' + esc(st.pallet || '') + '">' : '') + '</div>' +
        '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="csGo">Save</button></div>');
      qsa('#modalBody [data-cs]').forEach(function (b) { b.onclick = function () { site = b.dataset.cs; draw(); }; });
      $('csGo').onclick = function () {
        var pal = site === 'AUH' && $('csPal') ? Math.round(num($('csPal').value)) : 0, place = site === 'AUH' && pal > 0 ? 'AUH/P' + pal : site;
        enqueue('setPlace', { id: uid(), loc: loc, place: place }, '🚚 ' + loc + ' → ' + place);
        (BOXES[loc] || []).forEach(function (l2) { l2.place = place; });
        closeModal(); toast(loc + ' is now at ' + siteText(siteOf(loc)) + '.', 'good'); renderAll();
      };
    };
    draw();
  }
  /** The receiving form: order details, where the cartons are kept, and what is in each carton. */
  function partFromText(t) {
    t = String(t || '').trim(); if (!t) return null;
    var code = t.split(' · ')[0].trim().toUpperCase();
    var hit = Object.keys(P).filter(function (k) { var p = P[k]; return String(codeOf(p)).toUpperCase() === code || p.sku === code || String(p.ns_sku || '').toUpperCase() === code; })[0];
    if (hit) return P[hit];
    var m = matchParts(t); return m.length === 1 ? m[0] : null;
  }
  $('shRecv').onclick = function () { openReceive(); };
  /** After saving a shipment: what came in, and the next step (stickers for the new cartons). */
  function receivedCard(r, title, more) {
    var codes = r.cartons || [];
    modal('<div class="rcdone"><div class="big1">' + TICK + '</div><h3 class="formtitle">' + esc(title) + '</h3><p class="rcsum"><b>' + codes.length + '</b> carton' + (codes.length === 1 ? '' : 's') + ' · <b>' + (r.pcs || 0) + '</b> pcs · counted in stock' + (more ? '<br><small>The invoice stays in Incoming soon for the rest.</small>' : '') + '</p>' +
      '<div class="ordlist">' + codes.map(function (k) { var c = cartonsNow().filter(function (x) { return x.loc === k; })[0];
        return '<div class="ordrow"><span class="ot"><b class="mono">' + esc(k) + '</b><small>' + (c ? esc(c.rows.map(function (x) { return P[x.sku].name + ' (' + num(x.qty) + ')'; }).join(', ')) : '') + '</small></span></div>'; }).join('') + '</div>' +
      '<p class="hint">Next: put a sticker on each carton.</p></div>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Done</button><button type="button" class="big go" data-x="stay" id="rcStk"><svg class="ic" aria-hidden="true"><use href="#i-tag"/></svg> Print stickers</button></div>');
    $('rcStk').onclick = function () {
      closeModal(); showTab('labels'); var sg = document.querySelector('#labelSeg [data-lb=CARTON]'); if (sg) sg.click();
      codes.forEach(function (k) { lbSel[k] = true; }); renderLabels(); window.scrollTo(0, 0);
    };
  }
  function openReceive(preset, onSaved) {
    var f = { doc_type: 'PO', doc_no: '', doc_date: '', received_date: today(), supplier: '', site: 'WS', pallet: '', notes: '', cartons: [] };
    if (preset) { ['site', 'doc_type', 'doc_no', 'supplier', 'notes'].forEach(function (k) { if (preset[k]) f[k] = preset[k]; }); }
    var pre = (preset && preset.lines || []).filter(function (l) { return P[l.sku] && l.qty > 0; }).map(function (l) { var p = P[l.sku]; return { t: codeOf(p) + ' · ' + p.name + ' · ' + (MODEL_TAG[p.model] || p.model), q: String(l.qty) }; });
    f.cartons.push({ loc: nextCarton(), lines: pre.length ? pre : [{ t: '', q: '' }] });
    var keep = function () {   // read the form back before redrawing
      if (!$('rcNo')) return;
      f.doc_no = $('rcNo').value; f.doc_date = $('rcDate').value; f.received_date = $('rcRecv').value; f.supplier = $('rcFrom').value; f.notes = $('rcNotes').value;
      if ($('rcPal')) f.pallet = $('rcPal').value;
      qsa('#modalBody [data-ct]').forEach(function (inp) { var c = f.cartons[Number(inp.dataset.ct)]; if (c) c.loc = normLoc_(inp.value); });
      qsa('#modalBody [data-lp]').forEach(function (inp) { var a = inp.dataset.lp.split(':'); f.cartons[a[0]].lines[a[1]].t = inp.value; });
      qsa('#modalBody [data-lq]').forEach(function (inp) { var a = inp.dataset.lq.split(':'); f.cartons[a[0]].lines[a[1]].q = inp.value; });
    };
    var opts = Object.keys(P).map(function (k) { var p = P[k]; return '<option value="' + esc(codeOf(p) + ' · ' + p.name + ' · ' + (MODEL_TAG[p.model] || p.model)) + '">'; }).join('');
    var redraw = false;   // first draw focuses the top field; later redraws keep the user's place
    var draw = function () {
      modal('<h3 class="formtitle">📦 Receive a shipment</h3><div class="rcv">' +
        '<label class="lbl">Document</label><div class="seg2">' + [['PO', 'Purchase order'], ['TO', 'Transfer order'], ['OTHER', 'Other'], ['OPEN', '📋 Already there (old stock)']].map(function (x) { return '<button type="button" data-rt="' + x[0] + '" class="' + (f.doc_type === x[0] ? 'on' : '') + '">' + x[1] + '</button>'; }).join('') + '</div>' +
        (f.doc_type === 'OPEN' ? '<p class="hint">For stock that has been there a long time and was never registered (no order number). Count each carton and enter what is in it. It is saved as opening stock.</p>' +
          '<label class="lbl" for="rcRecv">Date counted</label><input id="rcRecv" type="date" value="' + esc(f.received_date) + '"><input id="rcNo" type="hidden" value="' + esc(f.doc_no) + '"><input id="rcDate" type="hidden" value=""><input id="rcFrom" type="hidden" value="">' :
        '<label class="lbl" for="rcNo">' + (f.doc_type === 'TO' ? 'Transfer order #' : f.doc_type === 'PO' ? 'Purchase order #' : 'Document #') + '</label><input id="rcNo" type="text" class="mono" autocapitalize="characters" value="' + esc(f.doc_no) + '" placeholder="e.g. ' + (f.doc_type === 'TO' ? 'TO-12345' : 'PO-12345') + '">' +
        '<div class="two"><div><label class="lbl" for="rcDate">Order date</label><input id="rcDate" type="date" value="' + esc(f.doc_date) + '"></div><div><label class="lbl" for="rcRecv">Date received</label><input id="rcRecv" type="date" value="' + esc(f.received_date) + '"></div></div>' +
        '<label class="lbl" for="rcFrom">From (supplier or warehouse)</label><input id="rcFrom" type="text" value="' + esc(f.supplier) + '" placeholder="e.g. Ninebot, Dubai WH">') +
        '<label class="lbl">Kept where?</label><div class="seg2"><button type="button" data-rs2="WS" class="' + (f.site === 'WS' ? 'on' : '') + '">🔧 Workshop (set aside)</button><button type="button" data-rs2="AUH" class="' + (f.site === 'AUH' ? 'on' : '') + '"><svg class="ic" aria-hidden="true"><use href="#i-auh"/></svg> Abu Dhabi WH</button></div>' +
        (f.site === 'AUH' ? '<label class="lbl" for="rcPal">Pallet number</label><input id="rcPal" type="number" inputmode="numeric" min="1" value="' + esc(f.pallet) + '">' : '') +
        '<datalist id="rcParts">' + opts + '</datalist>' +
        f.cartons.map(function (c, ci) {
          return '<div class="rcvct"><h4><span>Carton <input data-ct="' + ci + '" class="mono" style="width:110px" value="' + esc(c.loc) + '"></span>' + (f.cartons.length > 1 ? '<button type="button" class="pvbtn" data-rdc="' + ci + '">✕ Remove</button>' : '') + '</h4>' +
            c.lines.map(function (l, li) { var p = partFromText(l.t);
              return '<div class="rcvln"><input data-lp="' + ci + ':' + li + '" list="rcParts" placeholder="Part name or SKU" value="' + esc(l.t) + '"><input data-lq="' + ci + ':' + li + '" type="number" inputmode="numeric" min="1" placeholder="Qty" value="' + esc(l.q) + '">' + (c.lines.length > 1 ? '<button type="button" class="pvbtn" data-rdl="' + ci + ':' + li + '">✕</button>' : '') + '</div>' +
                (l.t && !p ? '<small style="color:var(--bad)">Pick the part from the list</small>' : ''); }).join('') +
            '<button type="button" class="pvbtn" data-ral="' + ci + '"><svg class="ic" aria-hidden="true"><use href="#i-plus"/></svg> Add a part to this carton</button></div>';
        }).join('') +
        '<button type="button" class="pvbtn" id="rcAddCt"><svg class="ic" aria-hidden="true"><use href="#i-plus"/></svg> Add another carton</button>' +
        '<label class="lbl" for="rcNotes">Notes</label><input id="rcNotes" type="text" value="' + esc(f.notes) + '" placeholder="e.g. 2 cartons damaged">' +
        '<p class="hint">Write each carton code (CT-…) on its carton with a marker. Later, use <b>⇄ Put into a box</b> to restock from it.</p></div>' +
        (onSaved ? '<div class="btns three"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big" data-x="stay" id="rcPart"><svg class="ic" aria-hidden="true"><use href="#i-save"/></svg> Save, more coming</button><button type="button" class="big ok" data-x="stay" id="rcGo"><svg class="ic" aria-hidden="true"><use href="#i-check"/></svg> Save, all received</button></div>' :
        '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="rcGo">Save shipment</button></div>'), null, redraw); redraw = true;
      qsa('#modalBody [data-rt]').forEach(function (b) { b.onclick = function () { keep(); f.doc_type = b.dataset.rt; draw(); }; });
      qsa('#modalBody [data-rs2]').forEach(function (b) { b.onclick = function () { keep(); f.site = b.dataset.rs2; draw(); }; });
      qsa('#modalBody [data-ral]').forEach(function (b) { b.onclick = function () { keep(); f.cartons[Number(b.dataset.ral)].lines.push({ t: '', q: '' }); draw(); }; });
      qsa('#modalBody [data-rdl]').forEach(function (b) { b.onclick = function () { keep(); var a = b.dataset.rdl.split(':'); f.cartons[a[0]].lines.splice(Number(a[1]), 1); draw(); }; });
      qsa('#modalBody [data-rdc]').forEach(function (b) { b.onclick = function () { keep(); f.cartons.splice(Number(b.dataset.rdc), 1); draw(); }; });
      qsa('#modalBody [data-lp]').forEach(function (inp) { inp.addEventListener('change', function () { setTimeout(function () { if (!inp.isConnected) return; keep(); draw(); }, 0); }); });
      $('rcAddCt').onclick = function () { keep(); f.cartons.push({ loc: nextCarton(f.cartons.map(function (c) { return c.loc; })), lines: [{ t: '', q: '' }] }); draw(); };
      if ($('rcPart')) $('rcPart').onclick = function () { save(false); };
      $('rcGo').onclick = function () { save(true); };
      var save = function (all) {
        keep();
        if (!signedIn()) return showSignIn();
        var opening = f.doc_type === 'OPEN';
        if (opening) f.doc_no = 'OPENING-' + (f.received_date || today());
        if (!f.doc_no.trim()) { $('rcNo').focus(); return toast('Enter the order number', 'bad'); }
        var bad = null, seen = {}, cartons = f.cartons.map(function (c) {
          if (!/^CT-\d{4,}$/.test(c.loc)) bad = bad || 'Carton code must look like CT-0001';
          if (seen[c.loc]) bad = bad || c.loc + ' is used twice'; seen[c.loc] = 1;
          var lines = c.lines.filter(function (l) { return l.t || l.q; }).map(function (l) {
            var p = partFromText(l.t), q = Math.round(num(l.q));
            if (!p) bad = bad || 'Pick "' + l.t + '" from the parts list'; else if (q < 1) bad = bad || 'Enter the quantity for ' + p.name;
            return { sku: p ? p.sku : '', qty: q };
          });
          if (!lines.length) bad = bad || c.loc + ' has no parts';
          return { loc: c.loc, lines: lines };
        });
        if (bad) return toast(bad, 'bad');
        $('rcGo').disabled = true; if ($('rcPart')) $('rcPart').disabled = true;
        api('receiveShipment', { id: 'SH' + uid(), doc_type: opening ? 'OTHER' : f.doc_type, doc_no: f.doc_no.trim().toUpperCase(), doc_date: f.doc_date, received_date: f.received_date, supplier: f.supplier.trim(), site: f.site, pallet: f.pallet, notes: (opening ? 'Opening stock (already there, registered ' + today() + ')' + (f.notes.trim() ? ' · ' : '') : '') + f.notes.trim(), cartons: cartons, device: cfg.device })
          .then(function (r) { closeModal(); if (onSaved) onSaved(all, cartons); return refresh().catch(function () {}).then(function () { receivedCard(r, opening ? 'Old stock registered' : 'Received ' + f.doc_no.trim().toUpperCase(), all === false); }); })
          .catch(function (e) { $('rcGo').disabled = false; if ($('rcPart')) $('rcPart').disabled = false; toast(/Unknown request/.test(e.message || '') ? 'The server needs the new backend files first (paste and deploy).' : (e.business ? e.message : 'Saving needs a connection. Try again.'), 'bad'); });
      };
    };
    draw();
  }
  /** Supervisor: change one rack's shelves (how many boxes per shelf, kind, small bins stacked on top) and make it live at once.
   *  Shelves with boxes on them cannot be removed or made smaller than the boxes on them, so no box loses its place. */
  function editRackShelves(id) {
    var m0 = mapData(), r0 = rackOn(m0, id); if (!r0) return;
    var L = JSON.parse(JSON.stringify(layersOf(r0))), occ = rackOcc(id);
    var used = function (sh) { var mx = 0; Object.keys(occ).forEach(function (k) { var a = k.split('/'); if (Number(a[0]) === sh) mx = Math.max(mx, Number(a[1])); }); return mx; };
    var anyAbove = function (sh) { return Object.keys(occ).some(function (k) { return Number(k.split('/')[0]) >= sh; }); };
    var draw = function () {
      var r = JSON.parse(JSON.stringify(r0)); setLayers(r, L);
      modal('<h3 class="formtitle">✏ Shelves of rack ' + esc(rackNo(r0)) + '</h3>' +
        '<div id="rePic" class="rkpic" style="border:0;padding:0">' + rackSvg(r, null, '', occ) + '</div><div id="reInfo"></div>' +
        '<div class="shelfed"><div class="shelfhead"><button type="button" data-re="add">+ Shelf on top</button><button type="button" data-re="small">+ Small bins on top (8 × 2 stacked)</button></div>' +
        L.map(function (x, i) { return { x: x, i: i }; }).reverse().map(function (o) {
          var top = isTopLayer(L, o.i), u = used(o.i + 1);
          return '<div class="shelfrow"><span class="snum">Shelf ' + (o.i + 1) + (o.i === 0 ? ' (bottom)' : '') + (u ? '<br><small style="color:var(--mute)">boxes up to ' + u + '</small>' : '') + '</span>' +
            '<select data-re="t:' + o.i + '">' + shelfKindOptions(L, o.i) + '</select>' +
            '<span class="grp"><button type="button" data-re="n-:' + o.i + '">−</button><b>' + o.x.n + '</b><button type="button" data-re="n+:' + o.i + '">+</button></span>' +
            (L.length > 1 ? '<button type="button" data-re="del:' + o.i + '" title="Remove this shelf">✕</button>' : '') + '</div>';
        }).join('') + '</div>' +
        '<p class="hint"><b>Drag</b> a box onto another spot in the picture to swap the two, then tap <b>💾 Save</b> at the bottom (or <b>↶ Undo</b>). Saving the shelves makes them live for everyone: Map, Racks, Restock, 3D, place picker and rack signs.</p>' +
        '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="reSave">Save rack</button></div>');
      qsa('#modalBody [data-re]').forEach(function (b) {
        var ev = b.tagName === 'SELECT' ? 'onchange' : 'onclick';
        b[ev] = function () {
          var a = b.dataset.re.split(':'), i = Number(a[1]);
          if (a[0] === 'add') L.push({ t: L.length ? L[L.length - 1].t : 'BIN', n: L.length ? L[L.length - 1].n : 6, top: false });
          else if (a[0] === 'small') L.push({ t: 'BIN', n: 16, top: true });
          else if (a[0] === 't') setShelfKind(L[i], b.value);
          else if (a[0] === 'n+') L[i].n = Math.min(30, L[i].n + 1);
          else if (a[0] === 'n-') { if (L[i].n - 1 < used(i + 1)) return toast('Shelf ' + (i + 1) + ' has a box in place ' + used(i + 1) + '. Move that box first.', 'bad'); L[i].n = Math.max(1, L[i].n - 1); }
          else if (a[0] === 'del') {
            if (used(i + 1)) return toast('Shelf ' + (i + 1) + ' still has boxes. Move them first.', 'bad');
            if (i < L.length - 1 && anyAbove(i + 2)) return toast('Boxes on the shelves above would change shelf number. Remove the top shelf instead, or move those boxes first.', 'bad');
            L.splice(i, 1);
          }
          draw();
        };
      });
      rackDrag(document.querySelector('#rePic svg'), r, { onTap: function (bx, hit) { rkShown[id] = bx ? { box: bx } : { hit: hit }; markTapped(); if (bx) showBoxInfo($('reInfo'), bx, true, draw); else $('reInfo').innerHTML = '<p class="hint">Empty place: use <b>−</b> on shelf ' + hit.shelf + ' below, or remove it from the Racks tab picture.</p>'; }, after: function () { occ = rackOcc(id); renderAll(); draw(); } });
      $('reSave').onclick = function () {
        var apply = function (mm) { var rr = mm && rackOn(mm, id); if (rr) setLayers(rr, JSON.parse(JSON.stringify(L))); return mm; };
        var live = apply(mapData()), dr = mapDraft();
        $('reSave').disabled = true;
        storeMap(live, dr ? apply(dr.m) : null).then(function () {
          closeModal(); toast('Rack ' + rackNo(r0) + ' saved: ' + L.length + ' shelves, ' + L.reduce(function (a, x) { return a + x.n; }, 0) + ' places. Live for everyone.', 'good'); renderAll();
        }).catch(function (er) { $('reSave').disabled = false; toast(er.business ? er.message : 'Saving needs a connection. Try again.', 'bad'); });
      };
    };
    draw();
  }
  function renderBoxes() {
    $('boxKindChips').innerHTML = [['', 'All boxes'], ['BIN', 'Blue bins'], ['TOTE', 'White boxes']].map(function (x) {
      return '<button class="chip' + (boxKind === x[0] ? ' on' : '') + '" data-bk="' + x[0] + '">' + x[1] + '</button>'; }).join('') +
      '<button class="chip nostkchip' + (boxNoStk ? ' on' : '') + '" id="boxNoStk">' + (stkRound() ? 'NOT SCANNED (' + stkNotScanned().length + ')' : 'NO STICKER (' + needLabel().length + ')') + '</button>';
    $('boxNoStk').onclick = function () { boxNoStk = !boxNoStk; boxLimit = 60; renderBoxes(); };
    $('boxModelChips').innerHTML = [['', 'All models']].concat(PACK_MODELS).map(function (x) {
      return '<button class="chip' + (boxModel === x[0] ? ' on' : '') + '" data-bm="' + x[0] + '">' + (x[0] ? '<i class="sw-' + x[0] + '"></i>' : '') + x[1] + '</button>'; }).join('');
    qsa('#boxKindChips [data-bk]').forEach(function (b) { b.onclick = function () { boxKind = b.dataset.bk; boxLimit = 60; renderBoxes(); }; });
    qsa('#boxModelChips [data-bm]').forEach(function (b) { b.onclick = function () { boxModel = b.dataset.bm; boxLimit = 60; renderBoxes(); }; });
    var q = $('boxSearch').value.trim().toLowerCase(), words = q ? q.split(/\s+/) : [], empties = $('boxEmptyToo').checked;
    var boxes = Object.keys(BOXES).map(function (k) {
      var rows = inBox(k), first = BOXES[k][0];
      return { loc: k, type: first.type, rows: rows, model: boxModelOf(k, rows), total: rows.reduce(function (a, l) { return a + num(l.qty); }, 0) };
    }).filter(function (b) {
      if (!b.rows.length) return false;
      if (!empties && b.total <= 0) return false;
      if (boxKind && b.type !== boxKind) return false;
      if (boxNoStk && (stkRound() ? stkScanned(b.loc) : hasSticker(b.loc))) return false;
      if (boxModel && b.model !== boxModel) return false;
      if (words.length) {
        var hay = (b.loc + ' ' + b.rows.map(function (l) { var p = P[l.sku]; return p.name + ' ' + p.sku + ' ' + (p.ns_sku || '') + ' ' + codeOf(p); }).join(' ')).toLowerCase();
        if (!words.every(function (w) { return hay.indexOf(w) >= 0; })) return false;
      }
      return true;
    }).sort(function (a, b) {   // by rack 1, 2, 3 …, then shelf (bottom first), then box from the left; boxes with no place last
      var m0 = mapData(), pa = placeOf(a.loc), pb = placeOf(b.loc), ra = pa && rackOn(m0, pa.rack), rb = pb && rackOn(m0, pb.rack);
      if (!!ra !== !!rb) return ra ? -1 : 1;
      if (ra && rb) return rackCmp(ra, rb) || pa.shelf - pb.shelf || pa.slot - pb.slot || a.loc.localeCompare(b.loc, undefined, { numeric: true });
      return a.loc.localeCompare(b.loc, undefined, { numeric: true });
    });
    var units = boxes.reduce(function (a, b) { return a + b.total; }, 0), mixed = boxes.filter(function (b) { return b.rows.length > 1; }).length;
    $('boxSummary').innerHTML = '<div class="fact"><small>Boxes</small><b>' + boxes.length + '</b></div>' +
      '<div class="fact"><small>Blue bins · white boxes</small><b>' + boxes.filter(function (b) { return b.type === 'BIN'; }).length + ' · ' + boxes.filter(function (b) { return b.type === 'TOTE'; }).length + '</b></div>' +
      '<div class="fact"><small>Mixed boxes</small><b>' + mixed + '</b></div>' +
      '<div class="fact"><small>Pieces in them</small><b>' + units.toLocaleString() + '</b></div>';
    var show = boxes.slice(0, boxLimit), bm = mapData(), occCache = {};
    var miniRack = function (loc) {   // the rack the box sits on, with this box lit up
      var pl = placeOf(loc), r = pl && rackOn(bm, pl.rack); if (!r) return '';
      var occ = occCache[r.id] || (occCache[r.id] = rackOcc(r.id));
      var L = layersOf(r), ok = pl.shelf >= 1 && pl.shelf <= L.length && pl.slot >= 1 && pl.slot <= num(L[pl.shelf - 1].n);   // the spot still exists on the rack?
      return '<div class="bminirack" title="Rack ' + esc(rackNo(r)) + ' · shelf ' + pl.shelf + ' · box ' + pl.slot + '"><div class="bmr-h"><b>Rack ' + esc(rackNo(r)) + '</b><span>shelf ' + pl.shelf + ' · box ' + pl.slot + ' from the left</span></div>' +
        (ok ? '' : '<p class="bmr-warn">⚠ Rack ' + esc(rackNo(r)) + ' has no shelf ' + pl.shelf + ' / box ' + pl.slot + ' any more (the shelves were changed). Tap <b>Change</b> to set its place again.</p>') +
        rackSvg(r, pl, loc, occ, { noMan: true }) + '</div>';
    };
    $('boxList').innerHTML = show.length ? show.map(function (b) {
      return '<div class="boxcard m-' + esc(b.model) + '"><div class="bh"><span class="lqrp" data-qr="' + esc(b.loc) + '" title="See the sticker"></span>' +
        '<div><div class="code">' + esc(b.loc) + (stkRound() && !stkScanned(b.loc) ? ' <span class="nostk" title="Not scanned in the sticker check yet">NOT SCANNED</span>' : hasSticker(b.loc) ? '' : ' <span class="nostk" title="This box has no sticker: print its label">NO STICKER</span>') + (function () { var pl = placeOf(b.loc), r = pl && rackOn(bm, pl.rack); return r ? ' <span class="rkbadge" title="Rack ' + esc(rackNo(r)) + ', shelf ' + pl.shelf + ', box ' + pl.slot + '">' + esc(rackNo(r)) + '</span>' : ' <span class="rkbadge none">no rack</span>'; })() + '</div><div class="meta">' + (b.type === 'TOTE' ? KIND.TOTE.name : boxKindName(b.loc)) + ' · ' + esc(MODEL_TAG[b.model] || b.model) + (b.rows.length > 1 ? ' · mixed, ' + b.rows.length + ' parts' : '') + '</div></div>' +
        '<div class="tot">' + b.total + '<small>pieces</small></div></div>' +
        '<div class="bplace"><span>📍 ' + (placeOf(b.loc) ? esc(placeText(placeOf(b.loc))) : '<i>Place on the map not set</i>') + '</span><button type="button" class="pvbtn" data-place="' + esc(b.loc) + '">' + (placeOf(b.loc) ? 'Change' : 'Set place') + '</button>' +
        (placeOf(b.loc) ? '<button type="button" class="pvbtn" data-way="' + esc(b.loc) + '"><svg class="ic" aria-hidden="true"><use href="#i-map"/></svg> Way</button>' : '') + '</div>' + miniRack(b.loc) + '<div class="rows">' +
        b.rows.map(function (l) {
          var p = P[l.sku], n = num(l.qty);
          return '<button type="button" class="brow" data-sku="' + esc(l.sku) + '" data-loc="' + esc(b.loc) + '"><span class="nm"><b>' + esc(p.name) + '</b><small>' + esc(codeOf(p)) + '</small></span>' +
            '<span class="q' + (n <= 0 ? ' zero' : '') + '">' + n + '<small>pcs</small></span></button>';
        }).join('') + '</div></div>';
    }).join('') : '<p class="hint empty">No boxes match.' + (empties ? '' : ' Empty boxes are hidden; tick "Show empty boxes" to see them.') + '</p>';
    $('boxMore').style.display = boxes.length > show.length ? '' : 'none';
    $('boxMore').textContent = 'Show more boxes (' + (boxes.length - show.length) + ' more)';
    qsa('#boxList .brow').forEach(function (b) { b.onclick = function () { openPart(b.dataset.sku, b.dataset.loc); }; });
    qsa('#boxList [data-place]').forEach(function (b) { b.onclick = function () { askPlace(b.dataset.place); }; });
    qsa('#boxList [data-way]').forEach(function (b) { b.onclick = function () { var r = inBox(b.dataset.way)[0]; showWay(r && r.sku, b.dataset.way); }; });
    var qrs = qsa('#boxList [data-qr]');
    if (qrs.length) withQr().then(function () {
      qrs.forEach(function (el) { if (!el.innerHTML) el.innerHTML = qrSvg(el.dataset.qr); el.onclick = function (e) { e.stopPropagation(); previewOne(el.dataset.qr); }; });
    });
  }
  $('boxSearch').addEventListener('input', function () { boxLimit = 60; renderBoxes(); });
  $('boxEmptyToo').addEventListener('change', renderBoxes);
  $('boxMore').onclick = function () { boxLimit += 60; renderBoxes(); };

  /* ================= WORKSHOP MAP =================
   * The workshop is a grid seen from above (1 square = about half a metre).  Supervisors place the racks (R01 ...),
   * turn them so their front faces the walkway, set shelves and boxes per shelf, and mark the entrance and walls.
   * Every box has a place "R01/3/2" (rack, shelf from the bottom, box from the left).  Old codes R01-S3-B02 carry it.
   * "Where is ...?" finds the part's box, walks a stickman from the entrance to the rack, then shows the rack from
   * the front with the box lit up, and writes the directions. */
  var MAP_COLORS = { NB3: '#f57c00', OK4: '#1565c0', NB2: '#1f9d55', UNI: '#8a929e', SN1: '#7b3fe4', '': '#5f6672' };
  var MAP_TAG = { NB3: 'C1', OK4: '400C', NB2: 'A200', UNI: 'Universal', SN1: 'SN01' };
  /** A rack can hold more than one model: its model is then "NB3+OK4" (C1 + 400C) and so on. */
  function mkParts(mk) { return String(mk || '').split('+').filter(function (x) { return MAP_TAG[x]; }); }
  function mkTag(mk) { return mkParts(mk).map(function (x) { return MAP_TAG[x]; }).join(' + '); }
  function mkCol(mk) { var a = mkParts(mk); return MAP_COLORS[a[0]] || MAP_COLORS['']; }
  /* Freeform map (v2): sizes in metres, any angle.  Every object has a centre x,y, length w (along its own x),
   * depth d and angle a (degrees, clockwise).  The front of a rack (where you stand) and the inside of the
   * entrance are its own +y side.  W,H = room size in metres; w,h = the same in half metres (kept for the backend). */
  var THINGS = {
    wall: { name: 'Wall', w: 2, d: 0.15, fill: '#3b4048' },
    bench: { name: 'Workbench', w: 1.8, d: 0.8, fill: '#8d6e63' },
    machine: { name: 'Machine / lift', short: 'Machine', w: 1.2, d: 1.2, fill: '#90a4ae' },
    pillar: { name: 'Pillar', w: 0.4, d: 0.4, fill: '#455a64' },
    area: { name: 'Floor area', w: 3, d: 2, fill: '#e3f2fd', walk: true },
    walkway: { name: 'Walkway', w: 4, d: 1.2, fill: '#fff7d6', walk: true },
    table: { name: 'Table', w: 1.6, d: 0.8, fill: '#a1887f' },
    chair: { name: 'Chair', w: 0.5, d: 0.5, fill: '#78909c' },
    tools: { name: 'Tool cabinet', short: 'Tools', w: 1.2, d: 0.6, fill: '#c62828' },
    trolley: { name: 'Tool trolley', short: 'Trolley', w: 0.9, d: 0.5, fill: '#546e7a' },
    dmgbin: { name: 'Damaged parts bin', short: 'Damaged parts', below: true, w: 0.6, d: 0.6, fill: '#e65100' },
    trash: { name: 'Rubbish bin', short: 'Rubbish', below: true, w: 0.5, d: 0.5, fill: '#607d8b' },
    boxes: { name: 'Boxes / pallet', short: 'Boxes', w: 1.2, d: 1, fill: '#d7a86e' },
    hydrant: { name: 'Fire hydrant box', short: 'Fire hose', below: true, w: 0.9, d: 0.3, fill: '#d32f2f' },
    extinguisher: { name: 'Fire extinguisher', short: 'Extinguisher', below: true, w: 0.3, d: 0.3, fill: '#e53935' },
    scootC1: { name: 'Scooter C1', short: 'C1', below: true, w: 1.2, d: 0.5, fill: '#f57c00' },
    scoot400: { name: 'Scooter 400C', short: '400C', below: true, w: 1.2, d: 0.5, fill: '#1565c0' },
    ebike: { name: 'E-bike A200', short: 'A200', below: true, w: 1.8, d: 0.6, fill: '#1f9d55' },
    label: { name: 'Text', w: 2, d: 0.5, walk: true }
  };
  function blankMap() { return { v: 2, W: 12, H: 8, w: 24, h: 16, door: { x: 0.1, y: 4, w: 1, d: 0.2, a: 270 }, racks: [], items: [] }; }
  /** Old grid maps (1 square = 0.5 m) become freeform maps. */
  function migrateMap(o) {
    var m = blankMap(), H = 0.5, A = { S: 0, W: 90, N: 180, E: 270 };
    m.W = o.w * H; m.H = o.h * H; m.w = o.w; m.h = o.h;
    m.racks = (o.racks || []).map(function (r) {
      var hor = r.dir === 'N' || r.dir === 'S';
      return { id: r.id, x: hor ? (r.x + r.len / 2) * H : (r.x + .5) * H, y: hor ? (r.y + .5) * H : (r.y + r.len / 2) * H, w: r.len * H, d: H, a: A[r.dir] || 0,
        shelves: r.shelves, slots: r.slots, model: r.model || '' };
    });
    m.items = (o.walls || []).map(function (c) { return { kind: 'wall', x: (c[0] + .5) * H, y: (c[1] + .5) * H, w: H, d: H, a: 0 }; });
    var dx = o.door ? o.door.x : 0, dy = o.door ? o.door.y : 8;
    m.door = { x: (dx + .5) * H, y: (dy + .5) * H, w: 1, d: 0.2, a: dx === 0 ? 270 : dx === o.w - 1 ? 90 : dy === 0 ? 0 : dy === o.h - 1 ? 180 : 270 };
    return m;
  }
  /* The saved setting holds the LIVE map (what everyone sees) and, inside it, an optional DRAFT that only
   * supervisors see in the editor until they press Deploy. */
  function mapRaw() {
    var row = (snap.settings || []).filter(function (r) { return r.key === 'map'; })[0], m = null;
    try { m = row && JSON.parse(row.value); } catch (e) { m = null; }
    return m;
  }
  function fixMap(m) { if (!m || !m.racks) return blankMap(); if (m.v !== 2) m = migrateMap(m); m.items = m.items || []; delete m.draft; delete m.draftAt; delete m.draftBy; return m; }
  function mapData() { var raw = mapRaw(); return fixMap(raw ? JSON.parse(JSON.stringify(raw)) : null); }
  function mapDraft() { var raw = mapRaw(); return raw && raw.draft ? { m: fixMap(JSON.parse(JSON.stringify(raw.draft))), at: raw.draftAt || '', by: raw.draftBy || '' } : null; }
  /** Saves {live, draft} in one go.  draft = null removes it. */
  function storeMap(live, draft) {
    var o = JSON.parse(JSON.stringify(live));
    o.v = 2; o.w = Math.max(6, Math.round(o.W * 2)); o.h = Math.max(6, Math.round(o.H * 2));
    if (draft) { var d = JSON.parse(JSON.stringify(draft)); d.v = 2; d.w = Math.max(6, Math.round(d.W * 2)); d.h = Math.max(6, Math.round(d.H * 2)); delete d.draft; o.draft = d; var nd = new Date(); o.draftAt = nd.getFullYear() + '-' + ('0' + (nd.getMonth() + 1)).slice(-2) + '-' + ('0' + nd.getDate()).slice(-2) + ' ' + ('0' + nd.getHours()).slice(-2) + ':' + ('0' + nd.getMinutes()).slice(-2); o.draftBy = cfg.user || ''; }
    return api('saveMap', { map: o }).then(function () {
      var row = (snap.settings = snap.settings || []).filter(function (x) { return x.key === 'map'; })[0];
      if (row) row.value = JSON.stringify(o); else snap.settings.push({ key: 'map', value: JSON.stringify(o) });
    });
  }
  function rackNo(r) { return (r && r.num) || (r && r.id) || ''; }
  /** Racks in order 1, 2, 3 … 10, 11 (by the number people see, then by id), the same everywhere in the app. */
  function rackCmp(a, b) { return String(rackNo(a)).localeCompare(String(rackNo(b)), undefined, { numeric: true, sensitivity: 'base' }) || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }); }
  function racksSorted(m) { return ((m && m.racks) || []).slice().sort(rackCmp); }
  /** Rack codes that boxes still point to (also racks removed from the map): a new rack must not take them,
   *  or those old boxes would suddenly show up on it. */
  function rackIdsInUse() { var u = {}; Object.keys(BOXES).forEach(function (k) { var pl = placeOf(k); if (pl) u[pl.rack] = 1; }); return u; }
  function rackNoOf(id) { var m = typeof mapData === 'function' ? mapData() : null; return rackNo(m && rackOn(m, id)) || id; }
  function rackOn(m, id) { return m.racks.filter(function (r) { return r.id === id; })[0]; }
  function rackModelOf(r) { return (r && r.model) || rackModel[r && r.id] || ''; }
  /** Colour strips for a rack on the map: one strip per shelf, side by side like the shelves.
   *  Inside a strip each model gets the share of that shelf's places its boxes fill; the rack's own model fills the rest. */
  function rackMapShelves(r) {
    var own = mkParts(rackModelOf(r)), L = layersOf(r), cnt = L.map(function () { return {}; }), ORD = ['NB3', 'OK4', 'NB2', 'SN1', 'UNI'];
    if (r && r.id) Object.keys(BOXES).forEach(function (k) {
      var pl = placeOf(k); if (!pl || pl.rack !== r.id || !cnt[pl.shelf - 1]) return;
      var l = (BOXES[k] || []).filter(function (x) { return P[x.sku] && MAP_TAG[P[x.sku].model]; })[0];
      if (l) { var c = cnt[pl.shelf - 1]; c[P[l.sku].model] = (c[P[l.sku].model] || 0) + 1; }
    });
    return L.map(function (lay, i) {
      var c = cnt[i], n = Math.max(1, num(lay.n)), tot = 0, ms = ORD.filter(function (m) { tot += c[m] || 0; return c[m]; });
      if (!own.length) return ms.length ? ms.map(function (m) { return { m: m, f: c[m] / tot }; }) : [{ m: '', f: 1 }];
      var other = ms.filter(function (m) { return own.indexOf(m) < 0; }), used = 0, out = [];
      other.forEach(function (m) { var f = Math.min(1 - used, Math.max(.15, c[m] / n)); used += f; out.push({ m: m, f: f }); });
      if (used < 1) out.unshift({ m: own[i % own.length], f: 1 - used });
      return out;
    });
  }
  function toWorld(it, lx, ly) { var a = (it.a || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [it.x + lx * c - ly * s, it.y + lx * s + ly * c]; }
  function toLocal(it, px, py) { var a = (it.a || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), dx = px - it.x, dy = py - it.y; return [dx * c + dy * s, -dx * s + dy * c]; }
  function covers(it, px, py, pad) { var l = toLocal(it, px, py); return Math.abs(l[0]) <= it.w / 2 + pad && Math.abs(l[1]) <= it.d / 2 + pad; }
  /** Where you stand to reach box `slot` (1 = left when you face the rack): 40 cm in front of the rack. */
  /** The shelves of a rack, bottom first: [{t: 'BIN' | 'TOTE', n: boxes}].  Older racks: same count on every shelf. */
  function layersOf(r) {
    if (r && r.layers && r.layers.length) return r.layers;
    var out = []; for (var i = 0; i < Math.max(1, (r && r.shelves) || 1); i++) out.push({ t: 'BIN', n: Math.max(1, (r && r.slots) || 1) });
    return out;
  }
  /** Small bins standing stacked on the rack roof: a shelf marked top, or the top shelf with 12 or more blue bins
   *  (nobody has 12 normal blue bins side by side).  Choosing "Blue bins" in the editor sets top: false and turns it off. */
  function isTopLayer(L, i) { var x = L[i]; return !!x && (x.top === true || (x.top !== false && i === L.length - 1 && x.t === 'BIN' && num(x.n) >= 12)); }
  /** Blue bins come in 3 sizes: normal, medium (size M), small (size S).  Small bins stacked on top are their own kind (top). */
  var BIN_SIZES = { '': 'Normal', M: 'Medium', S: 'Small' };
  function shelfKindOptions(L, i) {
    var x = L[i], top = isTopLayer(L, i), sz = x.size || '';
    var o = function (v, label, on) { return '<option value="' + v + '"' + (on ? ' selected' : '') + '>' + label + '</option>'; };
    return o('BIN', 'Blue bins · normal', x.t === 'BIN' && !top && !sz) + o('BINM', 'Blue bins · medium', x.t === 'BIN' && !top && sz === 'M') + o('BINS', 'Blue bins · small', x.t === 'BIN' && !top && sz === 'S') +
      o('TOP', 'Small bins stacked on top', top) + o('TOTE', 'White boxes', x.t === 'TOTE');
  }
  function setShelfKind(x, v) {
    if (v === 'TOP') { x.t = 'BIN'; x.top = true; delete x.size; }
    else if (v === 'TOTE') { x.t = 'TOTE'; x.top = false; delete x.size; }
    else { x.t = 'BIN'; x.top = false; if (v === 'BINM') x.size = 'M'; else if (v === 'BINS') x.size = 'S'; else delete x.size; }
  }
  function setLayers(r, L) { r.layers = L; r.shelves = L.length; r.slots = L.reduce(function (a, x) { return Math.max(a, x.n); }, 1); }
  /** Where you stand to reach box `slot` on `shelf` (1 = left when you face the rack): 40 cm in front of the rack. */
  function frontPoint(r, slot, shelf) { var L = layersOf(r), n = Math.max(1, (L[(shelf || 1) - 1] || L[0]).n); return toWorld(r, -r.w / 2 + ((slot || 1) - .5) / n * r.w, r.d / 2 + .4); }
  function doorStart(m) { return toWorld(m.door, 0, .5); }
  /** Walk from the entrance to a point, around racks, walls, benches, machines and pillars.  [[x,y] ...] in metres, or null. */
  function walkPath(m, to) {
    var G = 0.25, nx = Math.ceil(m.W / G), ny = Math.ceil(m.H / G), pad = 0.12;
    var solid = m.racks.concat(m.items.filter(function (it) { return !(THINGS[it.kind] || {}).walk; }));
    var bl = new Uint8Array(nx * ny);
    for (var gy = 0; gy < ny; gy++) for (var gx = 0; gx < nx; gx++) {
      var cx = (gx + .5) * G, cy = (gy + .5) * G;
      for (var k = 0; k < solid.length; k++) if (covers(solid[k], cx, cy, pad)) { bl[gy * nx + gx] = 1; break; }
    }
    var cellOf = function (pt) { return [Math.max(0, Math.min(nx - 1, Math.floor(pt[0] / G))), Math.max(0, Math.min(ny - 1, Math.floor(pt[1] / G)))]; };
    var nearFree = function (c) {   // the nearest walkable square
      if (!bl[c[1] * nx + c[0]]) return c;
      for (var r = 1; r < 12; r++) for (var oy = -r; oy <= r; oy++) for (var ox = -r; ox <= r; ox++) {
        var x = c[0] + ox, y = c[1] + oy; if (x >= 0 && y >= 0 && x < nx && y < ny && !bl[y * nx + x]) return [x, y];
      }
      return null;
    };
    var st = doorStart(m), A = nearFree(cellOf(st)), B = nearFree(cellOf(to)); if (!A || !B) return null;
    var prev = new Int32Array(nx * ny).fill(-1), seen = new Uint8Array(nx * ny), q = [A[1] * nx + A[0]], goal = B[1] * nx + B[0], qi = 0;
    seen[q[0]] = 1;
    var D = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    while (qi < q.length) {
      var cur = q[qi++]; if (cur === goal) break;
      var x0 = cur % nx, y0 = (cur - x0) / nx;
      for (var d = 0; d < 8; d++) {
        var x1 = x0 + D[d][0], y1 = y0 + D[d][1]; if (x1 < 0 || y1 < 0 || x1 >= nx || y1 >= ny) continue;
        var id = y1 * nx + x1; if (seen[id] || bl[id]) continue;
        if (D[d][0] && D[d][1] && (bl[y0 * nx + x1] || bl[y1 * nx + x0])) continue;   // no cutting corners
        seen[id] = 1; prev[id] = cur; q.push(id);
      }
    }
    if (!seen[goal]) return null;
    var cells = []; for (var c2 = goal; c2 !== -1; c2 = prev[c2]) cells.unshift(c2);
    var pts = [st].concat(cells.map(function (c3) { var x = c3 % nx; return [(x + .5) * G, ((c3 - x) / nx + .5) * G]; })).concat([to]);
    var clear = function (a, b) {   // straight line a-b stays on walkable squares
      var n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (G / 2));
      for (var t = 1; t < n; t++) { var c4 = cellOf([a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n]); if (bl[c4[1] * nx + c4[0]]) return false; }
      return true;
    };
    var out = [pts[0]], i0 = 0;   // shorten: go straight where nothing is in the way
    while (i0 < pts.length - 1) { var jj = pts.length - 1; while (jj > i0 + 1 && !clear(pts[i0], pts[jj])) jj--; out.push(pts[jj]); i0 = jj; }
    return out;
  }
  /** Place of a box: "R01/3/2" from the Locations tab, or read from an old code R01-S3-B02. */
  function pendingPlace(loc) {
    var k = normLoc_(loc), q = queue.filter(function (x) { return x.op === 'setPlace' && x.status === 'wait' && normLoc_(x.p.loc) === k; }).pop();
    return q ? q.p.place : null;
  }
  var SPOTS = { DRAWER: { name: 'Drawer', icon: '🗄' }, SMALL: { name: 'Small bin', icon: '🔹' }, WALL: { name: 'Wall bin', icon: '▦' } };
  function rackSpot(r) { var n = (r && r.name) || ''; return /drawer/i.test(n) ? 'DRAWER' : /wall/i.test(n) ? 'WALL' : ''; }
  function layerSpot(r, i) { var L = layersOf(r), x = L[i]; return rackSpot(r) || (x && x.t !== 'TOTE' && (x.size === 'S' || isTopLayer(L, i)) ? 'SMALL' : ''); }
  function spotOf(loc) { var pl = placeOf(loc), r = pl && rackOn(mapData(), pl.rack); return r ? layerSpot(r, pl.shelf - 1) : ''; }
  function boxKindName(loc) { var k = kindOf(loc); if (k !== 'BIN') return KIND[k].name; var sp = spotOf(loc); return sp ? SPOTS[sp].name : KIND.BIN.name; }
  function placeOf(loc) {
    if (isCarton_(normLoc_(loc))) return null;   // cartons are not on a rack: see siteOf()
    var dp = dragDraft[normLoc_(loc)];
    var rows = BOXES[normLoc_(loc)] || [], pp = dp !== undefined ? dp : pendingPlace(loc), pl = pp != null ? pp : rows.map(function (r) { return r.place; }).filter(Boolean)[0];
    if (pp === '') return null;
    if (pl) { var a = pl.split('/'); return { rack: a[0], shelf: Number(a[1]), slot: Number(a[2]) }; }
    var m = /^(R\d{2})-S(\d+)-B(\d+)/.exec(normLoc_(loc));
    return m ? { rack: m[1], shelf: Number(m[2]), slot: Number(m[3]) } : null;
  }
  /** Where a carton is kept: {site: 'WS'|'AUH', pallet} */
  function siteOf(loc) {
    var pl = ((BOXES[normLoc_(loc)] || []).map(function (r) { return r.place; }).filter(Boolean)[0] || 'WS').split('/');
    return { site: pl[0] === 'AUH' ? 'AUH' : 'WS', pallet: pl[1] ? Number(String(pl[1]).replace(/\D/g, '')) : '' };
  }
  function siteText(st) { return st.site === 'AUH' ? 'Abu Dhabi WH' + (st.pallet ? ' · pallet ' + st.pallet : '') : 'Workshop · set aside'; }
  function placeText(pl) { return 'Rack ' + rackNoOf(pl.rack) + ' · shelf ' + pl.shelf + ' from the bottom · box ' + pl.slot + ' from the left'; }
  function ordinal(n) { return n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'); }

  var MS = 40;   // pixels per metre in the drawings
  function stickman(x, y, opts) {   // x,y = feet; opts.point = arm angle (degrees, 0 = right, -90 = up), opts.walk = leg phase
    opts = opts || {}; var s = opts.size || 1, lp = Math.sin(opts.walk || 0) * 5 * s, col = opts.color || '#14181f';
    var head = '<circle cx="' + x + '" cy="' + (y - 26 * s) + '" r="' + 4.5 * s + '" fill="#fff" stroke="' + col + '" stroke-width="' + 2 * s + '"/>';
    var body = '<line x1="' + x + '" y1="' + (y - 21 * s) + '" x2="' + x + '" y2="' + (y - 9 * s) + '"/>';
    var legs = '<line x1="' + x + '" y1="' + (y - 9 * s) + '" x2="' + (x - lp) + '" y2="' + y + '"/><line x1="' + x + '" y1="' + (y - 9 * s) + '" x2="' + (x + lp) + '" y2="' + y + '"/>';
    var arms;
    if (opts.point != null) {
      var a = opts.point * Math.PI / 180, L = 11 * s;
      arms = '<line x1="' + x + '" y1="' + (y - 18 * s) + '" x2="' + (x + Math.cos(a) * L) + '" y2="' + (y - 18 * s + Math.sin(a) * L) + '"/><line x1="' + x + '" y1="' + (y - 18 * s) + '" x2="' + (x - 6 * s) + '" y2="' + (y - 11 * s) + '"/>';
    } else arms = '<line x1="' + (x - 7 * s - lp * .6) + '" y1="' + (y - 13 * s) + '" x2="' + x + '" y2="' + (y - 18 * s) + '"/><line x1="' + x + '" y1="' + (y - 18 * s) + '" x2="' + (x + 7 * s + lp * .6) + '" y2="' + (y - 13 * s) + '"/>';
    return '<g class="man" stroke="' + col + '" stroke-width="' + 2.2 * s + '" stroke-linecap="round" fill="none">' + body + legs + arms + head + '</g>';
  }
  /** Simple pictures of furniture, seen from above (w, d in pixels, centred on 0,0). */
  var FURN = {
    walkway: function (w, d, T) {
      var arrows = '', n = Math.max(1, Math.floor(w / 70));
      for (var i = 0; i < n; i++) { var x = -w / 2 + (i + .5) * w / n; arrows += '<path d="M' + (x - 8) + ',-5 L' + (x + 4) + ',0 L' + (x - 8) + ',5" fill="none" stroke="#e0b000" stroke-width="3" stroke-linecap="round"/>'; }
      return '<rect x="' + (-w / 2) + '" y="' + (-d / 2) + '" width="' + w + '" height="' + d + '" fill="' + T.fill + '"/>' +
        '<line x1="' + (-w / 2) + '" y1="' + (-d / 2 + 2) + '" x2="' + (w / 2) + '" y2="' + (-d / 2 + 2) + '" stroke="#f2c200" stroke-width="4" stroke-dasharray="14 8"/>' +
        '<line x1="' + (-w / 2) + '" y1="' + (d / 2 - 2) + '" x2="' + (w / 2) + '" y2="' + (d / 2 - 2) + '" stroke="#f2c200" stroke-width="4" stroke-dasharray="14 8"/>' + arrows;
    },
    table: function (w, d, T) {
      return '<rect x="' + (-w / 2) + '" y="' + (-d / 2) + '" width="' + w + '" height="' + d + '" rx="3" fill="' + T.fill + '" stroke="#6d4c41" stroke-width="2"/>' +
        '<rect x="' + (-w / 2 + 4) + '" y="' + (-d / 2 + 4) + '" width="' + (w - 8) + '" height="' + (d - 8) + '" rx="2" fill="#bcaaa4"/>';
    },
    chair: function (w, d, T) {
      return '<rect x="' + (-w / 2) + '" y="' + (-d / 2 + d * .2) + '" width="' + w + '" height="' + (d * .8) + '" rx="' + (w * .2) + '" fill="' + T.fill + '"/>' +
        '<rect x="' + (-w / 2) + '" y="' + (-d / 2) + '" width="' + w + '" height="' + (d * .25) + '" rx="3" fill="#455a64"/>';
    },
    tools: function (w, d, T) {
      var out = '<rect x="' + (-w / 2) + '" y="' + (-d / 2) + '" width="' + w + '" height="' + d + '" rx="2" fill="' + T.fill + '" stroke="#8e0000" stroke-width="2"/>', n = Math.max(2, Math.round(w / 14));
      for (var i = 1; i < n; i++) { var x = -w / 2 + i * w / n; out += '<line x1="' + x + '" y1="' + (-d / 2 + 3) + '" x2="' + x + '" y2="' + (d / 2 - 3) + '" stroke="#ff8a80" stroke-width="1.5"/>'; }
      return out;
    },
    trolley: function (w, d, T) {   // tool table on wheels: tray with a rim, two drawers, castors, push handle (left)
      var c = Math.max(2.5, Math.min(w, d) * .12), hx = -w / 2 + 4;
      return '<rect x="' + (-w / 2 + 6) + '" y="' + (-d / 2) + '" width="' + (w - 6) + '" height="' + d + '" rx="3" fill="' + T.fill + '" stroke="#263238" stroke-width="2"/>' +
        '<rect x="' + (-w / 2 + 10) + '" y="' + (-d / 2 + 4) + '" width="' + (w - 14) + '" height="' + (d - 8) + '" rx="2" fill="#90a4ae"/>' +
        '<line x1="' + (-w / 2 + 10 + (w - 14) / 2) + '" y1="' + (-d / 2 + 4) + '" x2="' + (-w / 2 + 10 + (w - 14) / 2) + '" y2="' + (d / 2 - 4) + '" stroke="#546e7a" stroke-width="1.5"/>' +
        '<line x1="' + hx + '" y1="' + (-d / 2 + 3) + '" x2="' + hx + '" y2="' + (d / 2 - 3) + '" stroke="#263238" stroke-width="3" stroke-linecap="round"/>' +
        [[-w / 2 + 9, -d / 2 + 3], [w / 2 - 3, -d / 2 + 3], [-w / 2 + 9, d / 2 - 3], [w / 2 - 3, d / 2 - 3]].map(function (p) { return '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="' + c + '" fill="#212121"/>'; }).join('');
    },
    dmgbin: function (w, d, T) { return FURN.bin(w, d, T, true); },
    trash: function (w, d, T) { return FURN.bin(w, d, T, false); },
    bin: function (w, d, T, warn) {   // wheelie bin from above: lid with grip, hinge at the back, warning mark for damaged parts
      var out = '<rect x="' + (-w / 2) + '" y="' + (-d / 2) + '" width="' + w + '" height="' + d + '" rx="' + Math.min(w, d) * .12 + '" fill="' + T.fill + '" stroke="rgba(0,0,0,.45)" stroke-width="2"/>' +
        '<rect x="' + (-w / 2) + '" y="' + (-d / 2) + '" width="' + w + '" height="' + d * .16 + '" rx="2" fill="rgba(0,0,0,.35)"/>' +
        '<rect x="' + (-w * .25) + '" y="' + (d / 2 - d * .2) + '" width="' + w * .5 + '" height="' + d * .1 + '" rx="2" fill="rgba(0,0,0,.4)"/>';
      if (warn) { var t = Math.min(w, d) * .28; out += '<polygon points="0,' + (-t) + ' ' + t + ',' + t * .75 + ' ' + (-t) + ',' + t * .75 + '" fill="#ffd600" stroke="#212121" stroke-width="1.2" stroke-linejoin="round"/><text x="0" y="' + t * .55 + '" text-anchor="middle" font-size="' + t * 1.1 + '" font-weight="900" fill="#212121">!</text>'; }
      return out;
    },
    hydrant: function (w, d, T) {   // wall cabinet with a rolled hose
      var r = Math.min(d * .36, w * .2);
      return '<rect x="' + (-w / 2) + '" y="' + (-d / 2) + '" width="' + w + '" height="' + d + '" rx="2" fill="' + T.fill + '" stroke="#8e0000" stroke-width="2"/>' +
        '<circle cx="' + (-w / 4) + '" cy="0" r="' + r + '" fill="none" stroke="#fff" stroke-width="2"/><circle cx="' + (-w / 4) + '" cy="0" r="' + r * .45 + '" fill="none" stroke="#fff" stroke-width="1.5"/>' +
        '<rect x="' + (w / 8) + '" y="' + (-d / 2 + 3) + '" width="' + (w / 4) + '" height="' + (d - 6) + '" rx="1" fill="#ffcdd2"/>';
    },
    extinguisher: function (w, d, T) {   // bottle seen from above, with handle and hose
      var r = Math.min(w, d) / 2;
      return '<circle r="' + r + '" fill="' + T.fill + '" stroke="#8e0000" stroke-width="2"/><circle r="' + r * .45 + '" fill="#212121"/>' +
        '<path d="M0,0 Q' + r * 1.1 + ',' + (-r * .2) + ' ' + r * 1.25 + ',' + r * .7 + '" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/>';
    },
    scootC1: function (w, d, T) { return FURN.scooter(w, d, T); },
    scoot400: function (w, d, T) { return FURN.scooter(w, d, T); },
    scooter: function (w, d, T) {   // kick scooter from above: wheels, deck, stem, handlebar (front = right)
      var wl = w * .17, wt = Math.max(3, d * .2), dk = d * .42;
      return '<rect x="' + (-w / 2) + '" y="' + (-wt / 2) + '" width="' + wl + '" height="' + wt + '" rx="' + wt / 2 + '" fill="#212121"/>' +
        '<rect x="' + (w / 2 - wl) + '" y="' + (-wt / 2) + '" width="' + wl + '" height="' + wt + '" rx="' + wt / 2 + '" fill="#212121"/>' +
        '<rect x="' + (-w / 2 + wl * .6) + '" y="' + (-dk / 2) + '" width="' + (w * .66) + '" height="' + dk + '" rx="' + dk / 3 + '" fill="' + T.fill + '" stroke="rgba(0,0,0,.35)" stroke-width="1"/>' +
        '<rect x="' + (-w / 2 + wl * .9) + '" y="' + (-dk / 2 + 2) + '" width="' + (w * .45) + '" height="' + Math.max(1, dk - 4) + '" rx="2" fill="#37474f" opacity=".55"/>' +
        '<line x1="' + (w / 2 - wl * 1.15) + '" y1="' + (-d / 2 + 1) + '" x2="' + (w / 2 - wl * 1.15) + '" y2="' + (d / 2 - 1) + '" stroke="#212121" stroke-width="3" stroke-linecap="round"/>' +
        '<circle cx="' + (w / 2 - wl * 1.15) + '" cy="0" r="' + Math.max(2.5, d * .14) + '" fill="' + T.fill + '" stroke="#212121" stroke-width="1.5"/>';
    },
    ebike: function (w, d, T) {   // bicycle from above: thin tyres, frame, saddle, handlebar (front = right)
      var wl = w * .3, wt = Math.max(3, d * .14);
      return '<rect x="' + (-w / 2) + '" y="' + (-wt / 2) + '" width="' + wl + '" height="' + wt + '" rx="' + wt / 2 + '" fill="#212121"/>' +
        '<rect x="' + (w / 2 - wl) + '" y="' + (-wt / 2) + '" width="' + wl + '" height="' + wt + '" rx="' + wt / 2 + '" fill="#212121"/>' +
        '<rect x="' + (-w * .28) + '" y="' + (-d * .13) + '" width="' + (w * .56) + '" height="' + (d * .26) + '" rx="' + d * .12 + '" fill="' + T.fill + '" stroke="rgba(0,0,0,.35)" stroke-width="1"/>' +
        '<rect x="' + (-w * .2) + '" y="' + (-d * .16) + '" width="' + (w * .16) + '" height="' + (d * .32) + '" rx="' + d * .1 + '" fill="#263238"/>' +
        '<line x1="' + (w * .3) + '" y1="' + (-d / 2 + 1) + '" x2="' + (w * .3) + '" y2="' + (d / 2 - 1) + '" stroke="#212121" stroke-width="3" stroke-linecap="round"/>' +
        '<rect x="' + (w * .3 - 3) + '" y="' + (-d / 2) + '" width="6" height="' + (d * .18) + '" rx="2" fill="#212121"/><rect x="' + (w * .3 - 3) + '" y="' + (d / 2 - d * .18) + '" width="6" height="' + (d * .18) + '" rx="2" fill="#212121"/>';
    },
    boxes: function (w, d, T) {
      var out = '<rect x="' + (-w / 2) + '" y="' + (-d / 2) + '" width="' + w + '" height="' + d + '" fill="#8d6e63" opacity=".35"/>', cols = Math.max(1, Math.round(w / 22)), rows = Math.max(1, Math.round(d / 22)), cw = w / cols, ch = d / rows;
      for (var r = 0; r < rows; r++) for (var c = 0; c < cols; c++) {
        var x = -w / 2 + c * cw + 1.5, y = -d / 2 + r * ch + 1.5;
        out += '<rect x="' + x + '" y="' + y + '" width="' + (cw - 3) + '" height="' + (ch - 3) + '" fill="' + T.fill + '" stroke="#a1764a" stroke-width="1"/>' +
          '<line x1="' + x + '" y1="' + (y + (ch - 3) / 2) + '" x2="' + (x + cw - 3) + '" y2="' + (y + (ch - 3) / 2) + '" stroke="#c49a63" stroke-width="2"/>';
      }
      return out;
    }
  };
  function itemSvg(it, kind, o) {
    var S = MS, w = it.w * S, d = it.d * S, many = o.multi && o.multi.length > 1, sel = o.sel === o.key && !many, inGroup = many && o.multi.indexOf(o.key) >= 0, body;
    if (kind === 'rack') {
      var shelves = rackMapShelves(it), lit = o.hi === it.id, op = (o.hi && !lit ? .35 : 1), sh = d / shelves.length;
      body = shelves.map(function (bands, si) {
        var bx = -w / 2, y0 = -d / 2 + sh * si;
        return bands.map(function (b) { var bw = w * b.f, rr = '<rect x="' + bx + '" y="' + y0 + '" width="' + (bw + .5) + '" height="' + (sh + .5) + '" fill="' + (MAP_COLORS[b.m] || MAP_COLORS['']) + '" opacity="' + op + '"/>'; bx += bw; return rr; }).join('') +
          (si ? '<line x1="' + (-w / 2) + '" y1="' + y0 + '" x2="' + (w / 2) + '" y2="' + y0 + '" stroke="#fff" stroke-width=".8" opacity=".55"/>' : '');
      }).join('') +
        '<rect x="' + (-w / 2) + '" y="' + (-d / 2) + '" width="' + w + '" height="' + d + '" rx="3" fill="none"' + (lit ? ' stroke="#ffd400" stroke-width="5"' : '') + '/>' +
        '<line x1="' + (-w / 2) + '" y1="' + (d / 2) + '" x2="' + (w / 2) + '" y2="' + (d / 2) + '" stroke="#fff" stroke-width="3" opacity=".95"/>' +
        '<text x="0" y="' + Math.min(5, d / 4) + '" text-anchor="middle" font-size="' + Math.max(9, Math.min(14, d * .55)) + '" font-weight="800" fill="#fff">' + esc(rackNo(it)) + (it.name ? '<tspan font-size="' + Math.max(8, Math.min(11, d * .4)) + '" font-weight="600"> · ' + esc(it.name) + '</tspan>' : '') + '</text>';
    } else if (kind === 'door') {
      body = '<rect x="' + (-w / 2) + '" y="' + (-d / 2) + '" width="' + w + '" height="' + d + '" fill="#1f9d55" stroke="#0f6b37" stroke-width="2"/>' +
        '<line x1="0" y1="' + (d / 2) + '" x2="0" y2="' + (d / 2 + S * .7) + '" stroke="#1f9d55" stroke-width="4" stroke-linecap="round"/>' +
        '<polygon points="0,' + (d / 2 + S * .95) + ' -7,' + (d / 2 + S * .6) + ' 7,' + (d / 2 + S * .6) + '" fill="#1f9d55"/>';
    } else {
      var T = THINGS[kind] || THINGS.wall;
      body = kind === 'label' ? '' : FURN[kind] ? FURN[kind](w, d, T) : '<rect x="' + (-w / 2) + '" y="' + (-d / 2) + '" width="' + w + '" height="' + d + '" rx="' + (kind === 'pillar' ? 3 : 2) + '" fill="' + T.fill + '"' + (kind === 'area' ? ' stroke="#64b5f6" stroke-width="2" stroke-dasharray="6 4"' : '') + '/>';
      var txt = kind === 'wall' ? (it.text || '') : (it.text || T.short || T.name);
      if (txt && kind === 'label') body += '<text x="0" y="5" text-anchor="middle" font-size="16" font-weight="800" fill="#0f4fa3">' + esc(txt) + '</text>';
      else if (txt) {   // every object shows what it is: inside when it fits, otherwise just below it
        var light = { area: 1, walkway: 1, boxes: 1 }[kind], fit = Math.min(12, (w - 6) / (txt.length * .62), d * .6), fs, ty, fill, halo;
        if (fit >= 9 && !T.below) { fs = fit; ty = fs * .36; fill = light ? '#14181f' : '#fff'; halo = light ? 'rgba(255,255,255,.85)' : 'rgba(0,0,0,.35)'; }
        else { fs = T.below ? 9.5 : 10; ty = d / 2 + 10; fill = '#14181f'; halo = 'rgba(255,255,255,.95)'; }
        body += '<text x="0" y="' + ty.toFixed(1) + '" text-anchor="middle" font-size="' + fs.toFixed(1) + '" font-weight="800" fill="' + fill + '" stroke="' + halo + '" stroke-width="' + (fs / 4).toFixed(1) + '" paint-order="stroke" stroke-linejoin="round" pointer-events="none">' + esc(txt) + '</text>';
      }
      if (kind === 'label' && o.edit) body = '<rect x="' + (-w / 2) + '" y="' + (-d / 2) + '" width="' + w + '" height="' + d + '" fill="rgba(30,111,217,.06)" stroke="#9fc3f0" stroke-dasharray="4 3"/>' + body;
    }
    var hand = '';
    if (sel) {   // edit handles, small and inside the object so the gap to the next one stays visible
      var hs = 5;
      hand = '<rect x="' + (-w / 2 - 1.5) + '" y="' + (-d / 2 - 1.5) + '" width="' + (w + 3) + '" height="' + (d + 3) + '" fill="none" stroke="#14181f" stroke-width="1.4" stroke-dasharray="4 3"/>' +
        '<line x1="0" y1="' + (-d / 2) + '" x2="0" y2="' + (-d / 2 - 18) + '" stroke="#1e6fd9" stroke-width="1.5"/>' +
        '<circle data-h="rot" cx="0" cy="' + (-d / 2 - 18) + '" r="6" fill="#1e6fd9" stroke="#fff" stroke-width="1.5"/>' +
        (kind === 'door' ? '' : '<rect data-h="len" x="' + (w / 2 - 2 * hs - 1) + '" y="' + (-hs) + '" width="' + 2 * hs + '" height="' + 2 * hs + '" rx="2" fill="#fff" stroke="#1e6fd9" stroke-width="2"/>' +
        '<rect data-h="dep" x="' + (w / 4 - hs) + '" y="' + (-d / 2 + 1) + '" width="' + 2 * hs + '" height="' + Math.min(2 * hs, Math.max(4, d - 2)) + '" rx="2" fill="#fff" stroke="#1e6fd9" stroke-width="2"/>');
    } else if (inGroup) hand = '<rect x="' + (-w / 2 - 1.5) + '" y="' + (-d / 2 - 1.5) + '" width="' + (w + 3) + '" height="' + (d + 3) + '" fill="rgba(30,111,217,.10)" stroke="#1e6fd9" stroke-width="1.6" stroke-dasharray="4 3"/>';
    return '<g data-it="' + o.key + '" transform="translate(' + (it.x * S) + ',' + (it.y * S) + ') rotate(' + (it.a || 0) + ')" style="cursor:' + (o.edit ? 'move' : 'default') + '">' + body + hand + '</g>';
  }
  /** Top view SVG content.  o.hi = rack to light up, o.path = walk, o.sel = selected key (editing), o.edit */
  function topInner(m, o) {
    o = o || {}; var S = MS, W = m.W * S, H = m.H * S, g = '';
    for (var gx = 0; gx <= m.W + 1e-9; gx += .5) g += '<line x1="' + gx * S + '" y1="0" x2="' + gx * S + '" y2="' + H + '"' + (Math.abs(gx - Math.round(gx)) < 1e-9 ? ' stroke="#d9dde3"' : '') + '/>';
    for (var gy = 0; gy <= m.H + 1e-9; gy += .5) g += '<line x1="0" y1="' + gy * S + '" x2="' + W + '" y2="' + gy * S + '"' + (Math.abs(gy - Math.round(gy)) < 1e-9 ? ' stroke="#d9dde3"' : '') + '/>';
    var items = m.items.map(function (it, n) { return { it: it, n: n }; });
    var flat = { area: 1, walkway: 1 }, under = items.filter(function (x) { return flat[x.it.kind]; }), over = items.filter(function (x) { return !flat[x.it.kind] && x.it.kind !== 'label'; }), labels = items.filter(function (x) { return x.it.kind === 'label'; });
    var hid = o.hidden || {}, items2 = function (arr) { return arr.filter(function (x) { return !hid['i' + x.n]; }); };
    under = items2(under); over = items2(over); labels = items2(labels);
    var draw = function (x) { return itemSvg(x.it, x.it.kind, { key: 'i' + x.n, sel: o.sel, edit: o.edit, multi: o.multi }); };
    var path = '';
    if (o.path && o.path.length > 1) {
      var last = o.path[o.path.length - 1];
      path = '<polyline points="' + o.path.map(function (c) { return c[0] * S + ',' + c[1] * S; }).join(' ') + '" fill="none" stroke="#ffb300" stroke-width="5" stroke-dasharray="9 6" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<circle cx="' + last[0] * S + '" cy="' + last[1] * S + '" r="7" fill="#ffb300"/>';
    }
    var dp = toWorld(m.door, 0, 1.45), sign = '<g pointer-events="none"><rect x="' + (dp[0] * S - 48) + '" y="' + (dp[1] * S - 12) + '" width="96" height="24" rx="6" fill="#1f9d55"/><text x="' + dp[0] * S + '" y="' + (dp[1] * S + 5) + '" text-anchor="middle" font-size="13" font-weight="900" fill="#fff" letter-spacing="1">🚪 ENTRANCE</text></g>';
    var floor = '<defs><pattern id="floorTiles" width="' + S + '" height="' + S + '" patternUnits="userSpaceOnUse">' +
        '<rect width="' + S + '" height="' + S + '" fill="#e8e5de"/><rect x="1" y="1" width="' + (S - 2) + '" height="' + (S - 2) + '" fill="#efece6"/>' +
        '<path d="M1,' + (S - 1) + ' L1,1 L' + (S - 1) + ',1" fill="none" stroke="#f8f6f2" stroke-width="1.5"/>' +
        '<circle cx="' + S * .3 + '" cy="' + S * .65 + '" r="1" fill="#dcd8cf"/><circle cx="' + S * .72 + '" cy="' + S * .28 + '" r="1.2" fill="#dcd8cf"/></pattern></defs>' +
      '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="url(#floorTiles)"/>';
    return floor + (o.edit ? '<g stroke="#d9d5cc" stroke-width=".6" opacity=".7">' + g + '</g>' : '') +
      under.map(draw).join('') + over.map(draw).join('') +
      m.racks.filter(function (r) { return !hid['r' + r.id]; }).map(function (r) { return itemSvg(r, 'rack', { key: 'r' + r.id, hi: o.hi, sel: o.sel, edit: o.edit, multi: o.multi }); }).join('') +
      labels.map(draw).join('') + '<rect x="-4" y="-4" width="' + (W + 8) + '" height="' + (H + 8) + '" fill="none" stroke="#3b4048" stroke-width="8" rx="2"/>' +
      path + itemSvg(m.door, 'door', { key: 'door', sel: o.sel, edit: o.edit, multi: o.multi }) + sign + (o.edit && o.sel && !(o.multi && o.multi.length > 1) ? gapsSvg(m, o.sel, o.hidden || {}) : '') +
      (o.box ? '<rect x="' + Math.min(o.box[0], o.box[2]) * S + '" y="' + Math.min(o.box[1], o.box[3]) * S + '" width="' + Math.abs(o.box[2] - o.box[0]) * S + '" height="' + Math.abs(o.box[3] - o.box[1]) * S + '" fill="rgba(30,111,217,.08)" stroke="#1e6fd9" stroke-width="1.2" stroke-dasharray="5 3"/>' : '') +
      (o.guides || []).map(function (gl) { return '<line x1="' + gl[0] * S + '" y1="' + gl[1] * S + '" x2="' + gl[2] * S + '" y2="' + gl[3] * S + '" stroke="#ff2d8f" stroke-width="1.6" stroke-dasharray="5 3"/>'; }).join('') +
      '<g id="manLayer"></g>';
  }
  function topSvg(m, o) {
    return '<svg viewBox="-60 -60 ' + (m.W * MS + 120) + ' ' + (m.H * MS + 120) + '" xmlns="http://www.w3.org/2000/svg"><g id="mapContent">' + topInner(m, o) + '</g></svg>';
  }
  /** Front view of a rack: shelves (1 = bottom) and boxes (1 = left), the target box lit, the stickman pointing at it. */
  /** Front view of a rack, shelf by shelf (1 = bottom).  Each shelf has its own kind and number of boxes.
   *  The target box is lit, the stickman points at it.  Returns svg; rackHit() turns a tap into {shelf, slot}. */
  var RK = { ox: 70, oy: 14, iw: 300, hBIN: 32, hTOTE: 46, hSMALL: 26, hMED: 29 };
  function rackRows(r) {   // shelf rectangles from the top down
    var L = layersOf(r), y = RK.oy, rows = [];
    var frame = null, inTop = true;   // layers marked top: small bins standing on the rack's roof, outside the frame
    for (var i = L.length - 1; i >= 0; i--) {
      var top = inTop && isTopLayer(L, i); if (!top) inTop = false;
      if (!top && frame == null) { frame = y; if (rows.length) { y += 6; frame = y; } }
      var n = Math.max(1, L[i].n), lv = top && n > 1 ? 2 : 1, h = top ? RK.hSMALL * lv : L[i].t === 'TOTE' ? RK.hTOTE : L[i].size === 'S' ? RK.hSMALL : L[i].size === 'M' ? RK.hMED : RK.hBIN;
      rows.push({ shelf: i + 1, t: L[i].t, n: n, y: y, h: h, top: top, lv: lv, cols: Math.ceil(n / lv), size: top ? 'S' : L[i].size || '' }); y += h;
    }
    return { rows: rows, bottom: y, frame: frame == null ? RK.oy : frame };
  }
  function rackHit(r, x, y) {
    var R = rackRows(r).rows.filter(function (q) { return y >= q.y && y < q.y + q.h; })[0];
    if (!R || x < RK.ox || x > RK.ox + RK.iw) return null;
    if (R.top) { var c0 = Math.min(R.cols - 1, Math.floor((x - RK.ox) / (RK.iw / R.cols))), lv0 = Math.min(R.lv - 1, Math.floor((R.y + R.h - y) / RK.hSMALL)); return { shelf: R.shelf, slot: Math.min(R.n, lv0 * R.cols + c0 + 1) }; }
    return { shelf: R.shelf, slot: Math.min(R.n, Math.floor((x - RK.ox) / (RK.iw / R.n)) + 1) };
  }
  /** "shelf/slot" -> box code, for every box placed on rack id (skip = the box being placed) */
  /** A tapped spot may hold two or more boxes (🔀 Mix): ask which one, then cb(box).  One box: cb straight away. */
  function pickShared(occ, key, cb) {
    var all = occ[key] ? [occ[key]].concat((occ.more && occ.more[key]) || []) : [];
    if (all.length < 2) return cb(all[0] || null);
    modal('<h3>🔀 ' + all.length + ' boxes share this spot</h3><p class="hint">Which one?</p><div class="nphlist">' + all.map(function (b) {
      var parts = inBox(b).map(function (x) { return P[x.sku] ? P[x.sku].name + ' (' + num(x.qty) + ')' : x.sku; });
      return '<button type="button" class="item" data-shb="' + esc(b) + '"><span class="grow"><b class="mono">' + esc(b) + '</b><br><small>' + esc(parts.join(' · ') || 'empty') + '</small></span><i>›</i></button>';
    }).join('') + '</div><div class="btns"><button class="big" data-x="close">Cancel</button></div>');
    qsa('#modalBody [data-shb]').forEach(function (b) { b.onclick = function () { closeModal(); cb(b.dataset.shb); }; });
  }
  function rackOcc(id, skip) {
    var occ = {}, more = {};
    Object.keys(BOXES).concat(queue.filter(function (x) { return x.op === 'setPlace' && x.status === 'wait'; }).map(function (x) { return normLoc_(x.p.loc); })).forEach(function (k) {
      if (k === skip || occ.__seen && occ.__seen[k]) return;
      var pl = placeOf(k); (occ.__seen = occ.__seen || {})[k] = 1;
      if (!pl || pl.rack !== id) return;
      var key = pl.shelf + '/' + pl.slot;
      if (occ[key]) (more[key] = more[key] || []).push(k); else occ[key] = k;
    });
    delete occ.__seen;
    // shortcut: a mixed spot answers with its first box only (the rest are in .more, shown as "+1"); taps open the first box
    Object.defineProperty(occ, 'more', { value: more });
    return occ;
  }
  function rackSvg(r, pl, label, occ, o) {
    var RR = rackRows(r), ox = RK.ox, iw = RK.iw, W = ox + iw + 20, H = RR.bottom + 44, col = mkCol(rackModelOf(r)), out = '', target = null;
    out += '<rect x="' + (ox - 6) + '" y="' + (RR.frame - 6) + '" width="' + (iw + 12) + '" height="' + (RR.bottom - RR.frame + 12) + '" rx="4" fill="none" stroke="' + col + '" stroke-width="6"/>';
    RR.rows.forEach(function (q) {
      var cw = iw / q.n, tote = q.t === 'TOTE';
      out += '<text x="' + (ox - 12) + '" y="' + (q.y + q.h / 2) + '" text-anchor="end" font-size="11" font-weight="700" fill="#5f6672">Shelf ' + q.shelf + '</text>' +
        '<text x="' + (ox - 12) + '" y="' + (q.y + q.h / 2 + 11) + '" text-anchor="end" font-size="8.5" fill="' + (tote ? '#5f6672' : '#1e6fd9') + '">' + (q.top ? 'small ×' : tote ? 'white ×' : q.size === 'S' ? 'small blue ×' : q.size === 'M' ? 'medium blue ×' : 'blue ×') + q.n + '</text>';
      for (var sl = 1; sl <= q.n; sl++) {
        var cwS = q.top ? iw / q.cols : cw, lvS = q.top ? Math.floor((sl - 1) / q.cols) : 0, cyS = q.top ? q.y + q.h - (lvS + 1) * RK.hSMALL : q.y, chS = q.top ? RK.hSMALL : q.h;
        var x = ox + (q.top ? (sl - 1) % q.cols : sl - 1) * cwS, hit = pl && pl.shelf === q.shelf && pl.slot === sl, pad = q.top ? Math.min(2, cwS * .06) : Math.min(3, cwS * .08), vp = q.top ? 1 : 4;
        if (hit) target = [x + cwS / 2, cyS + chS / 2];
        out += '<rect x="' + (x + pad) + '" y="' + (cyS + vp) + '" width="' + Math.max(2, cwS - 2 * pad) + '" height="' + (chS - 2 * vp) + '" rx="3" fill="' + (hit ? '#ffd400' : tote ? '#ffffff' : '#dbe9fb') + '" stroke="' + (hit ? '#b07d00' : tote ? '#9aa1ab' : '#7fb0ec') + '" stroke-width="' + (hit ? 3 : 1.2) + '">' + (hit ? '<animate attributeName="opacity" values="1;.45;1" dur="1.1s" repeatCount="indefinite"/>' : '') + '</rect>';
        if (hit) out += '<text x="' + (x + cwS / 2) + '" y="' + (cyS + chS / 2 + 3) + '" text-anchor="middle" font-size="' + Math.min(9, cwS / 5.5) + '" font-weight="800" fill="#14181f">' + esc(label || '') + '</text>';
        else if (occ && occ[q.shelf + '/' + sl]) out += '<rect x="' + (x + pad) + '" y="' + (cyS + vp) + '" width="' + Math.max(2, cwS - 2 * pad) + '" height="' + (chS - 2 * vp) + '" rx="3" fill="' + (tote ? '#eceff3' : '#bcd6f6') + '" stroke="#5f6672" stroke-width="1.2"/>' +
          '<text x="' + (x + cwS / 2) + '" y="' + (cyS + chS / 2 + 3) + '" text-anchor="middle" font-size="' + Math.min(8, cwS / 6) + '" font-weight="700" fill="#37414f">' + esc(occ[q.shelf + '/' + sl]) + (occ.more && occ.more[q.shelf + '/' + sl] ? ' +' + occ.more[q.shelf + '/' + sl].length : '') + '</text>';
        else if ((q.top ? q.cols : q.n) <= 12) out += '<text x="' + (x + cwS / 2) + '" y="' + (cyS + chS - 5) + '" text-anchor="middle" font-size="7.5" fill="#9aa1ab">' + sl + '</text>';
      }
      if (!q.top) out += '<line x1="' + (ox - 3) + '" y1="' + (q.y + q.h) + '" x2="' + (ox + iw + 3) + '" y2="' + (q.y + q.h) + '" stroke="#9aa1ab" stroke-width="2"/>';
    });
    out += '<text x="' + (ox + iw / 2) + '" y="' + (RR.bottom + 16) + '" text-anchor="middle" font-size="10" fill="#9aa1ab">boxes counted from your left →</text>';
    var manX = 34, manY = H - 6, sz = 1.5;
    if (target && !(o && o.noMan)) out += stickman(manX, manY, { point: Math.atan2(target[1] - (manY - 18 * sz), target[0] - manX) * 180 / Math.PI, size: sz });
    // no box to point at (Racks tab, Edit shelves, Restock): no stick man
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">' + out + '</svg>';
  }
  var walkTimer = null;
  function animateWalk(path, done) {
    clearInterval(walkTimer);
    var layer = document.querySelector('#mapTop #manLayer'); if (!layer || !path || path.length < 2) { if (done) done(); return; }
    var pts = path.map(function (c) { return [c[0] * MS, c[1] * MS]; }), seg = 0, pos = 0, step = 0, speed = 6;
    walkTimer = setInterval(function () {
      if (!document.body.contains(layer)) { clearInterval(walkTimer); return; }
      var a = pts[seg], b = pts[seg + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      pos += speed; step += .9;
      while (pos >= L && seg < pts.length - 2) { pos -= L; seg++; a = pts[seg]; b = pts[seg + 1]; L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; }
      if (seg >= pts.length - 2 && pos >= L) { clearInterval(walkTimer); var e = pts[pts.length - 1]; layer.innerHTML = stickman(e[0], e[1] + 8, { size: 1, color: '#b42318' }); if (done) done(); return; }
      var t = Math.min(1, pos / L);
      layer.innerHTML = stickman(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t + 8, { size: 1, walk: step, color: '#b42318' });
    }, 40);
  }

  /* ---- 3D: guided walk to a box, or walk around yourself (walk3d.js) ---- */
  function open3d(opts, btn) {
    var m = opts.map, label = btn && btn.textContent;
    var idx = {};   // what box sits at each place: "R01|3|2" -> rows
    Object.keys(BOXES).forEach(function (k) { var pl = placeOf(k); if (pl) idx[pl.rack + '|' + pl.shelf + '|' + pl.slot] = { loc: k, rows: (BOXES[k] || []).filter(function (x) { return P[x.sku]; }) }; });
    opts.things = THINGS;
    opts.rackStyle = function (x) { return { label: rackNo(x), color: mkCol(rackModelOf(x)) }; };
    opts.boxInfo = function (rackId, shelf, slot) {
      var b = idx[rackId + '|' + shelf + '|' + slot]; if (!b) return 'No box set at this place';
      var r0 = b.rows[0]; if (!r0) return b.loc + ' · empty';
      return b.loc + ' · ' + P[r0.sku].name + ' (' + codeOf(P[r0.sku]) + ') · ' + num(r0.qty) + ' pcs' + (b.rows.length > 1 ? ' · +' + (b.rows.length - 1) + ' more part' + (b.rows.length > 2 ? 's' : '') : '');
    };
    if (btn) { btn.disabled = true; btn.textContent = 'Loading 3D…'; }
    return loadScript(THREE_LIB).then(function () { Walk3D.open(opts); })
      .catch(function (e) { toast(/3D/.test(e.message || '') ? e.message : 'The 3D view needs internet the first time it opens.', 'bad'); })
      .then(function () { if (btn) { btn.disabled = false; btn.textContent = label; } });
    void m;
  }

  /* ---- Find a part ---- */
  var wayNow = null;   // {sku, loc}
  function showWay(sku, loc) {
    wayNow = { sku: sku, loc: loc }; $('mapHits').innerHTML = '';   // the search text stays, to type the next box quickly
    showTab('map');
  }
  function renderMap() {
    var m = mapData();
    $('mapEditBtns').style.display = isSup() && !mapEd ? '' : 'none';
    if (mapEd) { $('mapDraftNote').innerHTML = ''; $('mapFind').style.display = 'none'; $('mapSteps').innerHTML = ''; $('rackCard').style.display = 'none'; $('mapCap').textContent = 'Workshop (top view) · editing'; return drawEditor(); }
    var dft = isSup() && mapDraft();
    $('mapDraftNote').innerHTML = dft ? '<div class="draftnote">📝 You have a <b>draft</b> of the map that is not live yet (saved ' + esc(dft.at) + (dft.by ? ' by ' + esc(dft.by) : '') + '). <button type="button" class="pvbtn" id="draftOpen"><svg class="ic" aria-hidden="true"><use href="#i-edit"/></svg> Continue editing</button></div>' : '';
    if ($('draftOpen')) $('draftOpen').onclick = function () { $('mapEditOpen').onclick(); };
    $('mapFind').style.display = ''; $('mapEdit').style.display = 'none'; $('mapCap').textContent = 'Workshop (top view)'; $('tab-map').classList.remove('editing'); $('layersCard').style.display = 'none';
    if (!m.racks.length) {
      $('mapTop').innerHTML = topSvg(m);
      $('mapSteps').innerHTML = '<div class="warn">The workshop map is not drawn yet. ' + (isSup() ? 'Tap <b>✏ Edit workshop map</b> below to place the racks.' : 'Ask a supervisor to draw it.') + '</div>';
      $('rackCard').style.display = 'none'; return;
    }
    if (!wayNow) {
      $('mapTop').innerHTML = topSvg(m); $('rackCard').style.display = 'none';
      $('mapSteps').innerHTML = '<button type="button" class="big walk3d" id="roam3d">🕹 Explore the workshop in 3D</button>' +
        '<p class="hint" style="text-align:center">Walk around with W A S D and the mouse (phone: joystick and drag). Look at a box to see what is in it. B points your hand.</p>';
      $('roam3d').onclick = function () { open3d({ map: m, mode: 'roam' }, this); };
      return;
    }
    var p = P[wayNow.sku];
    var boxes = (BY[wayNow.sku] || []).filter(function (l) { return num(l.qty) > 0; });
    boxes.sort(function (a, b) { return num(b.qty) - num(a.qty); });   // fixed order, most pieces first
    var placed = function (x) { return placeOf(x.loc) && rackOn(m, placeOf(x.loc).rack); };
    var withPlace = boxes.filter(placed);
    var l = boxes.filter(function (x) { return x.loc === wayNow.loc && placed(x); })[0] || withPlace[0];
    if (!p) { $('mapSteps').innerHTML = ''; return; }
    var cur = wayNow.loc && boxes.some(function (x) { return x.loc === wayNow.loc; }) ? wayNow.loc : (l && l.loc);
    /* the part sits in several boxes: one button per box, tap it to walk there */
    var picker = boxes.length > 1 ? '<div class="boxpick"><div class="bp-h">📦 In <b>' + boxes.length + ' boxes</b>: tap the one you want</div>' + boxes.map(function (x) {
      var pl2 = placeOf(x.loc), ok = placed(x);
      return '<button type="button" class="bp' + (x.loc === cur ? ' on' : '') + (ok ? '' : ' noplace') + '" data-wayloc="' + esc(x.loc) + '"><b class="mono">' + esc(x.loc) + '</b><span class="bq">' + num(x.qty) + ' pcs</span>' +
        '<small>' + (ok ? 'Rack ' + esc(pl2.rack) + ' · shelf ' + pl2.shelf + ' · box ' + pl2.slot : 'place on the map not set') + '</small></button>';
    }).join('') + '</div>' : '';
    var bindPicker = function () { qsa('#mapSteps [data-wayloc]').forEach(function (b) { b.onclick = function () { wayNow.loc = b.dataset.wayloc; renderMap(); }; }); };
    var chosen = boxes.filter(function (x) { return x.loc === cur; })[0];
    if (chosen && !placed(chosen)) {   // the chosen box has no place yet
      $('mapTop').innerHTML = topSvg(m); $('rackCard').style.display = 'none';
      $('mapSteps').innerHTML = '<div class="steps"><b>' + esc(p.name) + '</b> <span class="mono">' + esc(codeOf(p)) + '</span>' + picker +
        '<div class="warn">Box <b class="mono">' + esc(chosen.loc) + '</b> (' + num(chosen.qty) + ' pcs) has no place on the map yet. ' + (isSup() ? '<button type="button" class="pvbtn" id="wayPlace"><svg class="ic" aria-hidden="true"><use href="#i-pin"/></svg> Set place of ' + esc(chosen.loc) + '</button>' : 'Ask a supervisor to set it (Boxes → Set place).') + '</div></div>';
      if ($('wayPlace')) $('wayPlace').onclick = function () { askPlace(chosen.loc, renderMap); };
      bindPicker(); return;
    }
    if (!l) {
      $('mapTop').innerHTML = topSvg(m); $('rackCard').style.display = 'none';
      $('mapSteps').innerHTML = '<div class="warn"><b>' + esc(p.name) + '</b>: ' + (boxes.length ? 'it is in ' + esc(boxes.map(function (x) { return x.loc + ' (' + num(x.qty) + ')'; }).join(', ')) + ', but the place of ' + (boxes.length > 1 ? 'these boxes' : 'that box') + ' on the map is not set yet. ' + (isSup() ? '<button type="button" class="pvbtn" id="wayPlace"><svg class="ic" aria-hidden="true"><use href="#i-pin"/></svg> Set place of ' + esc(boxes[0].loc) + '</button>' : 'Ask a supervisor to set it (Boxes → Set place).') : 'none in stock right now.') + '</div>';
      if ($('wayPlace')) $('wayPlace').onclick = function () { askPlace(boxes[0].loc, renderMap); };
      return;
    }
    var pl = placeOf(l.loc), r = rackOn(m, pl.rack), mk = rackModelOf(r), path = walkPath(m, frontPoint(r, pl.slot, pl.shelf));
    var col = mkParts(mk).length > 1 ? 'linear-gradient(90deg,' + mkParts(mk).map(function (x, i, a) { return MAP_COLORS[x] + ' ' + (i * 100 / a.length) + '% ' + ((i + 1) * 100 / a.length) + '%'; }).join(',') + ')' : mkCol(mk), lay = layersOf(r)[pl.shelf - 1], kindName = lay ? (lay.t === 'TOTE' ? 'white box' : 'blue bin') : '', kindPlural = lay ? (lay.t === 'TOTE' ? 'white boxes' : 'blue bins') : '';
    $('mapTop').innerHTML = topSvg(m, { hi: r.id, path: path });
    $('rackCard').style.display = ''; $('rackCap').textContent = 'Rack ' + rackNo(r) + ' from the front' + (mkTag(mk) ? ' · ' + mkTag(mk) : '');
    $('mapRack').innerHTML = rackSvg(r, pl, l.loc, rackOcc(r.id, l.loc));
    $('mapSteps').innerHTML = '<div class="steps"><b>' + esc(p.name) + '</b> <span class="mono">' + esc(codeOf(p)) + '</span>' + picker +
      '<ol><li>Start at the green <b>🚪 ENTRANCE</b> and follow the yellow line to <b class="rk" style="background:' + col + '">Rack ' + esc(rackNo(r)) + (mkTag(mk) ? ' · ' + mkTag(mk) : '') + (r.name ? ' · ' + esc(r.name) : '') + '</b>.' + (path ? '' : ' <i>(no free walkway drawn to it on the map)</i>') + '</li>' +
      '<li>Stand in front of the rack and face it.</li>' +
      '<li>Count the shelves from the bottom: <b>' + ordinal(pl.shelf) + ' shelf</b>' + (kindName ? ' (' + kindPlural + ')' : '') + '.</li>' +
      '<li>Count the ' + (kindPlural || 'boxes') + ' from your left: <b>' + ordinal(pl.slot) + ' ' + (kindName || 'box') + '</b>, label <b class="mono">' + esc(l.loc) + '</b>.</li>' +
      '<li>Take <b>' + esc(p.name) + '</b> (' + num(l.qty) + ' in that box). Then use <b>− Take out</b> in the app.</li></ol>' +
      '<div class="btns"><button type="button" class="big" id="wayAgain">▶ Walk again</button><button type="button" class="big go" id="wayOpen">Open the part</button></div>' +
      '<button type="button" class="big walk3d" id="way3d">🎥 Walk there in 3D</button>' +
      '<p class="hint" style="text-align:center">Box moved? <button type="button" class="pvbtn" id="wayMove"><svg class="ic" aria-hidden="true"><use href="#i-pin"/></svg> Change place of ' + esc(l.loc) + '</button></p></div>';
    bindPicker();
    $('wayAgain').onclick = function () { animateWalk(path); };
    $('wayOpen').onclick = function () { openPart(p.sku, l.loc); };
    $('wayMove').onclick = function () { askPlace(l.loc, renderMap); };
    $('way3d').onclick = function () {
      if (!path) return toast('There is no free walkway to this rack on the map yet.', 'bad');
      open3d({ map: m, path: path, rack: r, layers: layersOf(r), shelf: pl.shelf, slot: pl.slot, code: l.loc, partName: p.name, rackLabel: rackNo(r) }, this);
    };
    animateWalk(path);
  }
  $('mapQ').addEventListener('input', function () {
    var v = this.value.trim(); if (!v) { $('mapHits').innerHTML = ''; return; }
    var bx = normLoc_(v);
    if (BOXES[bx]) {   // a box code: go straight to that box
      var rows = inBox(bx);
      if (rows.length === 1) { showWay(rows[0].sku, bx); renderMap(); return; }
      $('mapHits').innerHTML = rows.length ? rows.map(function (l) { var p = P[l.sku];
        return '<button type="button" class="ordrow" data-way="' + esc(p.sku) + '" data-wloc="' + esc(bx) + '"><span class="pc-ph' + (p.photo_id ? '" data-photo="' + esc(p.photo_id) + '"' : ' none"') + '></span><span class="ot"><b>' + esc(p.name) + '</b><small class="mono">' + esc(bx) + ' · ' + esc(codeOf(p)) + ' · ' + num(l.qty) + ' pcs</small></span><span class="oq">🧭</span></button>'; }).join('')
        : '<p class="hint">' + esc(bx) + ' is empty.</p>';
      qsa('#mapHits [data-way]').forEach(function (b) { b.onclick = function () { showWay(b.dataset.way, b.dataset.wloc); renderMap(); }; });
      setTimeout(fillPhotos, 0); return;
    }
    var hits = matchParts(v).filter(function (p) { return stockOf(p.sku).total > 0; }).slice(0, 8);
    $('mapHits').innerHTML = hits.length ? hits.map(function (p) {
      return '<button type="button" class="ordrow" data-way="' + esc(p.sku) + '"><span class="pc-ph' + (p.photo_id ? '" data-photo="' + esc(p.photo_id) + '"' : ' none"') + '></span><span class="ot"><b>' + esc(p.name) + '</b><small class="mono">' + esc(codeOf(p)) + ' · ' + esc(MODEL_TAG[p.model] || p.model) + ' · ' + stockOf(p.sku).total + ' in stock' + (function (n) { return n > 1 ? ' · in ' + n + ' boxes' : ''; })((BY[p.sku] || []).filter(function (l) { return num(l.qty) > 0; }).length) + '</small></span><span class="oq">🧭</span></button>';
    }).join('') : '<p class="hint empty">No part in stock matches. Try another word.</p>';
    qsa('#mapHits [data-way]').forEach(function (b) { b.onclick = function () { showWay(b.dataset.way); renderMap(); }; });
    setTimeout(fillPhotos, 0);
  });

  /* ---- Where a box sits ---- */
  function askPlace(loc, after) {
    var m = mapData(), cur = placeOf(loc) || {}, racks = m.racks.length ? racksSorted(m).map(function (r) { return r.id; }) : RACKS.map(function (r) { return r.loc; });
    var spot = after && after.spot, spotOk = function (r0, i) { return !spot || layerSpot(r0, i) === spot; };
    if (spot) { var onlySp = racks.filter(function (id) { var r0 = rackOn(m, id); return r0 && layersOf(r0).some(function (x, i) { return spotOk(r0, i); }); }); if (onlySp.length) racks = onlySp; else spot = ''; }
    var last = localStorage.getItem('inv.lastRack');   // a new box starts on the rack you used last time
    var rk = cur.rack && racks.indexOf(cur.rack) >= 0 ? cur.rack : (last && racks.indexOf(last) >= 0 ? last : racks[0]);
    var me = normLoc_(loc), was = placeOf(loc);
    var firstFree = function (id) {   // a box without a place starts on the first empty spot (bottom shelf first)
      var r0 = rackOn(m, id); if (!r0) return null; var occ0 = rackOcc(id, me), LL0 = layersOf(r0);
      for (var a1 = 0; a1 < LL0.length; a1++) if (spotOk(r0, a1)) for (var b1 = 1; b1 <= LL0[a1].n; b1++) if (!occ0[(a1 + 1) + '/' + b1]) return { shelf: a1 + 1, slot: b1 };
      return null;
    };
    if (!was) { var ff = firstFree(rk); if (ff) { cur.shelf = ff.shelf; cur.slot = ff.slot; } }
    var draw = function () {
      var r = rackOn(m, rk) || { id: rk, shelves: 6, slots: 8 }, LL = layersOf(r), sh = Math.min(cur.shelf || 1, LL.length), sl = Math.min(cur.slot || 1, LL[sh - 1].n);
      var occ = rackOcc(rk, me), there = occ[sh + '/' + sl];
      var parts = inBox(me).map(function (x) { return P[x.sku].name + ' (' + num(x.qty) + ')'; });
      modal('<h3 class="formtitle">📍 Where is ' + esc(me) + '?' + (spot ? ' <small>(' + SPOTS[spot].icon + ' ' + SPOTS[spot].name.toLowerCase() + 's only)</small>' : '') + '</h3>' + (parts.length ? '<p class="hint" style="margin-top:-4px">' + esc(parts.join(' · ')) + '</p>' : '') +
        '<label class="lbl">Rack</label><div class="rsrow">' + racks.map(function (id) { var rr = rackOn(m, id); return '<button type="button" class="rs' + (id === rk ? ' on' : '') + '" data-prk="' + id + '" style="' + (rr ? 'border-color:' + mkCol(rackModelOf(rr)) : '') + '">' + esc(rackNo(rr) || id) + '</button>'; }).join('') + '</div>' +
        '<p class="hint">Tap the shelf and box in the rack below (shelf 1 is the bottom, boxes counted from the left).</p><div id="placePick">' + rackSvg(r, { shelf: sh, slot: sl }, normLoc_(loc)) + '</div>' +
        '<p class="hint" id="placeTxt">' + esc(placeText({ rack: rk, shelf: sh, slot: sl })) + '</p>' +
        (there ? '<div class="warn">That spot already has <b class="mono">' + esc(there) + '</b>. <b>Swap</b>: ' + esc(there) + (was ? ' goes to ' + esc(placeText(was)) : ' gets no place (set it later)') + '. <b>Mix</b>: both boxes stay in this spot.</div>' : '<p class="hint">Grey boxes already have a box in them. Pick a taken one to swap the two boxes.</p>') +
        '<div class="btns"><button type="button" class="big" data-x="close">' + (after && after.later ? 'Later' : 'Cancel') + '</button>' + (there ? '<button type="button" class="big ok" data-x="stay" id="placeMix">🔀 Mix: both here</button>' : '') + '<button type="button" class="big ok" data-x="stay" id="placeSave">' + (there ? '⇄ Swap and save' : 'Save place') + '</button></div>' +
        (was ? '<p class="hint" style="text-align:center"><button type="button" class="pvbtn" id="placeClear">Remove its place (box taken off the rack)</button></p>' : ''));
      cur.shelf = sh; cur.slot = sl;
      var onRk = document.querySelector('#modalBody .rs.on'); if (onRk) onRk.scrollIntoView({ block: 'nearest', inline: 'center' });
      qsa('#modalBody [data-prk]').forEach(function (b) { b.onclick = function () { rk = b.dataset.prk; if (!was) { var f2 = firstFree(rk); if (f2) { cur.shelf = f2.shelf; cur.slot = f2.slot; } } draw(); }; });
      $('placePick').innerHTML = rackSvg(r, { shelf: sh, slot: sl }, me, occ);
      var svg = document.querySelector('#placePick svg');
      svg.addEventListener('click', function (e) {   // tap a box in the front view
        var pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; var q = pt.matrixTransform(svg.getScreenCTM().inverse());
        var hit = rackHit(r, q.x, q.y); if (!hit) return;
        cur.shelf = hit.shelf; cur.slot = hit.slot; draw();
      });
      var put = function (box, place) {   // queued, so it also works for a box that is not sent yet, or offline
        enqueue('setPlace', { id: uid(), loc: box, place: place }, '📍 ' + box + ' → ' + (place || 'no place'));
        (BOXES[box] || []).forEach(function (l2) { l2.place = place; });
      };
      var save = function (mix) {
        var place = rk + '/' + cur.shelf + '/' + cur.slot, other = mix ? '' : rackOcc(rk, me)[cur.shelf + '/' + cur.slot];
        if (other) put(other, was ? was.rack + '/' + was.shelf + '/' + was.slot : '');
        put(me, place); try { localStorage.setItem('inv.lastRack', rk); } catch (e2) { }
        closeModal(); toast(me + ': ' + placeText({ rack: rk, shelf: cur.shelf, slot: cur.slot }) + (other ? '. ' + other + (was ? ' moved to its old spot.' : ' has no place now.') : ''), 'good');
        renderAll(); if (typeof after === 'function') after();
      };
      $('placeSave').onclick = function () { save(false); };
      if ($('placeMix')) $('placeMix').onclick = function () { save(true); };
      if ($('placeClear')) $('placeClear').onclick = function () { put(me, ''); closeModal(); toast(me + ' has no place on the map now.', 'good'); renderAll(); if (typeof after === 'function') after(); };
    };
    draw();
  }

  /** Layers: everything on the map, grouped, with show/hide (editor only), lock and tap-to-select. */
  function drawLayers() {
    var e = mapEd, m = e.m, rows = [], count = {};
    $('layersCard').style.display = '';
    var row = function (key, it, icon, name, sub, canLock) {
      return '<div class="lyr' + ((e.multi || []).indexOf(key) >= 0 ? ' on' : '') + (e.hidden[key] ? ' off' : '') + '" data-lk="' + key + '">' +
        '<button type="button" class="eye" data-eye="' + key + '" title="Show / hide while editing">' + (e.hidden[key] ? '◌' : '👁') + '</button>' +
        (canLock ? '<button type="button" class="lk' + (it.lock ? ' locked' : '') + '" data-lock="' + key + '" aria-pressed="' + !!it.lock + '" title="' + (it.lock ? 'Locked: tap to unlock' : 'Unlocked: tap to lock so it cannot be moved') + '">' + (it.lock ? '🔒' : '🔓') + '</button>' : '<span class="lk"></span>') +
        '<span class="ic">' + icon + '</span><span class="nm"><b>' + name + '</b>' + (sub ? '<small>' + sub + '</small>' : '') + '</span></div>';
    };
    rows.push('<div class="lgrp">Entrance</div>' + row('door', m.door, '🚪', 'Entrance', '', true));
    var racks = racksSorted(m);
    rows.push('<div class="lgrp">Racks (' + racks.length + ')</div>' + racks.map(function (r) {
      var L = layersOf(r), white = L.filter(function (x) { return x.t === 'TOTE'; }).length;
      return row('r' + r.id, r, '<i class="sw" style="background:' + mkCol(rackModelOf(r)) + '"></i>', r.id + (r.name ? ' · ' + esc(r.name) : ''),
        L.length + ' shelves' + (white ? ' (' + white + ' white)' : '') + (mkTag(rackModelOf(r)) ? ' · ' + mkTag(rackModelOf(r)) : ''), true);
    }).join(''));
    Object.keys(THINGS).forEach(function (k) {
      var list = m.items.map(function (it, n) { return { it: it, n: n }; }).filter(function (x) { return x.it.kind === k; });
      if (!list.length) return;
      count[k] = list.length;
      rows.push('<div class="lgrp">' + THINGS[k].name + ' (' + list.length + ')</div>' + list.map(function (x, idx) {
        return row('i' + x.n, x.it, '<i class="sw" style="background:' + (THINGS[k].fill || '#fff') + '"></i>', (x.it.text || THINGS[k].name + ' ' + (idx + 1)), x.it.w.toFixed(1) + ' × ' + x.it.d.toFixed(1) + ' m' + (x.it.a ? ' · ' + Math.round(x.it.a) + '°' : ''), true);
      }).join(''));
    });
    var sum = [racks.length + ' rack' + (racks.length === 1 ? '' : 's')].concat(Object.keys(count).map(function (k) { return count[k] + ' ' + THINGS[k].name.toLowerCase() + (count[k] > 1 && !/s$/.test(THINGS[k].name) ? 's' : ''); }));
    $('mapLayers').innerHTML = '<p class="lsum">' + esc(sum.join(' · ')) + '</p><div class="lyrs">' + rows.join('') + '</div>';
    qsa('#mapLayers [data-lk]').forEach(function (r) { r.onclick = function (ev) {
      var k = r.dataset.lk;
      if (ev.shiftKey || ev.ctrlKey || ev.metaKey) { var cur = selList(); if (cur.indexOf(k) >= 0) cur.splice(cur.indexOf(k), 1); else cur.push(k); setSel(cur); }
      else setSel([k]);
      drawEditor();
    }; });
    qsa('#mapLayers [data-eye]').forEach(function (b) { b.onclick = function (ev) { ev.stopPropagation(); var k = b.dataset.eye; e.hidden[k] = !e.hidden[k]; if (e.hidden[k] && e.sel === k) e.sel = null; drawEditor(); }; });
    qsa('#mapLayers [data-lock]').forEach(function (b) { b.onclick = function (ev) { ev.stopPropagation(); var o = edItem(b.dataset.lock); if (!o) return; if (o.lock) delete o.lock; else o.lock = true; drawEditor(); }; });
  }
  /** Double-tap an object on the map: type its rack number (racks) or its name (other things) right there. */
  function inlineEdit(k, g) {
    var it = edItem(k), kind = edKind(k); if (!it || kind === 'wall' || kind === 'door') return;
    var host = $('mapTop'), hb = host.getBoundingClientRect(), gb = g.getBoundingClientRect();
    var old = document.getElementById('mapInline'); if (old) old.remove();
    var inp = document.createElement('input'); inp.id = 'mapInline';
    inp.value = kind === 'rack' ? rackNo(it) : (it.text || '');
    inp.placeholder = kind === 'rack' ? 'Rack number' : 'Name on map';
    var w = Math.max(120, gb.width);
    inp.style.cssText = 'position:absolute;z-index:20;left:' + Math.max(0, gb.left - hb.left + host.scrollLeft + gb.width / 2 - w / 2) + 'px;top:' + (gb.top - hb.top + host.scrollTop + gb.height / 2 - 20) + 'px;width:' + w + 'px';
    host.appendChild(inp); inp.focus(); inp.select();
    var done = false;
    var finish = function (keep) {
      if (done) return; done = true;
      if (keep) {
        var v = inp.value.trim();
        if (kind === 'rack') { if (v && v !== it.id) it.num = v; else delete it.num; }
        else it.text = v;
      }
      inp.remove(); mapEd.sel = k; mapEd.multi = [k]; drawEditor();
    };
    inp.onkeydown = function (ev) { ev.stopPropagation(); if (ev.key === 'Enter') finish(true); else if (ev.key === 'Escape') finish(false); };
    inp.onblur = function () { finish(true); };
    inp.onpointerdown = function (ev) { ev.stopPropagation(); };
  }
  /** Buttons floating on the map for the selected object, so nothing needs scrolling. */
  function floatBar() {
    var e = mapEd;
    if (e.multi && e.multi.length > 1) {
      return '<div class="mapfloat">' + '<button type="button" data-fu="-1" title="Undo (Ctrl+Z)"' + (mapEd.hi > 0 ? '' : ' disabled') + '>↶</button><button type="button" data-fu="1" title="Redo (Ctrl+Y)"' + (mapEd.hist && mapEd.hi < mapEd.hist.length - 1 ? '' : ' disabled') + '>↷</button>' + '<b>' + e.multi.length + ' selected</b>' +
        '<button type="button" data-fm="copy" title="Copy them all (Ctrl+C, Ctrl+V)">⧉ Copy</button><button type="button" data-fm="del" title="Remove them all (Delete)"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> </button>' +
        '<span class="fsep">Line up</span><button type="button" data-fm="left" title="Line up left edges">⇤</button><button type="button" data-fm="centre" title="Line up centres (across)">↔</button><button type="button" data-fm="right" title="Line up right edges">⇥</button>' +
        '<button type="button" data-fm="top" title="Line up top edges">⤒</button><button type="button" data-fm="middle" title="Line up middles (up and down)">↕</button><button type="button" data-fm="bottom" title="Line up bottom edges">⤓</button>' +
        '<span class="fsep">Even gaps</span><button type="button" data-fm="evenx" title="Same gap between them, left to right">⟷</button><button type="button" data-fm="eveny" title="Same gap between them, top to bottom">⇅</button>' +
        '<button type="button" data-fm="r90" title="Turn each 90°">↻ 90°</button><button type="button" data-fm="done" title="Done (Esc)">✓</button></div>';
    }
    var it = edItem(e.sel), kind = edKind(e.sel);
    if (!it) return '<div class="mapfloat hint">' + '<button type="button" data-fu="-1" title="Undo (Ctrl+Z)"' + (mapEd.hi > 0 ? '' : ' disabled') + '>↶</button><button type="button" data-fu="1" title="Redo (Ctrl+Y)"' + (mapEd.hist && mapEd.hi < mapEd.hist.length - 1 ? '' : ' disabled') + '>↷</button>' + ' Tap or drag anything on the map. ' + (window.matchMedia('(pointer:fine)').matches ? 'Shift + wheel turns it. Hold Alt while dragging to place it without the magnet. ' : '') + 'Things snap to the floor squares and line up with their neighbours (pink lines). <button type="button" data-fu="help" title="Keyboard shortcuts (?)">⌨ Shortcuts</button></div>';
    var name = kind === 'rack' ? 'Rack ' + esc(rackNo(it)) + (it.name ? ' · ' + esc(it.name) : '') : kind === 'door' ? '🚪 Entrance' : (THINGS[kind] || {}).name;
    return '<div class="mapfloat">' + '<button type="button" data-fu="-1" title="Undo (Ctrl+Z)"' + (mapEd.hi > 0 ? '' : ' disabled') + '>↶</button><button type="button" data-fu="1" title="Redo (Ctrl+Y)"' + (mapEd.hist && mapEd.hi < mapEd.hist.length - 1 ? '' : ' disabled') + '>↷</button>' + '<b>' + name + '</b><span class="ang">' + Math.round(it.a || 0) + '°</span>' +
      '<button type="button" data-fl="rot-15" title="Turn left 15°">↺ 15°</button><button type="button" data-fl="rot15" title="Turn right 15°">↻ 15°</button>' +
      '<button type="button" data-fl="rot-90" title="Turn left 90°">↺ 90°</button><button type="button" data-fl="rot90" title="Turn right 90°">↻ 90°</button>' +
      (kind !== 'door' ? '<button type="button" data-fl="shorter" title="Shorter">− len</button><button type="button" data-fl="longer" title="Longer">+ len</button>' +
        '<button type="button" data-fl="copy" title="Copy (Ctrl+C, Ctrl+V)">⧉ Copy</button><button type="button" data-fl="del" title="Remove (Delete)"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> </button>' : '') +
      '<button type="button" data-fl="snap" class="' + (e.snap !== false ? 'on' : '') + '" title="Snap to the floor squares">🧲 Snap ' + (e.snap !== false ? 'on' : 'off') + '</button>' +
      '<button type="button" data-fl="done" title="Done (Esc)">✓</button></div>';
  }
  /** Editor rows for a rack's shelves, top shelf first like the real rack. */
  function shelvesEditor(r) {
    var L = layersOf(r);
    return '<div class="shelfed"><div class="shelfhead"><b>Shelves</b> (' + L.length + ') · quick: ' +
      '<button type="button" data-ly="preset:tote">All white boxes</button><button type="button" data-ly="preset:bin">All blue bins</button><button type="button" data-ly="preset:mix">Top white, bottom blue</button>' +
      '<button type="button" data-ly="add:0">+ Shelf on top</button><button type="button" data-ly="small:0">+ Small bins on top (8 × 2 stacked)</button></div>' +
      L.map(function (x, i) { return { x: x, i: i }; }).reverse().map(function (o) {
        return '<div class="shelfrow"><span class="snum">Shelf ' + (o.i + 1) + (o.i === 0 ? ' (bottom)' : '') + '</span>' +
          '<select data-ly="t:' + o.i + '">' + shelfKindOptions(L, o.i) + '</select>' +
          '<span class="grp"><button type="button" data-ly="n-:' + o.i + '">−</button><b>' + o.x.n + '</b><button type="button" data-ly="n+:' + o.i + '">+</button></span>' +
          (L.length > 1 ? '<button type="button" data-ly="del:' + o.i + '" title="Remove this shelf">✕</button>' : '') + '</div>';
      }).join('') + '</div>';
  }
  /* ---- Map editor (supervisors): freeform ----
   * Drag to move.  Round handle: rotate (snaps every 5°).  Square handles: length and depth.  Or type the numbers.
   * Add racks, walls, workbenches, machines, pillars, floor areas and text.  The entrance can be moved and turned. */
  var mapEd = null;   // {m, sel, drag}
  $('mapEditOpen').onclick = function () { var dr = mapDraft(); mapEd = { m: JSON.parse(JSON.stringify(dr ? dr.m : mapData())), sel: null, drag: null, fromDraft: !!dr }; renderMap(); };
  function edItem(key) {
    var m = mapEd.m; if (!key) return null;
    if (key === 'door') return m.door;
    if (key[0] === 'r') return rackOn(m, key.slice(1));
    return m.items[Number(key.slice(1))] || null;
  }
  function edKind(key) { return key === 'door' ? 'door' : key && key[0] === 'r' ? 'rack' : key ? (edItem(key) || {}).kind : null; }
  function r2(v, st) { st = st || .05; return Math.round(v / st) * st; }
  /* Snap to the floor squares (0.5 m) and stay inside the room.  Straight objects (0/90/180/270°) line up
   * edge to edge with the tiles; turned ones keep their centre on the grid.  Sizes go in 0.25 m steps. */
  var FLOOR = 0.5;
  function halfBox(o) {   // half width / height of the object's outline as seen from above
    var a = (o.a || 0) * Math.PI / 180, c = Math.abs(Math.cos(a)), sn = Math.abs(Math.sin(a));
    return [c * o.w / 2 + sn * o.d / 2, sn * o.w / 2 + c * o.d / 2];
  }
  function settle(o, m, snap) {
    if (!o) return;
    var right = Math.abs(((o.a || 0) % 90 + 90) % 90) < .01;
    if (snap) {
      o.a = right ? Math.round((o.a || 0) / 90) * 90 % 360 : o.a;
      var h = halfBox(o);
      if (right) { o.x = Math.round((o.x - h[0]) / FLOOR) * FLOOR + h[0]; o.y = Math.round((o.y - h[1]) / FLOOR) * FLOOR + h[1]; }
      else { o.x = Math.round(o.x / (FLOOR / 2)) * (FLOOR / 2); o.y = Math.round(o.y / (FLOOR / 2)) * (FLOOR / 2); }
    }
    var hb = halfBox(o);   // never past the walls
    o.x = Math.min(Math.max(o.x, Math.min(hb[0], m.W / 2)), Math.max(m.W - hb[0], m.W / 2));
    o.y = Math.min(Math.max(o.y, Math.min(hb[1], m.H / 2)), Math.max(m.H - hb[1], m.H / 2));
    o.x = Math.round(o.x * 1000) / 1000; o.y = Math.round(o.y * 1000) / 1000;
  }
  /* Smart guides (like Photoshop): while dragging, an object's left / centre / right and top / middle / bottom
   * magnet to the same lines of nearby objects (within 20 cm), and pink lines show what it lines up with. */
  function boxOf(o) { var h = halfBox(o); return { l: o.x - h[0], c: o.x, r: o.x + h[0], t: o.y - h[1], m: o.y, b: o.y + h[1] }; }
  function alignTo(o, key, e) {
    var others = [], m = e.m, T = .2, hid = e.hidden || {};
    m.racks.forEach(function (r) { if ('r' + r.id !== key && !hid['r' + r.id]) others.push(r); });
    m.items.forEach(function (it, n) { if ('i' + n !== key && !hid['i' + n] && it.kind !== 'label') others.push(it); });
    if (key !== 'door') others.push(m.door);
    var me = boxOf(o), best = { x: null, y: null };
    others.forEach(function (q) {
      var b = boxOf(q);
      ['l', 'c', 'r'].forEach(function (a) { ['l', 'c', 'r'].forEach(function (k) {
        var d = b[k] - me[a]; if (Math.abs(d) < T && (!best.x || Math.abs(d) < Math.abs(best.x.d) - 1e-9)) best.x = { d: d, at: b[k], o: b };
      }); });
      ['t', 'm', 'b'].forEach(function (a) { ['t', 'm', 'b'].forEach(function (k) {
        var d = b[k] - me[a]; if (Math.abs(d) < T && (!best.y || Math.abs(d) < Math.abs(best.y.d) - 1e-9)) best.y = { d: d, at: b[k], o: b };
      }); });
    });
    var guides = [];
    if (best.x) o.x += best.x.d;
    if (best.y) o.y += best.y.d;
    me = boxOf(o);
    if (best.x) guides.push([best.x.at, Math.min(me.t, best.x.o.t) - .3, best.x.at, Math.max(me.b, best.x.o.b) + .3]);
    if (best.y) guides.push([Math.min(me.l, best.y.o.l) - .3, best.y.at, Math.max(me.r, best.y.o.r) + .3, best.y.at]);
    return guides;
  }
  /** Pink measurements from the selected object to its nearest neighbour (or the wall) on each side. */
  function gapsSvg(m, key, hid) {
    var me = null, others = [];
    var add = function (k, o) { if (hid[k]) return; if (k === key) me = boxOf(o); else others.push(boxOf(o)); };
    m.racks.forEach(function (r) { add('r' + r.id, r); });
    m.items.forEach(function (it, n) { if (it.kind !== 'label' && it.kind !== 'area' && it.kind !== 'walkway') add('i' + n, it); });
    add('door', m.door);
    if (!me) return '';
    var S = MS, out = '', fmt = function (v) { return (Math.round(v * 100) / 100).toFixed(2) + ' m'; };
    var line = function (x1, y1, x2, y2, v) {
      if (v < .005) return;
      var mx = (x1 + x2) / 2 * S, my = (y1 + y2) / 2 * S, txt = fmt(v), tw = txt.length * 5.6 + 6;
      out += '<line x1="' + x1 * S + '" y1="' + y1 * S + '" x2="' + x2 * S + '" y2="' + y2 * S + '" stroke="#ff2d8f" stroke-width="1.2"/>' +
        '<rect x="' + (mx - tw / 2) + '" y="' + (my - 7) + '" width="' + tw + '" height="14" rx="3" fill="#ff2d8f"/>' +
        '<text x="' + mx + '" y="' + (my + 3.5) + '" text-anchor="middle" font-size="9.5" font-weight="800" fill="#fff">' + txt + '</text>';
    };
    var ovY = function (b) { return Math.min(me.b, b.b) - Math.max(me.t, b.t) > .01; }, ovX = function (b) { return Math.min(me.r, b.r) - Math.max(me.l, b.l) > .01; };
    var pick = function (list, f) { return list.reduce(function (a, b) { return !a || f(b) < f(a) ? b : a; }, null); };
    var L = pick(others.filter(function (b) { return ovY(b) && b.r <= me.l + .001; }), function (b) { return me.l - b.r; });
    var R = pick(others.filter(function (b) { return ovY(b) && b.l >= me.r - .001; }), function (b) { return b.l - me.r; });
    var U = pick(others.filter(function (b) { return ovX(b) && b.b <= me.t + .001; }), function (b) { return me.t - b.b; });
    var D = pick(others.filter(function (b) { return ovX(b) && b.t >= me.b - .001; }), function (b) { return b.t - me.b; });
    var cy = function (b) { return b ? (Math.max(me.t, b.t) + Math.min(me.b, b.b)) / 2 : me.m; }, cx = function (b) { return b ? (Math.max(me.l, b.l) + Math.min(me.r, b.r)) / 2 : me.c; };
    line(L ? L.r : 0, cy(L), me.l, cy(L), me.l - (L ? L.r : 0));
    line(me.r, cy(R), R ? R.l : m.W, cy(R), (R ? R.l : m.W) - me.r);
    line(cx(U), U ? U.b : 0, cx(U), me.t, me.t - (U ? U.b : 0));
    line(cx(D), me.b, cx(D), D ? D.t : m.H, (D ? D.t : m.H) - me.b);
    return out;
  }
  function settleAll(e) { var sn = e.snap !== false; e.m.racks.forEach(function (r) { settle(r, e.m, sn); }); e.m.items.forEach(function (it) { settle(it, e.m, sn); }); settle(e.m.door, e.m, sn); }
  /* Keyboard in the editor (laptop): Ctrl+C copy, Ctrl+V paste, Ctrl+D duplicate, Delete remove,
   * arrows move 5 cm (Shift: 50 cm), R / Shift+R turn 90°, Esc deselect. */
  var mapClip = null;   // [{kind, item}]
  /** Keys of everything selected (several with Shift+click / box select, or just the one). */
  /** Give a rack on the map another number.  Boxes placed on it follow (their place is re-sent). */
  function renameRack(m, from, to) {
    var r = rackOn(m, from); if (!r || from === to) return;
    var other = rackOn(m, to);   // number already used: the two racks swap numbers
    var moves = [];
    Object.keys(BOXES).forEach(function (k) {
      var pl = placeOf(k); if (!pl) return;
      if (pl.rack === from) moves.push([k, to + '/' + pl.shelf + '/' + pl.slot]);
      else if (other && pl.rack === to) moves.push([k, from + '/' + pl.shelf + '/' + pl.slot]);
    });
    r.id = to; if (other) other.id = from;
    var mf = rackModel[from], mt = rackModel[to];
    if (mf || mt) { if (mf) rackModel[to] = mf; else delete rackModel[to]; if (other && mt) rackModel[from] = mt; else delete rackModel[from]; save('inv.rackModel', rackModel); }
    moves.forEach(function (x) {
      enqueue('setPlace', { id: uid(), loc: x[0], place: x[1] }, '📍 ' + x[0] + ' → ' + x[1]);
      (BOXES[x[0]] || []).forEach(function (l) { l.place = x[1]; });
    });
    return other ? 'swap' : 'move';
  }
  /** Rack numbers list: every rack, its name, and a number you can change (a used number swaps). */
  function rackNumOptions(m, cur) {
    return RACKS.map(function (x) { var o = rackOn(m, x.loc); return '<option value="' + x.loc + '"' + (x.loc === cur ? ' selected' : '') + '>' + x.loc + (o && x.loc !== cur ? ' ⇄ swap' + (o.name ? ' (' + esc(o.name) + ')' : '') : '') + '</option>'; }).join('');
  }
  function rackNumbers(m) {
    var list = racksSorted(m);
    modal('<h3 class="formtitle">🔢 Rack numbers</h3><p class="hint">Type the number you want on each rack (any text, two racks may have the same one). Boxes stay on their rack. Then <b>Save draft</b> and <b>Deploy to live</b>.</p>' +
      '<div class="rnlist">' + list.map(function (r) {
        return '<div class="rnrow"><span class="grow">' + (r.name ? esc(r.name) : '<i>no name</i>') + (r.model ? ' <small>' + esc(MODEL_TAG[r.model] || r.model) + '</small>' : '') + '<br><small>code ' + esc(r.id) + '</small></span><input data-rn="' + esc(r.id) + '" value="' + esc(rackNo(r)) + '" style="width:90px"></div>';
      }).join('') + '</div><div class="btns"><button type="button" class="big ok" data-x="close" id="rnDone">Done</button></div>');
    qsa('#modalBody [data-rn]').forEach(function (inp) { inp.oninput = function () {
      var r = rackOn(m, inp.dataset.rn), v = inp.value.trim(); if (!r) return;
      if (v && v !== r.id) r.num = v; else delete r.num;
      drawEditor();
    }; });
  }
  /** Racks numbered 1..n with no gaps: the highest numbers move into the missing ones. */
  function rackGaps(m) {
    var ids = m.racks.map(function (r) { return r.id; }), n = ids.length, want = [];
    for (var i = 1; i <= n; i++) want.push('R' + ('0' + i).slice(-2));
    var missing = want.filter(function (id) { return ids.indexOf(id) < 0; });
    var extra = ids.filter(function (id) { return want.indexOf(id) < 0; }).sort(function (a, b) { return Number(b.slice(1)) - Number(a.slice(1)); });
    return { missing: missing.sort(), extra: extra.reverse() };
  }
  function selList(e) { e = e || mapEd; return e.multi && e.multi.length > 1 ? e.multi.slice() : (e.sel ? [e.sel] : []); }
  function setSel(keys) { keys = keys.filter(function (k, i) { return k && keys.indexOf(k) === i; }); mapEd.multi = keys; mapEd.sel = keys.length ? keys[keys.length - 1] : null; }
  function copyList(keys) { return keys.filter(function (k) { return k !== 'door' && edItem(k); }).map(function (k) { return { kind: edKind(k), item: JSON.parse(JSON.stringify(edItem(k))) }; }); }
  /** Paste copies of several objects with the same layout, just below them (above if there is no room). */
  function edPaste(list) {
    if (!Array.isArray(list)) list = [list];
    if (!list.length) return;
    var m = mapEd.m, bx = list.map(function (c) { return boxOf(c.item); });
    var top = Math.min.apply(null, bx.map(function (b) { return b.t; })), bot = Math.max.apply(null, bx.map(function (b) { return b.b; }));
    var dy = (bot - top) + .5; if (bot + dy > m.H) dy = -dy; if (top + dy < 0) dy = .5;
    var keys = [], free = RACKS.map(function (x) { return x.loc; }).filter(function (id) { return !rackOn(m, id) && !rackIdsInUse()[id]; }), out = [];
    list.forEach(function (cl) {
      var c = JSON.parse(JSON.stringify(cl.item)); c.y += dy; delete c.lock;
      if (cl.kind === 'rack') { if (!free.length) { toast('All 40 rack numbers are on the map', 'bad'); return; } c.id = free.shift(); m.racks.push(c); keys.push('r' + c.id); }
      else { m.items.push(c); keys.push('i' + (m.items.length - 1)); }
      settle(c, m, false); out.push({ kind: cl.kind, item: JSON.parse(JSON.stringify(c)) });
    });
    mapClip = out;   // pasting again goes one step further
    setSel(keys); drawEditor();
    if (keys.length > 1) toast('Pasted ' + keys.length + ' objects. They are selected: drag them into place.', 'good');
  }
  /** Undo / redo: step back and forward through the remembered versions of the map (up to 100). */
  function edHistory(step) {
    var e = mapEd; if (!e || !e.hist) return;
    var to = e.hi + step; if (to < 0 || to >= e.hist.length) { toast(step < 0 ? 'Nothing more to undo' : 'Nothing to redo', 'bad'); return; }
    e.hi = to; e.m = JSON.parse(e.hist[to]);
    setSel(selList(e).filter(function (k) { return edItem(k); }));
    drawEditor();
  }
  function shortcutHelp() {
    var rows = [['Ctrl+Z', 'Undo'], ['Ctrl+Y  /  Ctrl+Shift+Z', 'Redo'], ['Ctrl+S', 'Save the map'], ['Ctrl+A', 'Select everything'], ['Shift+click  /  Ctrl+click', 'Add to or remove from the selection'],
      ['Drag on empty floor', 'Select everything inside the box'], ['Ctrl+C  /  Ctrl+V', 'Copy / paste (keeps the layout)'], ['Ctrl+D', 'Duplicate'], ['Delete  /  Backspace', 'Remove'],
      ['Arrow keys', 'Move one floor square (Shift: 1 m)'], ['R  /  Shift+R', 'Turn 90° right / left'], ['Shift + mouse wheel', 'Turn 5° at a time'], ['Alt while dragging', 'Move without the magnet'], ['Esc', 'Deselect'], ['?', 'This list']];
    modal('<h3 class="formtitle">⌨ Map editor shortcuts</h3><table class="keys">' + rows.map(function (r) { return '<tr><td><kbd>' + esc(r[0]) + '</kbd></td><td>' + esc(r[1]) + '</td></tr>'; }).join('') + '</table>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Close</button></div>');
  }
  function removeKeys(keys) {
    var m = mapEd.m, rk = {}, idx = [];
    keys.forEach(function (k) { if (k === 'door') return; if (k[0] === 'r') rk[k.slice(1)] = 1; else idx.push(Number(k.slice(1))); });
    m.racks = m.racks.filter(function (r) { return !rk[r.id]; });
    idx.sort(function (a, b) { return b - a; }).forEach(function (i) { m.items.splice(i, 1); });
    setSel([]);
  }
  /** Line up / space evenly the selected objects (by their outline seen from above). */
  function arrange(kind) {
    var m = mapEd.m, objs = selList().filter(function (k) { return k !== 'door'; }).map(function (k) { return edItem(k); }).filter(function (o) { return o && !o.lock; });
    if (objs.length < 2) return;
    var B = objs.map(boxOf), mn = function (f) { return Math.min.apply(null, B.map(f)); }, mx = function (f) { return Math.max.apply(null, B.map(f)); };
    if (kind === 'left') { var v = mn(function (b) { return b.l; }); objs.forEach(function (o, i) { o.x += v - B[i].l; }); }
    if (kind === 'right') { var v2 = mx(function (b) { return b.r; }); objs.forEach(function (o, i) { o.x += v2 - B[i].r; }); }
    if (kind === 'centre') { var v3 = (mn(function (b) { return b.l; }) + mx(function (b) { return b.r; })) / 2; objs.forEach(function (o) { o.x = v3; }); }
    if (kind === 'top') { var v4 = mn(function (b) { return b.t; }); objs.forEach(function (o, i) { o.y += v4 - B[i].t; }); }
    if (kind === 'bottom') { var v5 = mx(function (b) { return b.b; }); objs.forEach(function (o, i) { o.y += v5 - B[i].b; }); }
    if (kind === 'middle') { var v6 = (mn(function (b) { return b.t; }) + mx(function (b) { return b.b; })) / 2; objs.forEach(function (o) { o.y = v6; }); }
    if (kind === 'evenx' || kind === 'eveny') {
      var X = kind === 'evenx', ord = objs.map(function (o, i) { return { o: o, b: B[i] }; }).sort(function (a, b) { return X ? a.b.l - b.b.l : a.b.t - b.b.t; });
      var size = function (q) { return X ? q.b.r - q.b.l : q.b.b - q.b.t; }, first = ord[0].b, last = ord[ord.length - 1].b;
      var span = X ? last.r - first.l : last.b - first.t, total = ord.reduce(function (a, q) { return a + size(q); }, 0), gap = (span - total) / (ord.length - 1), pos = X ? first.l : first.t;
      ord.forEach(function (q) { if (X) q.o.x += pos - q.b.l; else q.o.y += pos - q.b.t; pos += size(q) + gap; });
    }
    objs.forEach(function (o) { o.x = Math.round(o.x * 1000) / 1000; o.y = Math.round(o.y * 1000) / 1000; settle(o, m, false); });
    drawEditor();
  }
  document.addEventListener('keydown', function (ev) {
    if (!mapEd || current !== 'map' || !$('modal').classList.contains('hidden')) return;
    var tg = ev.target.tagName; if (tg === 'INPUT' || tg === 'SELECT' || tg === 'TEXTAREA') return;
    var keys = selList(), ctrl = ev.ctrlKey || ev.metaKey, k = ev.key.toLowerCase(), m = mapEd.m, sn = mapEd.snap !== false;
    if (ctrl && k === 'z') { edHistory(ev.shiftKey ? 1 : -1); ev.preventDefault(); return; }
    if (ctrl && k === 'y') { edHistory(1); ev.preventDefault(); return; }
    if (ctrl && k === 's') { ev.preventDefault(); if ($('mapEdSave')) $('mapEdSave').click(); return; }   // Save draft
    if (ev.key === '?') { shortcutHelp(); ev.preventDefault(); return; }
    if (ctrl && k === 'a') { setSel(m.racks.map(function (r) { return 'r' + r.id; }).concat(m.items.map(function (x, n) { return 'i' + n; }))); drawEditor(); ev.preventDefault(); return; }
    if (ctrl && k === 'c' && keys.length) { mapClip = copyList(keys); if (mapClip.length) toast('Copied ' + mapClip.length + ' object' + (mapClip.length > 1 ? 's' : '') + '. Ctrl+V to paste.', 'good'); ev.preventDefault(); return; }
    if (ctrl && k === 'v' && mapClip && mapClip.length) { edPaste(mapClip); ev.preventDefault(); return; }
    if (ctrl && k === 'd' && keys.length) { edPaste(copyList(keys)); ev.preventDefault(); return; }
    if (!keys.length) return;
    if (ev.key === 'Delete' || ev.key === 'Backspace') { removeKeys(keys); drawEditor(); ev.preventDefault(); return; }
    var step = sn ? (ev.shiftKey ? 1 : FLOOR) : (ev.shiftKey ? .5 : .05), mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
    if (mv) { keys.forEach(function (q) { var o = edItem(q); if (!o || o.lock) return; o.x = r2(o.x + mv[0]); o.y = r2(o.y + mv[1]); settle(o, m, keys.length === 1 && sn); }); drawEditor(); ev.preventDefault(); return; }
    if (k === 'r' && !ctrl) { keys.forEach(function (q) { var o = edItem(q); if (!o || o.lock) return; o.a = (((o.a || 0) + (ev.shiftKey ? -90 : 90)) % 360 + 360) % 360; settle(o, m, sn); }); drawEditor(); ev.preventDefault(); return; }
    if (ev.key === 'Escape') { setSel([]); drawEditor(); }
  });
  function edRedraw() { var g = document.querySelector('#mapTop #mapContent'); if (g) g.innerHTML = topInner(mapEd.m, { sel: mapEd.sel, multi: mapEd.multi, edit: true, hidden: mapEd.hidden, guides: mapEd.guides, box: mapEd.box }); }
  function drawEditor() {
    var e = mapEd, m = e.m;
    $('tab-map').classList.add('editing');
    e.hidden = e.hidden || {}; if (e.snap === undefined) e.snap = true;
    if (!e.settled) { settleAll(e); e.settled = true; }   // tidy once when the editor opens; after that, every change settles itself
    var snapNow = JSON.stringify(m);
    if (!e.hist) { e.hist = [snapNow]; e.hi = 0; }
    else if (snapNow !== e.hist[e.hi]) { e.hist = e.hist.slice(0, e.hi + 1); e.hist.push(snapNow); if (e.hist.length > 101) e.hist.shift(); e.hi = e.hist.length - 1; }
    if (!e.multi || e.multi.indexOf(e.sel) < 0) e.multi = e.sel ? [e.sel] : [];
    $('mapTop').innerHTML = topSvg(m, { sel: e.sel, multi: e.multi, edit: true, hidden: e.hidden }) + floatBar();
    drawLayers();
    var svg = document.querySelector('#mapTop svg'); svg.style.touchAction = 'none';
    var free = RACKS.map(function (x) { return x.loc; }).filter(function (id) { return !rackOn(m, id) && !rackIdsInUse()[id]; });
    var many = e.multi.length > 1, key = many ? null : e.sel, it = edItem(key), kind = edKind(key);
    var num2 = function (f, v, step, unit) { return '<label class="grp">' + f + ' <input type="number" step="' + step + '" data-num="' + f + '" value="' + (Math.round(v * 100) / 100) + '" style="width:72px">' + unit + '</label>&nbsp; '; };
    $('mapEdit').style.display = '';
    var gaps = rackGaps(m);
    $('mapEdit').innerHTML = (gaps.missing.length ? '<div class="warn">Rack numbers have gaps: ' + esc(gaps.missing.join(', ')) + ' missing, ' + esc(gaps.extra.join(', ')) + ' above R' + ('0' + m.racks.length).slice(-2) + '. <button type="button" id="fixRackNums">🔢 Number them 1–' + m.racks.length + '</button></div>' : '') +
      '<div class="tools"><button type="button" id="rackNums">🔢 Rack numbers</button></div><div class="tools"><b>Add:</b> <button type="button" data-add="rack">▭ Rack' + (free.length ? ' (' + free[0] + ')' : '') + '</button><button type="button" data-add="wallbins">▦ Wall bins (3×7)</button><button type="button" data-add="drawers">🗄 Drawer cabinet</button>' +
      Object.keys(THINGS).map(function (k) { return '<button type="button" data-add="' + k + '">' + THINGS[k].name + '</button>'; }).join('') + '</div>' +
      '<div class="tools"><span class="grp">Room ' + num2('Width', m.W, .5, 'm') + num2('Depth', m.H, .5, 'm') + '</span></div>' +
      '<p class="hint">On a laptop: <b>Ctrl+Z</b> undo, <b>Ctrl+Y</b> redo, <b>Ctrl+S</b> save, <b>Ctrl+A</b> select all, <b>Shift+click</b> select several, <b>Ctrl+C / Ctrl+V</b> copy and paste, <b>Delete</b> remove, <b>arrows</b> move, <b>R</b> turn 90°, <b>?</b> all shortcuts.</p>' +
      '<p class="hint"><b>Double-tap</b> a rack to type its number on the spot (or another object to name it). Drag things to move them. Tap one to select it: the <b>round</b> handle turns it, the <b>square</b> handles change length and depth. The white edge of a rack is its front, where people stand. The arrow of the entrance points into the room.</p>' +
      (it ? '<div class="rkpanel"><b>' + (kind === 'rack' ? 'Rack ' + esc(rackNo(it)) : kind === 'door' ? '🚪 Entrance' : (THINGS[kind] || {}).name) + '</b>' +
        (kind === 'rack' ? '<label class="grp">Rack number <input data-f="num" value="' + esc(rackNo(it)) + '" style="width:80px"></label>' +
          '<label class="grp">Name <input data-f="name" value="' + esc(it.name || '') + '" placeholder="e.g. Brake parts" style="width:140px"></label>' +
          '<select data-f="model">' + RACK_MODELS.map(function (x) { return '<option value="' + x[0] + '"' + ((it.model || '') === x[0] ? ' selected' : '') + '>' + x[1] + '</option>'; }).join('') + '</select>' : '') +
        (kind !== 'wall' && kind !== 'door' ? '<label class="grp">' + (kind === 'label' ? 'Text' : 'Name on map') + ' <input data-f="text" value="' + esc(it.text || '') + '" placeholder="' + (kind === 'area' ? 'e.g. Scooter parking' : kind === 'label' ? 'e.g. Office' : esc((THINGS[kind] || {}).short || (THINGS[kind] || {}).name || '')) + '" style="width:150px"></label>' : '') +
        (kind !== 'door' ? num2('Length', it.w, .05, 'm') + num2('Depth ', it.d, .05, 'm') : num2('Length', it.w, .05, 'm')) +
        num2('Angle', it.a || 0, 5, '°') + '<button type="button" data-rot="-90">↺ 90°</button><button type="button" data-rot="90">↻ 90°</button>' +
        (kind === 'rack' ? shelvesEditor(it) : '') +
        (kind !== 'door' ? '<button type="button" data-act="dup">⧉ Copy</button><button type="button" data-act="del"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Remove</button>' : '') +
        '<button type="button" data-act="done">✓ Done</button></div>' : '<p class="hint">' + (many ? e.multi.length + ' objects selected. Use the bar on the map to copy, remove, line up or space them evenly; drag one to move them all.' : 'Tap something on the map to change it. Shift+click or drag a box on the floor to select several; Ctrl+A selects everything.') + '</p>') +
      '<div class="draftbar">' + (mapDraft() ? '📝 <b>Draft</b> saved ' + esc(mapDraft().at) + (mapDraft().by ? ' by ' + esc(mapDraft().by) : '') + '. Mechanics still see the live map.' : '📝 Not saved yet. <b>Save draft</b> keeps your work without changing what mechanics see.') + '</div>' +
      '<div class="btns three"><button type="button" class="big" id="mapEdCancel">Close</button><button type="button" class="big ok" id="mapEdSave"><svg class="ic" aria-hidden="true"><use href="#i-save"/></svg> Save draft</button><button type="button" class="big go" id="mapEdDeploy">🚀 Deploy to live</button></div>' +
      (mapDraft() ? '<p class="hint" style="text-align:center"><button type="button" class="pvbtn" id="mapEdDiscard"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Discard the draft (go back to the live map)</button></p>' : '');

    var pt = function (ev) { var q = svg.createSVGPoint(); q.x = ev.clientX; q.y = ev.clientY; var r = q.matrixTransform(svg.getScreenCTM().inverse()); return [r.x / MS, r.y / MS]; };
    var keepIn = function (o) { o.x = Math.max(0, Math.min(m.W, o.x)); o.y = Math.max(0, Math.min(m.H, o.y)); };
    svg.onpointerdown = function (ev) {
      var h = ev.target.closest('[data-h]'), g = ev.target.closest('[data-it]'), add = ev.shiftKey || ev.ctrlKey || ev.metaKey;
      if (!g) {   // empty floor: drag a box to select what is inside it
        ev.preventDefault();
        e.drag = { mode: 'box', start: pt(ev), moved: false, add: add };
        try { svg.setPointerCapture(ev.pointerId); } catch (er) {}
        return;
      }
      var k = g.dataset.it, o = edItem(k); if (!o) return;
      ev.preventDefault();
      var now = Date.now(), dbl = !h && !add && e.lastTap && e.lastTap.k === k && now - e.lastTap.t < 450;
      e.lastTap = { k: k, t: now };
      if (dbl) { e.drag = null; e.lastTap = null; inlineEdit(k, g); return; }
      if (add && !h) {   // Shift / Ctrl + click: add to or remove from the selection
        var cur = selList(); if (cur.indexOf(k) >= 0) cur.splice(cur.indexOf(k), 1); else cur.push(k);
        setSel(cur); drawEditor(); return;
      }
      if (e.multi.length > 1 && e.multi.indexOf(k) >= 0 && !h) {   // drag the whole selection
        var origs = {}; e.multi.forEach(function (q) { var oo = edItem(q); if (oo) origs[q] = JSON.parse(JSON.stringify(oo)); });
        e.drag = { mode: 'group', key: k, start: pt(ev), orig: origs[k], origs: origs, moved: false };
        try { svg.setPointerCapture(ev.pointerId); } catch (er) {}
        return;
      }
      if (k !== e.sel) e.multi = [k];
      var changed = k !== e.sel; if (changed && !h) { e.sel = k; edRedraw(); }
      if (o.lock) { e.drag = null; if (changed) drawEditor(); else toast('Locked. Unlock it in Layers to move it.', 'bad'); return; }
      e.drag = { mode: h ? h.dataset.h : 'move', key: k, start: pt(ev), orig: JSON.parse(JSON.stringify(o)), moved: false, changed: changed };
      try { svg.setPointerCapture(ev.pointerId); } catch (er) {}
    };
    svg.onpointermove = function (ev) {
      var dr = e.drag; if (!dr) return;
      var p0 = pt(ev);
      if (!dr.moved && Math.hypot(p0[0] - dr.start[0], p0[1] - dr.start[1]) < .02) return;   // a tap, not a drag yet
      dr.moved = true;
      if (dr.mode === 'box') { e.box = [dr.start[0], dr.start[1], p0[0], p0[1]]; edRedraw(); return; }
      if (dr.mode === 'group') {   // the grabbed one snaps and lines up; the others keep their place next to it
        var lead = edItem(dr.key), lo = dr.orig;
        lead.x = lo.x + p0[0] - dr.start[0]; lead.y = lo.y + p0[1] - dr.start[1];
        settle(lead, m, e.snap !== false);
        e.guides = ev.altKey ? [] : alignTo(lead, dr.key, e);
        var ddx = lead.x - lo.x, ddy = lead.y - lo.y;
        Object.keys(dr.origs).forEach(function (q) { var oo = edItem(q), og = dr.origs[q]; if (!oo || oo.lock) return; oo.x = og.x + ddx; oo.y = og.y + ddy; settle(oo, m, false); });
        edRedraw(); return;
      }
      var o = edItem(dr.key), or = dr.orig;
      if (dr.mode === 'move') {
        o.x = or.x + p0[0] - dr.start[0]; o.y = or.y + p0[1] - dr.start[1];
        settle(o, m, e.snap !== false);
        e.guides = ev.altKey ? [] : alignTo(o, dr.key, e);   // hold Alt to place without the magnet
        settle(o, m, false);
      }
      else if (dr.mode === 'rot') { var ang = Math.atan2(p0[1] - or.y, p0[0] - or.x) * 180 / Math.PI + 90, a90 = Math.round(ang / 90) * 90;
        if (e.snap !== false && Math.abs(ang - a90) < 4) ang = a90;
        o.a = ((Math.round(ang / 5) * 5) % 360 + 360) % 360; }
      else if (dr.mode === 'len') { var lx = toLocal(or, p0[0], p0[1])[0], nw = Math.max(.25, r2(lx + or.w / 2, e.snap !== false ? .25 : .05)), sh = toWorld({ x: 0, y: 0, a: or.a }, (nw - or.w) / 2, 0); o.w = nw; o.x = or.x + sh[0]; o.y = or.y + sh[1]; }
      else if (dr.mode === 'dep') { var ly = toLocal(or, p0[0], p0[1])[1], nd = Math.max(.1, r2(or.d / 2 - ly, e.snap !== false ? .25 : .05)), sh2 = toWorld({ x: 0, y: 0, a: or.a }, 0, -(nd - or.d) / 2); o.d = nd; o.x = or.x + sh2[0]; o.y = or.y + sh2[1]; }
      if (dr.mode !== 'move') settle(o, m, false);   // keep inside the room while resizing / turning (snap on release)
      edRedraw();
    };
    svg.onpointerup = svg.onpointercancel = function () {
      var dr = e.drag; e.guides = null; if (!dr) return; e.drag = null;
      if (dr.mode === 'box') {
        var bx = e.box; e.box = null;
        if (!dr.moved) { if (!dr.add) setSel([]); drawEditor(); return; }
        var x1 = Math.min(bx[0], bx[2]), x2 = Math.max(bx[0], bx[2]), y1 = Math.min(bx[1], bx[3]), y2 = Math.max(bx[1], bx[3]), got = dr.add ? selList() : [];
        var hit = function (k, o) { if (e.hidden[k]) return; var b = boxOf(o); if (b.r >= x1 && b.l <= x2 && b.b >= y1 && b.t <= y2 && got.indexOf(k) < 0) got.push(k); };
        m.racks.forEach(function (r) { hit('r' + r.id, r); }); m.items.forEach(function (it2, n) { hit('i' + n, it2); });
        setSel(got); drawEditor(); return;
      }
      if (dr.mode === 'group') { drawEditor(); return; }
      if (dr.moved && dr.mode !== 'move') settle(edItem(dr.key), m, e.snap !== false);
      if (dr.moved || dr.changed) drawEditor();
    };
    // laptop: Shift + mouse wheel turns the selected object (5° a notch)
    svg.onwheel = function (ev) {
      var o = edItem(e.sel); if (!o || !ev.shiftKey) return;
      ev.preventDefault(); o.a = (((o.a || 0) + (ev.deltaY > 0 || ev.deltaX > 0 ? 5 : -5)) % 360 + 360) % 360; edRedraw();
      clearTimeout(e.wheelT); e.wheelT = setTimeout(drawEditor, 400);
    };

    qsa('#mapEdit [data-add]').forEach(function (b) { b.onclick = function () {
      var k = b.dataset.add, cx = r2(m.W / 2, .5), cy = r2(m.H / 2, .5);
      if (k === 'drawers') {   // a drawer cabinet = a small rack; each drawer is a blue bin (rows bottom first)
        if (!free.length) return toast('All 40 rack numbers are on the map', 'bad');
        var CAB = {
          orange: { name: 'Orange drawers', w: .5, rows: [[3, 'M'], [3, 'M'], [3, 'M'], [3, 'S'], [3, 'S'], [3, 'S']], txt: '18 drawers · 6 rows of 3' },
          black: { name: 'Black drawers', w: .6, rows: [[3], [3], [6, 'S'], [6, 'S'], [6, 'S'], [6, 'S'], [6, 'S']], txt: '36 drawers · 2 rows of 3 big, 5 rows of 6 small' },
          blue: { name: 'Blue drawers', w: .6, rows: [[5, 'S'], [5, 'S'], [5, 'S'], [5, 'S'], [5, 'S'], [5, 'S'], [5, 'S'], [5, 'S'], [5, 'S']], txt: '45 drawers · 9 rows of 5' } };
        modal('<h3 class="formtitle">🗄 Add a drawer cabinet</h3><p class="hint">Each drawer becomes a blue bin place. Drag it to where it stands, then give it a number in 🔢 Rack numbers.</p><div class="cabpick">' +
          Object.keys(CAB).map(function (c) { return '<button type="button" class="cab cab-' + c + '" data-cab="' + c + '"><b>' + CAB[c].name + '</b><small>' + CAB[c].txt + '</small></button>'; }).join('') +
          '</div><div class="btns"><button type="button" class="big" data-x="close">Cancel</button></div>');
        qsa('#modalBody [data-cab]').forEach(function (cb) { cb.onclick = function () {
          var C = CAB[cb.dataset.cab], id = free[0], n = m.racks.filter(function (x) { return String(x.name || '').indexOf(C.name) === 0; }).length + 1;
          var dc = { id: id, x: cx, y: cy, w: C.w, d: .35, a: 0, model: '', name: C.name + ' ' + n };
          setLayers(dc, C.rows.map(function (r) { var L = { t: 'BIN', n: r[0] }; if (r[1]) L.size = r[1]; return L; }));
          m.racks.push(dc); e.sel = 'r' + id; closeModal(); settle(edItem(e.sel), m, e.snap !== false); drawEditor();
          toast(dc.name + ' added. Drag it into place, then Save draft and Deploy.', 'good');
        }; });
        return;
      }
      if (k === 'wallbins') {   // small bins hanging on a wall: a thin rack, 3 layers of 7 bins, change it like any rack
        if (!free.length) return toast('All 40 rack numbers are on the map', 'bad');
        var wb = { id: free[0], x: cx, y: cy, w: 1.4, d: .25, a: 0, model: '', name: 'Wall bins' }; setLayers(wb, [{ t: 'BIN', n: 7 }, { t: 'BIN', n: 7 }, { t: 'BIN', n: 7 }]); m.racks.push(wb); e.sel = 'r' + free[0];
      } else if (k === 'rack') {
        if (!free.length) return toast('All 40 rack numbers are on the map', 'bad');
        var nr = { id: free[0], x: cx, y: cy, w: 2, d: .5, a: 0, model: rackModel[free[0]] || '' }; setLayers(nr, [{ t: 'BIN', n: 6 }, { t: 'BIN', n: 6 }, { t: 'BIN', n: 6 }, { t: 'BIN', n: 6 }, { t: 'TOTE', n: 4 }, { t: 'TOTE', n: 4 }, { t: 'TOTE', n: 4 }]); m.racks.push(nr); e.sel = 'r' + free[0];
      } else {
        var T = THINGS[k]; m.items.push({ kind: k, x: cx, y: cy, w: T.w, d: T.d, a: 0, text: k === 'label' ? 'Text' : '' }); e.sel = 'i' + (m.items.length - 1);
      }
      settle(edItem(e.sel), m, e.snap !== false); drawEditor();
    }; });
    qsa('#mapEdit [data-num]').forEach(function (inp) { inp.onchange = function () {
      var f = inp.dataset.num.trim(), v = Number(inp.value); if (!isFinite(v)) return;
      if (f === 'Width') { m.W = Math.max(3, Math.min(40, v)); m.w = Math.max(6, Math.round(m.W * 2)); }
      else if (f === 'Depth' && !it) { m.H = Math.max(3, Math.min(40, v)); m.h = Math.max(6, Math.round(m.H * 2)); }
      else if (it && f === 'Length') it.w = Math.max(.1, v);
      else if (it && f === 'Depth') it.d = Math.max(.1, v);
      else if (it && f === 'Angle') it.a = ((v % 360) + 360) % 360;
      if (it) settle(it, m, e.snap !== false);
      drawEditor();
    }; });
    // the room "Depth" and the object "Depth " share a word: the room inputs are the first two
    var roomInputs = qsa('#mapEdit .tools [data-num]');
    roomInputs.forEach(function (inp) { inp.onchange = function () {
      var v = Number(inp.value); if (!isFinite(v)) return;
      if (inp.dataset.num === 'Width') { m.W = Math.max(3, Math.min(40, v)); m.w = Math.max(6, Math.round(m.W * 2)); }
      else { m.H = Math.max(3, Math.min(40, v)); m.h = Math.max(6, Math.round(m.H * 2)); }
      drawEditor();
    }; });
    qsa('#mapTop [data-fu]').forEach(function (b) { b.onclick = function (ev) { ev.stopPropagation(); if (b.dataset.fu === 'help') shortcutHelp(); else edHistory(Number(b.dataset.fu)); }; });
    qsa('#mapTop [data-fm]').forEach(function (b) { b.onclick = function (ev) {
      ev.stopPropagation(); var a = b.dataset.fm, keys = selList();
      if (a === 'copy') { edPaste(copyList(keys)); return; }
      if (a === 'del') { removeKeys(keys); drawEditor(); return; }
      if (a === 'done') { setSel([]); drawEditor(); return; }
      if (a === 'r90') { keys.forEach(function (q) { var o = edItem(q); if (o && !o.lock) { o.a = (((o.a || 0) + 90) % 360 + 360) % 360; settle(o, m, e.snap !== false); } }); drawEditor(); return; }
      arrange(a);
    }; });
    qsa('#mapTop [data-fl]').forEach(function (b) { b.onclick = function (ev) {
      ev.stopPropagation(); var a = b.dataset.fl, o = edItem(e.sel), k2 = edKind(e.sel);
      if (!o) return;
      if (a.indexOf('rot') === 0) o.a = (((o.a || 0) + Number(a.slice(3))) % 360 + 360) % 360;
      else if (a === 'copy' && k2 !== 'door') { edPaste(copyList([e.sel])); return; }
      else if (a === 'del' && k2 !== 'door') { removeKeys([e.sel]); }
      else if (a === 'longer' || a === 'shorter') { var nw = Math.max(.25, r2(o.w + (a === 'longer' ? .5 : -.5), .25)); o.w = nw; }
      else if (a === 'snap') e.snap = e.snap === false;
      else if (a === 'done') setSel([]);
      settle(o, m, e.snap !== false); drawEditor();
    }; });
    qsa('#mapEdit [data-rot]').forEach(function (b) { b.onclick = function () { it.a = (((it.a || 0) + Number(b.dataset.rot)) % 360 + 360) % 360; settle(it, m, e.snap !== false); drawEditor(); }; });
    if (kind === 'rack') {
      var L = layersOf(it).map(function (x) { return { t: x.t, n: x.n }; });
      qsa('#mapEdit [data-ly]').forEach(function (b) { b[b.tagName === 'SELECT' ? 'onchange' : 'onclick'] = function () {
        var a = b.dataset.ly.split(':'), i = Number(a[1]);
        if (a[0] === 't') setShelfKind(L[i], b.value);
        else if (a[0] === 'n-') L[i].n = Math.max(1, L[i].n - 1);
        else if (a[0] === 'n+') L[i].n = Math.min(30, L[i].n + 1);
        else if (a[0] === 'del') { if (L.length > 1) L.splice(i, 1); }
        else if (a[0] === 'small') { L.push({ t: 'BIN', n: 16, top: true }); toast('16 small bins added on top, 8 wide and stacked 2 high. Use − / + to change how many.', 'good'); }   // small bins stacked 2 high
        else if (a[0] === 'add') L.push({ t: L.length ? L[L.length - 1].t : 'BIN', n: L.length ? L[L.length - 1].n : 6 });
        else if (a[0] === 'preset') {
          var n = L.length;
          if (a[1] === 'tote') L = L.map(function () { return { t: 'TOTE', n: 4 }; });
          else if (a[1] === 'bin') L = L.map(function () { return { t: 'BIN', n: 6 }; });
          else { var top = Math.min(3, Math.max(1, n - 1)); L = L.map(function (x, k) { return k >= n - top ? { t: 'TOTE', n: 4 } : { t: 'BIN', n: 6 }; }); }
        }
        setLayers(it, L); drawEditor();
      }; });
    }
    $('rackNums').onclick = function () { rackNumbers(m); };
    if ($('fixRackNums')) $('fixRackNums').onclick = function () {
      var g = rackGaps(m), done = [];
      g.extra.forEach(function (id, i) { if (g.missing[i]) { renameRack(m, id, g.missing[i]); done.push(id + ' → ' + g.missing[i]); } });
      drawEditor(); toast('Renumbered: ' + done.join(', ') + '. Save, then Deploy to live.', 'good');
    };
    qsa('#mapEdit [data-f]').forEach(function (inp) {
      inp[inp.tagName === 'SELECT' ? 'onchange' : 'oninput'] = function () {
        var f = inp.dataset.f;
        if (f === 'id') { var was = it.id, how = renameRack(m, was, inp.value); e.sel = 'r' + it.id; toast(how === 'swap' ? was + ' ⇄ ' + it.id + ' swapped' : was + ' is now ' + it.id, 'good'); drawEditor(); return; }
        if (f === 'num') { var v = inp.value.trim(); if (v && v !== it.id) it.num = v; else delete it.num; edRedraw(); return; }
        it[f] = inp.value; if (inp.tagName === 'SELECT') drawEditor(); else edRedraw();
      };
    });
    qsa('#mapEdit [data-act]').forEach(function (b) { b.onclick = function () {
      var a = b.dataset.act;
      if (a === 'done') setSel([]);
      else if (a === 'del') removeKeys([key]);
      else if (a === 'dup') { edPaste(copyList([key])); return; }
      drawEditor();
    }; });
    $('mapEdCancel').onclick = function () {
      var saved = mapDraft() ? JSON.stringify(mapDraft().m) : JSON.stringify(mapData()), now = JSON.stringify(fixMap(JSON.parse(JSON.stringify(m))));
      if (saved === now) { mapEd = null; renderMap(); return; }
      modal('<h3 class="formtitle">Close without saving?</h3><p>You have changes that are not saved as a draft.</p>' +
        '<div class="btns"><button type="button" class="big" data-x="no">Keep editing</button><button type="button" class="big bad" data-x="yes">Close and lose them</button></div>', function (x) { if (x === 'yes') { mapEd = null; renderMap(); } });
    };
    var problems = function () { return m.racks.filter(function (x) { return !walkPath(m, frontPoint(x, 1)); }).map(function (x) { return x.id; }); };
    $('mapEdSave').onclick = function () {   // draft: only supervisors see it
      storeMap(mapData(), m).then(function () {
        toast('Draft saved. Mechanics still see the live map. Press 🚀 Deploy to live when it is ready.', 'good'); drawEditor();
      }).catch(function (er) { toast(er.business ? er.message : 'Saving needs a connection. Try again.', 'bad'); });
    };
    $('mapEdDeploy').onclick = function () {
      var bad = problems();
      modal('<h3 class="formtitle">🚀 Make this the live map?</h3><p>Everyone will see this map in <b>Map</b> and when they follow <b>Show me the way</b>.</p>' +
        '<p class="hint">' + m.racks.length + ' racks · ' + m.items.length + ' other things · room ' + m.W + ' × ' + m.H + ' m</p>' +
        (bad.length ? '<p style="color:var(--bad);font-weight:700">Nobody can walk to the front of ' + esc(bad.join(', ')) + '. Check walls and which way the rack faces.</p>' : '') +
        '<div class="btns"><button type="button" class="big" data-x="no">Not yet</button><button type="button" class="big go" data-x="yes">Deploy to live</button></div>', function (x) {
        if (x !== 'yes') return;
        storeMap(m, null).then(function () {
          m.racks.forEach(function (x2) { if (x2.model) rackModel[x2.id] = x2.model; }); save('inv.rackModel', rackModel);
          mapEd = null; toast('The new map is live for everyone.', 'good'); renderMap();
        }).catch(function (er) { toast(er.business ? er.message : 'Deploying needs a connection. Try again.', 'bad'); });
      });
    };
    if ($('mapEdDiscard')) $('mapEdDiscard').onclick = function () {
      modal('<h3 class="formtitle">Discard the draft?</h3><p>Your unpublished changes are deleted. The live map stays as it is.</p>' +
        '<div class="btns"><button type="button" class="big" data-x="no">Keep it</button><button type="button" class="big bad" data-x="yes">Discard</button></div>', function (x) {
        if (x !== 'yes') return;
        storeMap(mapData(), null).then(function () { mapEd = null; toast('Draft discarded. Back to the live map.', 'good'); renderMap(); })
          .catch(function (er) { toast(er.business ? er.message : 'Needs a connection. Try again.', 'bad'); });
      });
    };
  }

  /* ---------------- STOCK REPORT (year-end) ----------------
   * Every part that has stock (all bins and boxes together, above 0), all models, whatever the filters on screen.
   * CSV for Excel, PDF through the print window ("Save as PDF"). */
  function reportRows() {
    var order = { OK4: 0, NB3: 1, NB2: 2, SN1: 2.5, UNI: 3 };
    return partRows().filter(function (r) { return r.total > 0; }).map(function (r) {
      var qty = r.total, pr = price(r.p);
      var at = r.bins.concat(r.totes, r.cartons).filter(function (l) { return num(l.qty) > 0; }), isA = function (l) { return isCarton_(l.loc) && siteOf(l.loc).site === 'AUH'; };
      var txt = function (ls) { return ls.map(function (l) { var st = isA(l) ? siteOf(l.loc) : null; return l.loc + (st ? (st.pallet ? ' P' + st.pallet : '') : '') + ' (' + num(l.qty) + ')'; }).join(', '); };
      return { p: r.p, qty: qty, auh: r.auhQty, dxb: r.dxbQty, price: pr, eur: pr == null ? null : pr * qty, aed: pr == null ? null : pr * qty * AED_PER_EUR, usd: pr == null ? null : pr * qty * USD_PER_EUR,
        dxbEur: pr == null ? null : pr * r.dxbQty, auhEur: pr == null ? null : pr * r.auhQty,
        loc: r.auhQty > 0 && r.dxbQty > 0 ? WS_NAME + ' + Abu Dhabi' : r.auhQty > 0 ? 'Abu Dhabi' : '' + WS_NAME + '',
        where: txt(at), whereDxb: txt(at.filter(function (l) { return !isA(l); })), whereAuh: txt(at.filter(isA)) };
    }).sort(function (a, b) { return (order[a.p.model] - order[b.p.model]) || a.p.name.localeCompare(b.p.name); });
  }
  /** Adds up every place on the sheet that holds a part, to prove the report has all of it. */
  function stockCheck(rows) {
    var places = 0, pcs = 0, neg = 0;
    (snap.locations || []).forEach(function (l) { if (!l.sku) return; var q = num(l.qty); if (q !== 0) places++; pcs += q; if (q < 0) neg++; });
    var inRep = rows.reduce(function (a, r) { return a + r.qty; }, 0);
    var zeroOrLess = partRows().filter(function (r) { return r.total <= 0 && r.total !== 0; }).reduce(function (a, r) { return a + r.total; }, 0);   // parts whose boxes add up below 0
    return { places: places, pcs: pcs, report: inRep, ok: inRep + zeroOrLess === pcs, neg: neg, unknown: rows.filter(function (r) { return r.p.unknown; }).length };
  }
  function stockCheckText(c) {
    return (c.ok ? '✅ Nothing left out: ' : '⚠ Check: ') + 'all ' + c.places.toLocaleString() + ' bins, boxes and cartons on the sheet hold ' + c.pcs.toLocaleString() + ' pcs; this report has ' + c.report.toLocaleString() + ' pcs.' +
      (c.neg ? ' ' + c.neg + ' place' + (c.neg > 1 ? 's have' : ' has') + ' a quantity below 0 (count them).' : '') +
      (c.unknown ? ' ' + c.unknown + ' part' + (c.unknown > 1 ? 's are' : ' is') + ' not in the Parts list but has stock (marked ⚠, included).' : '');
  }
  function reportTotals(rows) {
    var sm = function (k) { return rows.reduce(function (a, r) { return a + (r[k] || 0); }, 0); };
    return { dxb: sm('dxb'), auh: sm('auh'), dxbEur: sm('dxbEur'), auhEur: sm('auhEur'), parts: rows.length, units: rows.reduce(function (a, r) { return a + r.qty; }, 0),
      eur: rows.reduce(function (a, r) { return a + (r.eur || 0); }, 0), noPrice: rows.filter(function (r) { return r.price == null; }).length };
  }
  var REP_MODELS = modelList({ NB2: 'A200 e-bike' });
  /** Totals at the end of the report: per model, and per model and part group. */
  function reportSummary(rows) {
    var add = function (o, r) { o.parts++; o.units += r.qty; o.auh += r.auh || 0; o.dxb += r.dxb || 0; o.eur += r.eur || 0; o.auhEur += r.auhEur || 0; o.dxbEur += r.dxbEur || 0; if (r.price == null) o.noPrice++; return o; };
    var blank = function () { return { parts: 0, units: 0, auh: 0, dxb: 0, eur: 0, auhEur: 0, dxbEur: 0, noPrice: 0 }; };
    var models = {}, groups = {};
    rows.forEach(function (r) {
      add(models[r.p.model] = models[r.p.model] || blank(), r);
      var k = r.p.model + '|' + r.p.system; add(groups[k] = groups[k] || blank(), r);
    });
    var out = [];
    REP_MODELS.forEach(function (m) {
      if (!models[m[0]]) return;
      out.push({ model: m[1], group: '', t: models[m[0]], head: true });
      Object.keys(SYSTEMS).forEach(function (sy) { var g = groups[m[0] + '|' + sy]; if (g) out.push({ model: m[1], group: SYSTEMS[sy], t: g }); });
      Object.keys(groups).forEach(function (k) { var a = k.split('|'); if (a[0] === m[0] && !SYSTEMS[a[1]]) out.push({ model: m[1], group: a[1] || 'Other', t: groups[k] }); });
    });
    return out;
  }
  function modelLabel(p) { return (MODEL_TAG[p.model] || p.model) + ' · ' + ((MODELS[p.model] || {}).name || ''); }
  function f2(v) { return v == null ? '' : (Math.round(v * 100) / 100).toFixed(2); }
  $('repCsv').onclick = function () {
    var rows = reportRows(); if (!rows.length) return toast('No parts in stock to export', 'bad');
    var q = csvQ;
    var lines = [['Model', 'Group', 'Name', 'NetSuite SKU', 'Location', '' + WS_NAME + ' pcs', 'Abu Dhabi pcs', 'Total pcs', 'Price as entered', 'Unit price (EUR)', '' + WS_NAME + ' value (EUR)', 'Abu Dhabi value (EUR)', 'Total value (EUR)', 'Total value (AED)', 'Total value (USD)', 'HS code', 'Material', 'Where in ' + WS_NAME + ' (box: qty)', 'Where in Abu Dhabi (carton pallet: qty)', 'Internal code']];
    rows.forEach(function (r) { lines.push([MODEL_TAG[r.p.model] || r.p.model, SYSTEMS[r.p.system] || r.p.system, r.p.name, codeOf(r.p), r.loc, r.dxb, r.auh, r.qty, priceText(r.p), f2(r.price), f2(r.dxbEur), f2(r.auhEur), f2(r.eur), f2(r.aed), f2(r.usd), r.p.hs_code || '', matName(r.p), r.whereDxb, r.whereAuh, r.p.sku]); });
    var t = reportTotals(rows);
    lines.push([]); lines.push(['SUMMARY']);
    lines.push(['Model', 'Group', 'Different parts', '' + WS_NAME + ' pcs', 'Abu Dhabi pcs', 'Total pcs', '' + WS_NAME + ' value (EUR)', 'Abu Dhabi value (EUR)', 'Total value (EUR)', 'Total value (AED)', 'Total value (USD)', 'Parts without a price']);
    reportSummary(rows).forEach(function (x) {
      lines.push([x.head ? x.model + ' TOTAL' : x.model, x.group, x.t.parts, x.t.dxb, x.t.auh, x.t.units, f2(x.t.dxbEur), f2(x.t.auhEur), f2(x.t.eur), f2(x.t.eur * AED_PER_EUR), f2(x.t.eur * USD_PER_EUR), x.t.noPrice || '']);
    });
    lines.push([]);
    lines.push([WS_NAME.toUpperCase() + ' TOTAL', '', '', t.dxb, '', '', f2(t.dxbEur), '', '', f2(t.dxbEur * AED_PER_EUR), f2(t.dxbEur * USD_PER_EUR)]);
    lines.push(['ABU DHABI TOTAL', '', '', '', t.auh, '', '', f2(t.auhEur), '', f2(t.auhEur * AED_PER_EUR), f2(t.auhEur * USD_PER_EUR)]);
    lines.push(['GRAND TOTAL', 'all models', t.parts, t.dxb, t.auh, t.units, f2(t.dxbEur), f2(t.auhEur), f2(t.eur), f2(t.eur * AED_PER_EUR), f2(t.eur * USD_PER_EUR), t.noPrice ? t.noPrice + ' parts have no price (not in the value)' : '']);
    lines.push([stockCheckText(stockCheck(rows))]);
    lines.push(['Report date', today(), 'Made by', cfg.user || '']);
    lines = dropAuh(lines).map(function (x) { return x.map(q).join(','); });
    var blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'Stock report ' + today() + '.csv';
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast('Stock report saved: ' + rows.length + ' parts in stock', 'good');
  };
  $('repXlsx').onclick = function () {
    var rows = reportRows(); if (!rows.length) return toast('No parts in stock to export', 'bad');
    var btn = this; btn.disabled = true;
    loadScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js').then(function () {
      var X = window.XLSX, wb = X.utils.book_new(), t = reportTotals(rows), r2 = function (v) { return v == null ? '' : Math.round(v * 100) / 100; };
      var sum = [['Stock report · ' + today() + ' · made by ' + (cfg.user || '')], [],
        ['Location', 'Pieces', 'Value (EUR)', 'Value (AED)', 'Value (USD)'], ['📍 ' + WS_NAME + ' (workshop)', t.dxb, r2(t.dxbEur), r2(t.dxbEur * AED_PER_EUR), r2(t.dxbEur * USD_PER_EUR)], ['🏭 Abu Dhabi warehouse', t.auh, r2(t.auhEur), r2(t.auhEur * AED_PER_EUR), r2(t.auhEur * USD_PER_EUR)], ['TOTAL', t.units, r2(t.eur), r2(t.eur * AED_PER_EUR), r2(t.eur * USD_PER_EUR)], [],
        ['Model', 'Group', 'Different parts', '' + WS_NAME + ' pcs', 'Abu Dhabi pcs', 'Total pcs', '' + WS_NAME + ' value (EUR)', 'Abu Dhabi value (EUR)', 'Total value (EUR)', 'Total value (AED)', 'Total value (USD)', 'Parts without a price']];
      reportSummary(rows).forEach(function (x) { sum.push([x.head ? x.model + ' TOTAL' : x.model, x.head ? 'All groups' : x.group, x.t.parts, x.t.dxb, x.t.auh, x.t.units, r2(x.t.dxbEur), r2(x.t.auhEur), r2(x.t.eur), r2(x.t.eur * AED_PER_EUR), r2(x.t.eur * USD_PER_EUR), x.t.noPrice || '']); });
      sum.push([]); sum.push(['GRAND TOTAL', 'all models', t.parts, t.dxb, t.auh, t.units, r2(t.dxbEur), r2(t.auhEur), r2(t.eur), r2(t.eur * AED_PER_EUR), r2(t.eur * USD_PER_EUR), t.noPrice || '']);
      sum.push([]); sum.push([stockCheckText(stockCheck(rows))]);
      var w0 = X.utils.aoa_to_sheet(sum); w0['!cols'] = [{ wch: 24 }, { wch: 18 }, { wch: 14 }, { wch: 11 }, { wch: 13 }, { wch: 10 }, { wch: 15 }, { wch: 18 }, { wch: 15 }, { wch: 15 }, { wch: 12 }];
      w0 = X.utils.aoa_to_sheet(dropAuh(sum)); w0['!cols'] = [{ wch: 24 }, { wch: 18 }, { wch: 14 }, { wch: 11 }, { wch: 13 }, { wch: 10 }, { wch: 15 }, { wch: 18 }, { wch: 15 }, { wch: 15 }, { wch: 12 }];
      X.utils.book_append_sheet(wb, w0, 'Summary');
      var head = ['Model', 'Group', 'Name', 'NetSuite SKU'], cols = [{ wch: 10 }, { wch: 16 }, { wch: 40 }, { wch: 14 }];
      var all = [head.concat(['Location', '' + WS_NAME + ' pcs', 'Abu Dhabi pcs', 'Total pcs', 'Price as entered', 'Unit price (EUR)', '' + WS_NAME + ' value (EUR)', 'Abu Dhabi value (EUR)', 'Total value (EUR)', 'Total value (AED)', 'Total value (USD)', 'HS code', 'Material', 'Where in ' + WS_NAME + '', 'Where in Abu Dhabi'])];
      rows.forEach(function (r) { all.push([MODEL_TAG[r.p.model] || r.p.model, SYSTEMS[r.p.system] || r.p.system, r.p.name, codeOf(r.p), r.loc, r.dxb, r.auh, r.qty, priceText(r.p), r2(r.price), r2(r.dxbEur), r2(r.auhEur), r2(r.eur), r2(r.aed), r2(r.usd), r.p.hs_code || '', matName(r.p), r.whereDxb, r.whereAuh]); });
      all.push([]); all.push(['TOTAL', '', t.parts + ' parts', '', '', t.dxb, t.auh, t.units, '', r2(t.dxbEur), r2(t.auhEur), r2(t.eur), r2(t.eur * AED_PER_EUR), r2(t.eur * USD_PER_EUR)]);
      var w1 = X.utils.aoa_to_sheet(dropAuh(all)); w1['!cols'] = cols.concat([{ wch: 17 }, { wch: 10 }, { wch: 13 }, { wch: 10 }, { wch: 14 }, { wch: 15 }, { wch: 18 }, { wch: 15 }, { wch: 15 }, { wch: 12 }, { wch: 40 }, { wch: 40 }]);
      X.utils.book_append_sheet(wb, w1, 'All stock');
      [['' + WS_NAME + '', 'dxb', 'dxbEur', 'whereDxb', 'Where (box: qty)'], ['Abu Dhabi', 'auh', 'auhEur', 'whereAuh', 'Where (carton pallet: qty)']].slice(0, HAS_AUH ? 2 : 1).forEach(function (L) {
        var mine = rows.filter(function (r) { return r[L[1]] > 0; }), out = [head.concat(['Pieces', 'Unit price (EUR)', 'Value (EUR)', 'Value (AED)', 'Value (USD)', L[4]])], pc = 0, ve = 0;
        mine.forEach(function (r) { var v = r[L[2]]; pc += r[L[1]]; ve += v || 0; out.push([MODEL_TAG[r.p.model] || r.p.model, SYSTEMS[r.p.system] || r.p.system, r.p.name, codeOf(r.p), r[L[1]], r2(r.price), r2(v), r2(v == null ? null : v * AED_PER_EUR), r2(v == null ? null : v * USD_PER_EUR), r2(v == null ? null : v * USD_PER_EUR), r[L[3]]]); });
        out.push([]); out.push([L[0].toUpperCase() + ' TOTAL', '', mine.length + ' parts', '', pc, '', r2(ve), r2(ve * AED_PER_EUR), r2(ve * USD_PER_EUR)]);
        var w = X.utils.aoa_to_sheet(out); w['!cols'] = cols.concat([{ wch: 9 }, { wch: 14 }, { wch: 13 }, { wch: 13 }, { wch: 50 }]);
        X.utils.book_append_sheet(wb, w, L[0]);
      });
      X.writeFile(wb, 'Stock report ' + today() + '.xlsx');
      toast('Excel saved: Summary, All stock, ' + WS_NAME + (HAS_AUH ? ', Abu Dhabi' : ''), 'good');
    }).catch(function () { toast('The Excel export needs internet the first time. Try again, or use CSV.', 'bad'); })
      .then(function () { btn.disabled = false; });
  };
  function repSummaryHtml(rows, t) {
    var auhT = rows.reduce(function (a, r) { return a + (r.auh || 0); }, 0);
    var t2 = reportTotals(rows);
    return '<h2 class="rsumh">Summary · total per model and group</h2><table class="rsumt"><thead><tr><th>Model</th><th>Group</th><th class="n">Parts</th><th class="n">' + WS_NAME + ' pcs</th><th class="n">Abu Dhabi pcs</th><th class="n">Total pcs</th><th class="n">' + WS_NAME + ' €</th><th class="n">Abu Dhabi €</th><th class="n">Total €</th><th class="n">Total AED · $</th></tr></thead><tbody>' +
      reportSummary(rows).map(function (x) {
        return '<tr class="' + (x.head ? 'mh' : '') + '"><td>' + (x.head ? '<b>' + esc(x.model) + '</b>' : '') + '</td><td>' + (x.head ? '<b>All groups</b>' : esc(x.group)) + '</td><td class="n">' + x.t.parts + '</td><td class="n">' + x.t.dxb.toLocaleString() + '</td><td class="n">' + (x.t.auh ? x.t.auh.toLocaleString() : '') + '</td><td class="n"><b>' + x.t.units.toLocaleString() + '</b></td>' +
          '<td class="n">' + money(x.t.dxbEur) + '</td><td class="n">' + (x.t.auh ? money(x.t.auhEur) : '') + '</td><td class="n"><b>' + money(x.t.eur) + '</b>' + (x.t.noPrice ? ' <small>(' + x.t.noPrice + ' no price)</small>' : '') + '</td><td class="n">' + money(x.t.eur * AED_PER_EUR, 'AED') + ' · ' + money(x.t.eur * USD_PER_EUR, '$') + '</td></tr>';
      }).join('') +
      '</tbody><tfoot><tr><td colspan="2">GRAND TOTAL · all models</td><td class="n">' + t.parts + '</td><td class="n">' + t2.dxb.toLocaleString() + '</td><td class="n">' + t2.auh.toLocaleString() + '</td><td class="n">' + t.units.toLocaleString() + '</td><td class="n">' + money(t2.dxbEur) + '</td><td class="n">' + money(t2.auhEur) + '</td><td class="n">' + money(t.eur) + '</td><td class="n">' + money(t.eur * AED_PER_EUR, 'AED') + ' · ' + money(t.eur * USD_PER_EUR, '$') + '</td></tr></tfoot></table>';
  }
  $('repPdf').onclick = function () {
    var rows = reportRows(); if (!rows.length) return toast('No parts in stock to export', 'bad');
    var t = reportTotals(rows);
    $('printArea').innerHTML = '<div class="rep"><h1>Stock report · ' + esc(today()) + '</h1>' +
      '<p>All parts in stock (quantity above 0): blue bins, white boxes and cartons (workshop' + (HAS_AUH ? ' and Abu Dhabi' : '') + '), all models. Made by ' + esc(cfg.user || '') + '.</p>' +
      '<p class="rsum"><b>' + t.parts + '</b> parts · <b>' + t.units.toLocaleString() + '</b> units · value <b>' + money(t.eur) + '</b> / <b>' + money(t.eur * AED_PER_EUR, 'AED') + ' · ' + money(t.eur * USD_PER_EUR, '$') + '</b><br>📍 ' + WS_NAME + ' <b>' + t.dxb.toLocaleString() + '</b> pcs · <b>' + money(t.dxbEur) + '</b>' + (HAS_AUH ? ' &nbsp; 🏭 Abu Dhabi <b>' + t.auh.toLocaleString() + '</b> pcs · <b>' + money(t.auhEur) + '</b>' : '') +
      (t.noPrice ? ' · ' + t.noPrice + ' parts have no price (not in the value)' : '') + '</p>' +
      '<table><thead><tr><th>Model</th><th>Name</th><th>NetSuite SKU</th><th class="n">' + WS_NAME + '</th><th class="n">Abu Dhabi</th><th class="n">Total</th><th class="n">Unit €</th><th class="n">Value €</th><th class="n">Value AED</th><th class="n">Value $</th><th>HS code</th><th>Material</th><th>Where</th></tr></thead><tbody>' +
      rows.map(function (r) {
        return '<tr><td>' + esc(MODEL_TAG[r.p.model] || r.p.model) + '</td><td>' + esc(r.p.name) + '</td><td class="mono">' + esc(codeOf(r.p)) + '</td><td class="n">' + (r.dxb || '') + '</td><td class="n">' + (r.auh || '') + '</td><td class="n"><b>' + r.qty + '</b></td>' +
          '<td class="n">' + f2(r.price) + '</td><td class="n">' + f2(r.eur) + '</td><td class="n">' + f2(r.aed) + '</td><td class="n">' + f2(r.usd) + '</td><td class="mono">' + esc(r.p.hs_code || '') + '</td><td>' + esc(matName(r.p)) + '</td><td class="w">' + esc(r.where) + '</td></tr>';
      }).join('') +
      '</tbody><tfoot><tr><td colspan="3">TOTAL · ' + t.parts + ' parts</td><td class="n">' + t.dxb + '</td><td class="n">' + t.auh + '</td><td class="n">' + t.units + '</td><td></td><td class="n">' + f2(t.eur) + '</td><td class="n">' + f2(t.eur * AED_PER_EUR) + '</td><td class="n">' + f2(t.eur * USD_PER_EUR) + '</td><td colspan="2"></td></tr></tfoot></table>' +
      repSummaryHtml(rows, t) + '<p class="rcheck">' + esc(stockCheckText(stockCheck(rows))) + '</p></div>';
    dropAuhCols($('printArea'));
    toast('In the print window choose "Save as PDF"', 'good');
    setTimeout(function () { window.print(); }, 300);
  };

  ['stockSearch'].forEach(function (id) { $(id).addEventListener('input', renderStock); });
  ['lowOnly', 'stockedOnly'].forEach(function (id) { $(id).addEventListener('change', renderStock); });

  function partDetail(sku) {
    var p = P[sku]; if (!p) return;
    var locs = (BY[sku] || []);
    var units = locs.reduce(function (a, l) { return a + num(l.qty); }, 0), pr = price(p);
    var info = '<div class="facts">' +
      '<div class="fact"><small>Unit price</small><b style="font-size:var(--fs-md)">' + money(pr) + '</b></div>' +
      '<div class="fact"><small>Stock value</small><b style="font-size:var(--fs-md)">' + money(pr == null ? null : pr * units) + '</b></div>' +
      (num(p.weight_g) > 0 ? '<div class="fact"><small>Weight / piece</small><b style="font-size:var(--fs-md)">' + esc(p.weight_g) + ' g</b></div>' : '') + '</div>' +
      (p.notes ? '<p class="hint">' + esc(p.notes) + '</p>' : '');
    modal(partCard(p, null, { extra: info +
      '<h4 style="margin:14px 0 6px">Locations</h4>' + (locs.length ? locs.map(function (l) {
        return '<div class="item" style="display:flex;gap:10px;padding:6px 0;border-bottom:1px solid #eee"><b class="mono" style="flex:1">' + esc(l.loc) + '</b><span>' + (l.type === 'TOTE' ? 'Tote' : 'Bin') + '</span><b>' + num(l.qty) + '</b><span class="hint">' + (l.type === 'BIN' ? 'min ' + num(l.min) : esc(l.sealed_date)) + ' · counted ' + esc(l.last_count || 'never') + '</span></div>';
      }).join('') : '<p class="hint empty">No bin yet. Add one in Setup.</p>') +
      '<h4 style="margin:14px 0 6px">Recent movements</h4><div id="histBox">' + skelRows(4) + '</div>' }) +
      '<div class="btns"><button class="big" data-x="close">Close</button></div>');
    api('history', { sku: sku, limit: 30 }).then(function (r) {
      var box = $('histBox'); if (!box) return;
      box.innerHTML = r.rows.length ? r.rows.map(function (m) {
        return '<div style="padding:4px 0;border-bottom:1px solid #f0f0f0"><b>' + esc(m.type) + ' ' + esc(m.qty) + '</b> · ' + esc(String(m.ts).replace('T', ' ').slice(0, 16)) + ' · ' + esc(m.from_loc || '') + (m.to_loc ? ' → ' + esc(m.to_loc) : '') + (m.mechanic ? ' · ' + esc(m.mechanic) : '') + (m.vehicle ? ' · ' + esc(m.vehicle) : '') + (m.note ? ' · ' + esc(m.note) : '') + '</div>';
      }).join('') : 'No movements yet.';
    }).catch(function (e) { var box = $('histBox'); if (box) box.textContent = 'Could not load history: ' + e.message; });
  }

  /* ---------------- COUNT PLAN: blue bin cycle count + full count (blue bins + white boxes) ----------------
   * Settings 'countPlan' = {cycleEvery: '1m', cycleStart: 'YYYY-MM-DD', fullEvery: 6, fullStart: 'YYYY-MM-DD', warnDays: 7}.
   * Each count repeats from its start date (start, start + every, ...).  A round opens warnDays before its date (the
   * warning) and is finished when every box in it has been counted since it opened.  Nothing has to be ticked off. */
  var CYCLE_EVERY = { '1w': [7, 'd', 'every week'], '2w': [14, 'd', 'every 2 weeks'], '1m': [1, 'm', 'every month'], '2m': [2, 'm', 'every 2 months'], '3m': [3, 'm', 'every 3 months'] };
  var FULL_EVERY = { 3: 'every 3 months', 6: 'every 6 months', 12: 'every year' };
  function isoDate(d) { return /^\d{4}-\d\d-\d\d$/.test(d || '') && !isNaN(new Date(d + 'T00:00:00Z')) ? d : ''; }
  function isoAdd(d, n, unit) {
    var t = new Date(d + 'T00:00:00Z');
    if (unit === 'd') t.setUTCDate(t.getUTCDate() + n);
    else { var day = t.getUTCDate(); t.setUTCDate(1); t.setUTCMonth(t.getUTCMonth() + n); t.setUTCDate(Math.min(day, new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate())); }
    return t.toISOString().slice(0, 10);
  }
  function dayDiff(a, b) { return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5); }   // days from a to b
  var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDay(d) { if (!isoDate(d)) return d || ''; var t = new Date(d + 'T00:00:00Z'); return WD[t.getUTCDay()] + ' ' + t.getUTCDate() + ' ' + MON[t.getUTCMonth()] + (d.slice(0, 4) !== today().slice(0, 4) ? ' ' + d.slice(0, 4) : ''); }
  function planWhen(d) { var n = dayDiff(today(), d); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n > 0 ? 'in ' + n + ' days' : -n + ' days ago'; }
  function countPlan() {
    var row = (snap.settings || []).filter(function (r) { return r.key === 'countPlan'; })[0], p = null;
    try { p = row && JSON.parse(row.value); } catch (e) { p = null; }
    p = p || {};
    return {
      cycleEvery: CYCLE_EVERY[p.cycleEvery] ? p.cycleEvery : '1m', cycleStart: isoDate(p.cycleStart) || '2027-01-04',
      fullEvery: FULL_EVERY[p.fullEvery] ? num(p.fullEvery) : 6, fullStart: isoDate(p.fullStart) || '2027-06-01',
      warnDays: num(p.warnDays) >= 1 && num(p.warnDays) <= 30 ? num(p.warnDays) : 7, saved: !!row, by: row && row.by || ''
    };
  }
  var roundMemo = { k: '', v: {} };
  /** The current round of 'cycle' or 'full': {key, name, unit, date, open, next, state: idle|soon|today|late|done, boxes, left}. */
  function planRound(key) {
    var memoKey = snap.version + '|' + today() + '|' + ((snap.settings || []).filter(function (r) { return r.key === 'countPlan'; })[0] || {}).value;
    if (roundMemo.k !== memoKey) roundMemo = { k: memoKey, v: {} };
    if (roundMemo.v[key]) return roundMemo.v[key];
    var pl = countPlan(), full = key === 'full', ev = full ? [pl.fullEvery, 'm'] : CYCLE_EVERY[pl.cycleEvery], start = full ? pl.fullStart : pl.cycleStart;
    var stepDays = ev[1] === 'd' ? ev[0] : ev[0] * 30, warn = Math.min(pl.warnDays, Math.floor(stepDays / 2)), t = today();
    // the latest round whose warning has started; before the first one: that first one (not open yet)
    var k = 0, date = start;
    while (k < 2000) { var nd = isoAdd(start, (k + 1) * ev[0], ev[1]); if (dayDiff(t, nd) > warn) break; k++; date = nd; }
    var open = isoAdd(date, -warn, 'd'), opened = dayDiff(t, open) <= 0;
    var boxes = (snap.locations || []).filter(function (l) { return l.sku && P[l.sku] && (l.type === 'BIN' || (full && (l.type === 'TOTE' || l.type === 'CARTON'))); });
    var left = boxes.filter(function (l) { return !((l.last_count || '') >= open); });
    var until = dayDiff(t, date);
    var r = {
      key: key, name: full ? 'Full count (blue bins + white boxes + cartons)' : 'Blue bin cycle count', unit: full ? 'boxes' : 'blue bins',
      every: full ? FULL_EVERY[pl.fullEvery] : CYCLE_EVERY[pl.cycleEvery][2], date: date, open: open, warn: warn,
      next: opened ? isoAdd(start, (k + 1) * ev[0], ev[1]) : date, boxes: boxes, left: left,
      state: !opened ? 'idle' : boxes.length && !left.length ? 'done' : !boxes.length ? 'idle' : until > 0 ? 'soon' : until === 0 ? 'today' : 'late'
    };
    return (roundMemo.v[key] = r);
  }
  /** Planned counts that are coming or on now, the most urgent first.  A full count that is on covers the blue bins too. */
  function dueRounds() {
    if (!signedIn()) return [];
    var f = planRound('full'), c = planRound('cycle'), out = [];
    [f, c].forEach(function (r) { if (r.state === 'soon' || r.state === 'today' || r.state === 'late') out.push(r); });
    if (f.state === 'today' || f.state === 'late') out = out.filter(function (r) { return r.key === 'full'; });
    out.sort(function (a, b) { return (a.state === 'soon') - (b.state === 'soon') || a.date.localeCompare(b.date); });
    return out;
  }
  function countOpen() { return dueRounds().length > 0; }
  function renderCountAlert() {
    var due = dueRounds(), el = $('countAlert'), badge = $('countBadge'), hide = load('inv.calertHide', {});
    var shown = due.filter(function (r) { return r.state !== 'soon' || hide[r.key] !== r.date + '/' + today(); });
    el.hidden = !shown.length || current === 'count';   // the Count tab shows the same at its top
    el.innerHTML = shown.map(function (r) {
      var on = r.state !== 'soon', n = r.left.length;
      var head = r.state === 'soon' ? '📅 ' + r.name + ' ' + planWhen(r.date) + ' · ' + fmtDay(r.date) :
        r.state === 'today' ? '📅 ' + r.name + ' is TODAY' : '⚠ ' + r.name + ' is on since ' + fmtDay(r.date) + ' (' + planWhen(r.date) + ')';
      return '<div class="ca ' + (on ? 'due' : 'soon') + '" data-ca="' + r.key + '"><div class="grow">' + esc(head) +
        '<small>' + n + ' of ' + r.boxes.length + ' ' + r.unit + ' still to count' + (r.state === 'soon' ? '. You can start now.' : '.') + '</small></div>' +
        '<button type="button" data-cago="' + r.key + '">Count now</button>' + (on ? '' : '<button type="button" class="x" data-cax="' + r.key + '" aria-label="Hide for today">✕</button>') + '</div>';
    }).join('');
    qsa('[data-cago]', el).forEach(function (b) { b.onclick = function () { dayPicked = b.dataset.cago; showTab('count'); }; });
    qsa('[data-cax]', el).forEach(function (b) {
      b.onclick = function () { var r = planRound(b.dataset.cax), h = load('inv.calertHide', {}); h[r.key] = r.date + '/' + today(); save('inv.calertHide', h); renderCountAlert(); };
    });
    var top = due[0];
    badge.hidden = !top;
    if (top) { badge.textContent = top.left.length > 99 ? '99+' : String(top.left.length); badge.className = 'tbadge' + (top.state === 'soon' ? ' soon' : ''); }
  }

  $('prefDark').onchange = function () { prefs.dark = this.checked; save('inv.prefs', prefs); applyPrefs(); toast(prefs.dark ? 'Dark mode on' : 'Dark mode off', 'good'); };
  $('prefSound').onchange = function () { prefs.sound = this.checked; save('inv.prefs', prefs); if (prefs.sound) beep(true); toast(prefs.sound ? 'Beep on' : 'Beep off', 'good'); };

  /* Setup → 📅 Cycle count plan: everyone sees it, supervisors change it */
  var planDirty = false;
  ['planCycleEvery', 'planCycleStart', 'planFullEvery', 'planFullStart', 'planWarn'].forEach(function (id) { $(id).addEventListener('input', function () { planDirty = true; }); $(id).addEventListener('change', function () { planDirty = true; }); });
  function renderPlan() {
    var pl = countPlan();
    $('planNow').innerHTML = ['cycle', 'full'].map(function (k) {
      var r = planRound(k), st = r.state, cls = st === 'soon' ? 'soon' : st === 'today' || st === 'late' ? 'due' : st === 'done' ? 'done' : '';
      var now = st === 'idle' ? 'Next: <b>' + esc(fmtDay(r.date)) + '</b> (' + planWhen(r.date) + ')' :
        st === 'done' ? 'Done ✓ · next: <b>' + esc(fmtDay(r.next)) + '</b> (' + planWhen(r.next) + ')' :
        (st === 'soon' ? 'Coming: <b>' : 'On now: <b>') + esc(fmtDay(r.date)) + '</b> (' + planWhen(r.date) + ') · ' + r.left.length + ' of ' + r.boxes.length + ' left';
      return '<div class="pl ' + cls + '"><b>' + esc(r.name) + '</b> · ' + esc(r.every) + '<br>' + now + '</div>';
    }).join('') + '<p class="hint">Everyone gets a warning ' + pl.warnDays + ' day' + (pl.warnDays === 1 ? '' : 's') + ' before a count' +
      (pl.saved ? '.' : '. This is the standard plan: a supervisor can change it below.') + '</p>';
    if (!planDirty) {
      $('planCycleEvery').value = pl.cycleEvery; $('planCycleStart').value = pl.cycleStart;
      $('planFullEvery').value = String(pl.fullEvery); $('planFullStart').value = pl.fullStart; $('planWarn').value = String(pl.warnDays);
      if (!$('planWarn').value) { $('planWarn').value = '7'; }
    }
  }
  $('planSave').onclick = function () {
    var v = { cycleEvery: $('planCycleEvery').value, cycleStart: $('planCycleStart').value, fullEvery: num($('planFullEvery').value), fullStart: $('planFullStart').value, warnDays: num($('planWarn').value) };
    if (!isoDate(v.cycleStart) || !isoDate(v.fullStart)) return toast('Choose both start dates', 'bad');
    var json = JSON.stringify(v);
    api('saveSetting', { key: 'countPlan', value: json }).then(function () {
      var row = (snap.settings = snap.settings || []).filter(function (x) { return x.key === 'countPlan'; })[0];
      if (row) row.value = json; else snap.settings.push({ key: 'countPlan', value: json, by: cfg.user });
      planDirty = false; toast('Count plan saved. Everyone sees it.', 'good'); renderAll(); return refresh();
    }).catch(function (e) { toast(e.message, 'bad'); });
  };

  /* ---------------- COUNT (blind) ---------------- */
  var dayPicked = null;   // null = automatic: the planned count that is due, else today's daily group
  $('schedDay').onchange = function () { dayPicked = this.value; renderCount(); };
  function shelfOf(loc) { var m = /^(A200|C1|OK|UNI|SN1)-([BT])(\d+)$/.exec(loc); return m ? m[1] + '-' + m[2] + Math.floor(Number(m[3]) / 10) + 'x' : loc.split('-').slice(0, 2).join('-'); }   // counted in groups of ten

  /** Locations to count: 'cycle' / 'full' (the count plan), or a weekday '1' (Mon) … '5' (Fri); '0' = overdue. */
  function schedule(day) {
    if (day === 'cycle' || day === 'full') {
      var r = planRound(day);
      return { plan: r, title: r.name + (r.state === 'idle' ? ' · next ' + fmtDay(r.date) : r.state === 'done' ? ' · done ✓ (next ' + fmtDay(r.next) + ')' : ' · ' + fmtDay(r.date)),
        list: r.state === 'idle' ? [] : r.boxes };
    }
    day = num(day);
    var bins = snap.locations.filter(function (l) { return l.type === 'BIN' && P[l.sku]; });
    var withPart = function (fn) { return bins.filter(function (l) { return fn(P[l.sku]); }); };
    if (SITE !== 'UAE' && day >= 1 && day <= 3) {   // other locations: one model per day, in the order of SITES[...].models
      var dm = SITE_MODELS[day - 1];
      return dm ? { title: TAGS[dm] + ' A-items', list: withPart(function (p) { return p.abc === 'A' && p.model === dm; }) } : { title: 'No model count today', list: [] };
    }
    if (day === 1) return { title: 'OK4 (OKAI 400C) A-items', list: withPart(function (p) { return p.abc === 'A' && (p.model === 'OK4' || p.model === 'UNI'); }) };
    if (day === 2) return { title: 'NB3 (Ninebot C1 A300) A-items', list: withPart(function (p) { return p.abc === 'A' && p.model === 'NB3'; }) };
    if (day === 3) return { title: 'NB2 (Ninebot A200) A-items', list: withPart(function (p) { return p.abc === 'A' && p.model === 'NB2'; }) };
    if (day === 4 || day === 5) {
      var pool = withPart(day === 4 ? function (p) { return p.abc === 'B'; } : function (p) { return p.abc === 'C' && p.system === 'FST'; });
      var shelves = {};
      pool.forEach(function (l) { (shelves[shelfOf(l.loc)] = shelves[shelfOf(l.loc)] || []).push(l); });
      var keys = Object.keys(shelves);
      if (!keys.length) return { title: day === 4 ? 'B-items' : 'C-items (fasteners)', list: [] };
      var startedToday = keys.filter(function (k) { return shelves[k].some(function (l) { return l.last_count === today(); }) && shelves[k].some(function (l) { return l.last_count !== today(); }); })[0];
      var oldest = function (k) { return shelves[k].reduce(function (a, l) { var d = l.last_count || '0000'; return d < a ? d : a; }, '9999'); };
      keys.sort(function (a, b) { return oldest(a).localeCompare(oldest(b)) || a.localeCompare(b); });
      var pick = startedToday || keys[0];
      return { title: (day === 4 ? 'B-items' : 'C-items (fasteners)') + ' · shelf ' + pick, list: shelves[pick] };
    }
    return { title: 'Overdue counts', list: bins.filter(function (l) { return daysSince(l.last_count) > (COUNT_EVERY[P[l.sku].abc] || 31); }) };
  }

  function renderCount() {
    var wd = new Date().getDay(), due = dueRounds();
    var day = dayPicked != null ? dayPicked : due.length ? due[0].key : String(wd >= 1 && wd <= 5 ? wd : 0);
    $('schedDay').value = day;
    var s = schedule(day), r = s.plan, isDone;
    if (r) {
      // planned count: boxes not counted since the round opened first, oldest count first
      isDone = function (l) { return (l.last_count || '') >= r.open; };
      var left = r.left.length, all = r.boxes.length;
      $('schedTitle').textContent = s.title;
      $('schedHint').textContent = r.state === 'idle' ? 'Nothing to count yet. Counting starts ' + fmtDay(r.open) + ' (' + planWhen(r.open) + '). ' + all + ' ' + r.unit + ' in this count.' :
        !all ? 'No ' + r.unit + ' set up yet.' :
        (all - left) + ' of ' + all + ' ' + r.unit + ' counted' + (left ? ', ' + left + ' left.' : '. All done ✓') + ' You will not see the system number while counting.' + (left > 60 ? ' Showing the 60 counted longest ago; scan any box to count it.' : '');
      $('schedBar').hidden = r.state === 'idle' || !all;
      $('schedBar').firstChild.style.width = (all ? Math.round((all - left) * 100 / all) : 0) + '%';
      s.list = r.state === 'idle' ? [] : r.left.slice().sort(function (a, b) { return (a.last_count || '').localeCompare(b.last_count || '') || a.loc.localeCompare(b.loc); }).slice(0, 60);
    } else {
      isDone = function (l) { return l.last_count === today(); };
      var done = s.list.filter(isDone).length;
      $('schedBar').hidden = true;
      $('schedTitle').textContent = (dayPicked == null && num(day) === wd ? "Today's count: " : '') + s.title;
      $('schedHint').textContent = s.list.length ? done + ' of ' + s.list.length + ' bins counted today. You will not see the system number while counting.' : 'Nothing to count in this group yet (no bins set up for it).';
      s.list.sort(function (a, b) { return isDone(a) - isDone(b) || a.loc.localeCompare(b.loc); });
    }
    $('schedList').innerHTML = s.list.map(function (l) {
      var p = P[l.sku], did = isDone(l);
      return '<div class="item"><span class="swatch sw-' + esc(p.model) + '"></span><div class="grow"><div class="t1"><span class="mono">' + esc(l.loc) + '</span> · ' + esc(p.name) + '</div><div class="t2">' + (l.type === 'TOTE' ? 'White box · ' : r ? 'Blue bin · ' : '') + 'SKU ' + esc(codeOf(p)) + ' · last counted ' + esc(l.last_count || 'never') + '</div></div>' +
        (did ? '<span class="pill done">Counted ✓</span>' : '<button data-count="' + esc(l.loc) + '" data-csku="' + esc(l.sku) + '">Count</button>') + '</div>';
    }).join('');
    qsa('[data-count]').forEach(function (b) { b.onclick = function () { countLoc(b.dataset.count, b.dataset.csku); }; });

    var rv = snap.counts || [];
    $('reviewN').textContent = rv.length;
    $('reviewList').innerHTML = rv.length ? rv.map(function (c) {
      var p = P[c.sku] || { name: c.sku, model: 'UNI' }, flag = c.counted === '' || c.counted == null;
      return '<div class="item"><span class="swatch sw-' + esc(p.model) + '"></span><div class="grow"><div class="t1"><span class="mono">' + esc(c.loc) + '</span> · ' + esc(p.name) + '</div>' +
        '<div class="t2">' + (flag ? esc(c.counter) + '. Count the bin and enter the real number.' : 'System ' + esc(c.expected) + ' · counted ' + esc(c.counted) + ' · difference <b>' + (num(c.variance) > 0 ? '+' : '') + esc(c.variance) + '</b> · by ' + esc(c.counter) + ' · ' + esc(String(c.ts).slice(0, 10))) + '</div></div>' +
        (isSup() ? '<button class="ok" data-acc="' + esc(c.id) + '">' + (flag ? 'Enter count' : 'Accept') + '</button><button class="no" data-rej="' + esc(c.id) + '">Recount</button>' : '<span class="pill wait">Supervisor</span>') + '</div>';
    }).join('') + (isSup() ? '' : '<p class="hint">A supervisor accepts or rejects these.</p>') : '<p class="hint empty">No differences waiting.</p>';
    qsa('[data-acc]').forEach(function (b) { b.onclick = function () { resolveCount(b.dataset.acc, true); }; });
    qsa('[data-rej]').forEach(function (b) { b.onclick = function () { resolveCount(b.dataset.rej, false); }; });
  }

  function resolveCount(id, accept) {
    var c = (snap.counts || []).filter(function (x) { return String(x.id) === String(id); })[0]; if (!c) return;
    var flag = c.counted === '' || c.counted == null;
    var go = function (counted) {
      api('resolveCount', { id: id, accept: accept, counted: counted, device: cfg.device })
        .then(function () { toast(accept ? 'Stock corrected for ' + c.loc : c.loc + ' sent back for recount', 'good'); return refresh(); })
        .catch(function (e) { toast(e.message, 'bad'); });
    };
    if (accept && flag) {
      modal('<h3>Real count for ' + esc(c.loc) + '</h3><input id="flagN" type="number" inputmode="numeric" class="countBig"><div class="btns"><button class="big" data-x="no">Cancel</button><button class="big ok" data-x="stay" id="flagGo">Set stock</button></div>');
      $('flagGo').onclick = function () { var v = $('flagN').value; if (v === '') return; closeModal(); go(num(v)); };
      return;
    }
    if (!accept) {
      // a rejected difference leaves stock as it is; ask for a fresh count of that bin
      go(); setTimeout(function () { countLoc(c.loc, c.sku); }, 300); return;
    }
    go();
  }

  function scanCount(code) {
    var r = resolve(code), loc = r && r.loc;
    if (r && r.sku) loc = (BY[r.sku] || []).filter(function (l) { return l.type === 'BIN'; })[0];
    if (!loc) { beep(false); toast('Not found: ' + code, 'bad'); return; }
    beep(true);
    if (r && r.sku) return countLoc(loc.loc, loc.sku);
    chooseInBox(loc.loc, function (l) { countLoc(l.loc, l.sku); });
  }

  function countLoc(locId, sku, attempt) {
    var loc = sku ? lk(locId, sku) : lk(locId), part = loc && P[loc.sku]; if (!part) return;
    attempt = attempt || 1;
    var byWeight = part.abc === 'C' && num(part.weight_g) > 0;
    modal(partCard(part, loc, { blind: true }) +
      (attempt > 1 ? '<p style="color:var(--bad);font-weight:700">That does not match the system. Please empty the bin and count again carefully.</p>' : '') +
      '<label class="lbl">How many are in ' + esc(loc.loc) + '?' + (part.abc === 'C' ? ' (use the counting scale)' : '') + '</label>' +
      '<input id="cntN" type="number" inputmode="numeric" class="countBig" min="0">' +
      (byWeight ? '<label class="tog" style="margin-top:8px"><input type="checkbox" id="cntG"> Enter grams from the scale (' + esc(part.weight_g) + ' g per piece)</label>' +
        '<p class="hint" id="cntGHint" style="display:none">Put the parts on the scale without the bin (or tare the empty bin first).</p>' : '') +
      '<div class="btns"><button class="big" data-x="cancel">Cancel</button><button class="big ok" data-x="stay" id="cntGo">Submit count</button></div>');
    var grams = function () { return byWeight && $('cntG').checked; };
    if (byWeight) {
      $('cntG').onchange = function () {
        $('cntN').value = ''; $('cntN').placeholder = grams() ? 'grams' : '';
        $('cntGHint').style.display = grams() ? '' : 'none'; $('cntGHint').textContent = 'Put the parts on the scale without the bin (or tare the empty bin first).';
        $('cntN').focus();
      };
      $('cntN').addEventListener('input', function () {
        if (!grams()) return;
        var n = piecesFromGrams_(this.value, part.weight_g);
        $('cntGHint').textContent = this.value === '' ? '' : this.value + ' g ÷ ' + part.weight_g + ' g = ' + n + ' pieces';
      });
    }
    var send = function () {
      var v = $('cntN').value; if (v === '') return toast(grams() ? 'Enter the grams from the scale' : 'Enter the number you counted', 'bad');
      if (grams()) v = piecesFromGrams_(v, part.weight_g);
      $('cntGo').disabled = true;
      api('count', { id: uid(), loc: loc.loc, sku: loc.sku, counted: num(v), attempt: attempt }).then(function (r) {
        if (r.recount) { beep(false); countLoc(locId, loc.sku, 2); return; }
        closeModal();
        if (r.match) { beep(true); toast(loc.loc + ' · ' + part.name + ' matches ✓', 'good'); }
        else { beep(false); toast(loc.loc + ' saved. Difference sent to the supervisor.', 'bad'); }
        loc.last_count = today();
        refresh();
      }).catch(function (e) { $('cntGo').disabled = false; toast(e.business ? e.message : 'Counting needs a connection. Try again.', 'bad'); });
    };
    $('cntGo').onclick = send;
    $('cntN').addEventListener('keydown', function (e) { if (e.key === 'Enter') send(); });
  }

  /* ---------------- LABELS ---------------- */
  var lbMode = 'BIN', lbSel = {};
  if ($('labelMix')) { $('labelMix').checked = localStorage.getItem('inv.labelMix') !== '0'; $('labelMix').onchange = function () { localStorage.setItem('inv.labelMix', this.checked ? '1' : '0'); }; }
  if ($('labelEdge')) { $('labelEdge').value = localStorage.getItem('inv.labelEdge') || '4'; $('labelEdge').onchange = function () { localStorage.setItem('inv.labelEdge', this.value); }; }
  var LAYOUTS = { '3x8': [3, 8, 70, 37], '3x7': [3, 7, 70, 42.3], '2x7': [2, 7, 99.1, 38.1], '2x4': [2, 4, 99.1, 67.7], roll: [1, 1, 50, 30] };   // roll: small USB label printer, one sticker per label
  $('labelLayout').value = localStorage.getItem('inv.labelLayout') || '3x8'; if (!$('labelLayout').value) $('labelLayout').value = '3x8';
  $('labelLayout').addEventListener('change', function () { localStorage.setItem('inv.labelLayout', this.value); });
  qsa('#labelSeg button').forEach(function (b) {
    b.onclick = function () { lbMode = b.dataset.lb; lbSel = {}; $('labelSearch').value = ''; $('labelNew').checked = false; $('labelAll').checked = false; qsa('#labelSeg button').forEach(function (x) { x.classList.toggle('on', x === b); }); renderLabels(); };
  });
  $('labelSearch').addEventListener('input', renderLabels);
  $('labelNew').addEventListener('change', function () { lbSel = {}; renderLabels(); });
  $('labelAll').onchange = function () { var on = this.checked; (lbMode === 'PART' ? labelPool().slice(0, 300) : labelPool()).forEach(function (l) { lbSel[l.loc] = on; }); renderLabels(); };
  var RACKS = []; for (var rk = 1; rk <= 40; rk++) RACKS.push({ loc: 'R' + ('0' + rk).slice(-2), type: 'RACK' });
  /* Code 128 (set B) barcode as SVG: every phone scanner and USB scanner reads it.  Drawn here, so no internet is needed. */
  var C128 = ['212222','222122','222221','121223','121322','131222','122213','122312','132212','221213','221312','231212','112232','122132','122231','113222','123122','123221','223211','221132','221231','213212','223112','312131','311222','321122','321221','312212','322112','322211','212123','212321','232121','111323','131123','131321','112313','132113','132311','211313','231113','231311','112133','112331','132131','113123','113321','133121','313121','211331','231131','213113','213311','213131','311123','311321','331121','312113','312311','332111','314111','221411','431111','111224','111422','121124','121421','141122','141221','112214','112412','122114','122411','142112','142211','241211','221114','413111','241112','134111','111242','121142','121241','114212','124112','124211','411212','421112','421211','212141','214121','412121','111143','111341','131141','114113','114311','411113','411311','113141','114131','311141','411131','211412','211214','211232','2331112'];
  function code128Svg(text) {
    text = String(text || '').replace(/[^\x20-\x7e]/g, '');
    var codes = [104], sum = 104;
    for (var i = 0; i < text.length; i++) { var v = text.charCodeAt(i) - 32; codes.push(v); sum += v * (i + 1); }
    codes.push(sum % 103); codes.push(106);
    var x = 10, bars = '';
    codes.forEach(function (c) {
      var w = C128[c];
      for (var j = 0; j < w.length; j++) { var n = Number(w[j]); if (j % 2 === 0) bars += '<rect x="' + x + '" y="0" width="' + n + '" height="50"/>'; x += n; }
    });
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (x + 10) + ' 50" preserveAspectRatio="none" shape-rendering="crispEdges"><rect width="' + (x + 10) + '" height="50" fill="#fff"/><g fill="#000">' + bars + '</g></svg>';
  }
  /** One part label: name, "SKU 4000xxx", and the barcode of the SKU. */
  function partLabel(p) {
    var code = codeOf(p);
    var tag = TAGS[p.model] || p.model;
    return '<div class="lab plab c-' + p.model + '"><div class="pn">' + esc(p.name) + '</div><div class="ps">SKU ' + esc(code) + '<span class="pm pm-' + p.model + '">' + esc(tag) + '</span></div><div class="pb">' + code128Svg(code) + '</div></div>';
  }
  function previewRack(loc) {
    var r = RACKS.filter(function (x) { return x.loc === loc; })[0]; if (!r) return;
    modal('<h3 class="formtitle">Rack sign ' + esc(rackNoOf(loc)) + '</h3><div class="pvwrap one"><div class="pvone" style="width:155mm;height:51mm">' + rackSign(r) + '</div></div>' +
      '<p class="hint">155 × 51 mm, 5 per A4 sheet with 5 mm cutting space, shown bigger. Change the model (colour) in the list.</p>' +
      '<label class="lbl">How many stickers of ' + esc(rackNoOf(loc)) + '?</label><div class="stepper"><button type="button" data-step="-1">−</button><input id="prCopies" type="number" inputmode="numeric" min="1" max="50" value="' + rackCopies(loc) + '"><button type="button" data-step="1">+</button></div>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Close</button><button type="button" class="big go" data-x="stay" id="prPrint"><svg class="ic" aria-hidden="true"><use href="#i-labels"/></svg> Print</button></div>');
    var prN = function () { return Math.max(1, Math.min(50, Math.round(num($('prCopies').value)) || 1)); };
    var prUpd = function () { $('prPrint').innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-labels"/></svg> Print ' + prN() + ' sticker' + (prN() > 1 ? 's' : ''); };
    $('prCopies').addEventListener('input', prUpd); qsa('#modalBody .stepper button').forEach(function (b) { b.addEventListener('click', function () { setTimeout(prUpd, 0); }); }); prUpd();
    $('prPrint').onclick = function () { lbCopies[loc] = prN(); save('inv.rackCopies', lbCopies); closeModal(); lbSel = {}; lbSel[loc] = true; $('labelPrint').onclick(); };
    var wrap = document.querySelector('#modalBody .pvwrap'), box = document.querySelector('#modalBody .pvone');
    setTimeout(function () { var k = Math.min(3, (wrap.clientWidth - 6) / box.offsetWidth); box.style.transform = 'scale(' + k + ')'; wrap.style.height = Math.ceil(box.offsetHeight * k + 6) + 'px'; }, 0);
  }
  function previewPart(sku) {
    var p = P[sku]; if (!p) return;
    var L4 = LAYOUTS[$('labelLayout').value], w = L4[2], h = L4[3];
    modal('<h3 class="formtitle">' + esc(p.name) + ' · part label</h3><div class="pvwrap one"><div class="pvone' + (L4 === LAYOUTS.roll ? ' roll' : '') + '" style="width:' + w + 'mm;height:' + h + 'mm">' + partLabel(p) + '</div></div>' +
      '<p class="hint">Real size ' + w + ' × ' + h + ' mm (' + esc($('labelLayout').selectedOptions[0].textContent) + '), shown bigger. Scanning the barcode opens this part.</p>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Close</button><button type="button" class="big go" data-x="stay" id="ppPrint">Print this one</button></div>');
    $('ppPrint').onclick = function () { closeModal(); lbSel = {}; lbSel[p.sku] = true; $('labelPrint').onclick(); };
    var wrap = document.querySelector('#modalBody .pvwrap'), one = document.querySelector('#modalBody .pvone');
    setTimeout(function () { var s = Math.min(3, (wrap.clientWidth - 6) / one.offsetWidth); one.style.transform = 'scale(' + s + ')'; wrap.style.height = Math.ceil(one.offsetHeight * s + 6) + 'px'; }, 0);
  }

  /** A box for the Labels tab.  Boxes are never dropped: an emptied box keeps its code and label (empty: true),
   *  so a damaged sticker can always be printed again. */
  var CODE_TO_MODEL = { C1: 'NB3', A200: 'NB2', OK: 'OK4', UNI: 'UNI' };   // box code prefix -> model (CODE_MODEL is the other way round)
  function labelBox(k) {
    var rows = inBox(k); if (rows.length) return { loc: k, type: rows[0].type, rows: rows, model: P[rows[0].sku].model };
    var any = BOXES[k] || []; if (!any.length) return null;
    var mk = /^([A-Z0-9]+)-[BT]\d/.exec(k);
    return { loc: k, type: any[0].type, rows: [], empty: true, model: (mk && CODE_TO_MODEL[mk[1]]) || 'UNI', printed: any[0].label_printed || '' };
  }
  function labelNotPrinted(b) { return b.empty ? !b.printed : b.rows.some(function (r) { return !r.label_printed; }); }
  /** Rack place printed on a box sticker ("RACK R11 · SHELF 2 · BOX 3"), empty when the box has no place yet. */
  function labelPlace(loc) { var pl = placeOf(loc), sp = pl && rackSpot(rackOn(mapData(), pl.rack)); return pl ? '<div class="lrack">' + (sp === 'DRAWER' ? '🗄 DRAWERS <b>' + esc(rackNoOf(pl.rack)) + '</b> · ROW ' + pl.shelf + ' · NO ' + pl.slot : (sp === 'WALL' ? '▦ WALL <b>' : '📍 RACK <b>') + esc(rackNoOf(pl.rack)) + '</b> · SHELF ' + pl.shelf + ' · BOX ' + pl.slot) + '</div>' : ''; }
  function emptyLabel(b) {
    var m = MODELS[b.model] || { name: '' }, tote = b.type === 'TOTE';
    return '<div class="lab' + (tote ? ' tote' : '') + ' c-' + b.model + '"><div class="lh"><span>' + (tote ? 'WHITE BOX · ' : '') + esc(m.name || '') + '</span><span>' + esc(b.loc) + '</span></div>' +
      '<div class="lb"><div class="lq">' + qrSvg(b.loc) + '</div><div class="lt"><div><div class="lname">Empty box</div><div class="lsku">' + esc(b.loc) + '</div>' + labelPlace(b.loc) + '</div>' +
      (tote ? '<div><div class="tmeta">EXACT QUANTITY</div><div class="tq">____</div></div><div class="sealbox">Seal broken on ____/____/______ by __________</div>' : '') + '</div></div></div>';
  }
  var lbRack = '';   // "Rack + parts": the rack whose box labels are printed together
  function rkboxPool() {
    var m = mapData(); if (!lbRack || !rackOn(m, lbRack)) { var lr = localStorage.getItem('inv.lastRack'); lbRack = lr && rackOn(m, lr) ? lr : (m.racks[0] || {}).id || ''; }
    var occ = rackOcc(lbRack), out = [];
    Object.keys(occ).sort(function (a, b) { var x = a.split('/').map(Number), y = b.split('/').map(Number); return y[0] - x[0] || x[1] - y[1]; }).forEach(function (k) { var b = labelBox(occ[k]); if (b) { b.spot = k; out.push(b); } });
    return out;
  }
  function labelPool() {
    var q = $('labelSearch').value.trim().toLowerCase();
    if (lbMode === 'RKBOX') { var rp = rkboxPool(); return rp.filter(function (b) { return b.type !== 'TOTE'; }).concat(rp.filter(function (b) { return b.type === 'TOTE'; })); }
    if (lbMode === 'RACK') {   // by the rack NUMBER people see (printed on the sign); racks on the map first, in order 1, 2, 3 …
      var mm = mapData(), on = racksSorted(mm).map(function (r) { return { loc: r.id, no: String(rackNo(r)) }; });
      var off = RACKS.filter(function (x) { return !rackOn(mm, x.loc); }).map(function (x) { return { loc: x.loc, no: x.loc, off: true }; });
      var digits = function (t) { var d = /^r?\s*0*(\d+)$/i.exec(String(t).trim()); return d ? d[1] : null; };
      var qd = digits(q);
      return (on.length ? on : off).filter(function (r) {   // only the racks on your map (all 40 numbers when there is no map yet)
        if (!q) return true;
        if (qd) return digits(r.no) === qd;   // "R13", "r13" or "13": exactly rack number 13
        return r.no.toLowerCase().indexOf(q) >= 0;
      });
    }
    if (lbMode === 'CARTON') {   // shipment cartons (CT-…) that still hold parts
      var cw = q ? q.split(/\s+/) : [];
      return cartonsNow().filter(function (c) {
        if (!(c.pcs > 0)) return false;
        if ($('labelNew').checked && c.rows.every(function (r) { return !!r.label_printed; })) return false;
        var hay = (c.loc + ' ' + c.doc + ' ' + siteText(c.st) + ' ' + c.rows.map(function (r) { var p = P[r.sku]; return p.name + ' ' + codeOf(p); }).join(' ')).toLowerCase();
        return cw.every(function (w) { return hay.indexOf(w) >= 0; });
      }).sort(function (a, b) { return a.loc.localeCompare(b.loc, undefined, { numeric: true }); });
    }
    if (lbMode === 'PART') {
      var words = q ? q.split(/\s+/) : [], stockOnly = $('labelNew').checked, order = { OK4: 0, NB3: 1, NB2: 2, SN1: 2.5, UNI: 3 };
      return snap.parts.filter(function (p) {
        if (stockOnly && !(stockOf(p.sku).total > 0)) return false;
        if (!words.length) return true;
        var hay = (p.name + ' ' + p.sku + ' ' + (p.ns_sku || '') + ' ' + codeOf(p) + ' ' + (MODEL_TAG[p.model] || '') + ' ' + p.model).toLowerCase();
        return words.every(function (w) { return hay.indexOf(w) >= 0; });
      }).sort(function (a, b) { return (order[a.model] - order[b.model]) || a.name.localeCompare(b.name); })
        .map(function (p) { return { loc: p.sku, part: p }; });
    }
    return Object.keys(BOXES).map(function (k) { return labelBox(k); })
      .filter(function (b) {
        if (!b || b.type !== lbMode) return false;
        if ($('labelNew').checked && !labelNotPrinted(b)) return false;
        if (!q) return true;
        return (b.loc + ' ' + (b.empty ? 'empty ' + MODEL_TAG[b.model] : '') + ' ' + b.rows.map(function (l) { var p = P[l.sku]; return p.sku + ' ' + p.ns_sku + ' ' + p.name + ' ' + p.model; }).join(' ')).toLowerCase().indexOf(q) >= 0;
      }).sort(function (a, b) { return a.loc.localeCompare(b.loc, undefined, { numeric: true }); });
  }
  function renderLabels() {
    var rkb = lbMode === 'RKBOX';
    $('lbRackPick').innerHTML = rkb ? (function () {
      var m = mapData(), racks = m.racks.slice().sort(rackCmp);
      labelPool();   // picks the rack
      return '<label class="lbl">Rack · all its box labels on one print</label><div class="rsrow">' + racks.map(function (x) { return '<button type="button" class="rs' + (x.id === lbRack ? ' on' : '') + '" data-lbr="' + esc(x.id) + '" style="border-color:' + mkCol(rackModelOf(x)) + '">' + esc(rackNo(x)) + '</button>'; }).join('') + '</div>';
    })() : '';
    // nothing is ticked for you, and ticks stay when you switch racks: tick 1 on R01, 2 on R05 ... and print them together
    qsa('#lbRackPick [data-lbr]').forEach(function (b) { b.onclick = function () { lbRack = b.dataset.lbr; renderLabels(); }; });
    var lbRow = document.querySelector('#lbRackPick .rsrow'), lbOn = lbRow && lbRow.querySelector('.rs.on');   // keep the chosen rack in view (the row is rebuilt on every tap)
    if (lbOn) lbRow.scrollLeft += lbOn.getBoundingClientRect().left - lbRow.getBoundingClientRect().left - (lbRow.clientWidth - lbOn.offsetWidth) / 2;
    if (rkb) { var tk = Object.keys(lbSel).filter(function (k) { return lbSel[k] && BOXES[k]; }), here = rkboxPool().map(function (x) { return x.loc; }), other = tk.filter(function (k) { return here.indexOf(k) < 0; });
      if (other.length) $('lbRackPick').insertAdjacentHTML('beforeend', '<p class="hint">☑ Also ticked on other racks: <b class="mono">' + other.map(esc).join(', ') + '</b> <button type="button" class="pvbtn" id="lbClrAll">Untick all</button></p>');
      if ($('lbClrAll')) $('lbClrAll').onclick = function () { lbSel = {}; renderLabels(); }; }
    $('labelNewTxt').textContent = lbMode === 'PART' ? 'Only parts in stock' : 'Only labels not printed yet';
    var ct = lbMode === 'CARTON';
    $('labelNew').parentNode.style.display = lbMode === 'RACK' || rkb ? 'none' : '';
    $('labelLayout').style.display = lbMode === 'BIN' || lbMode === 'PART' || rkb || ct ? '' : 'none';
    $('labelEdge').style.display = $('labelLayout').style.display;
    $('lbSet').style.display = $('labelLayout').style.display === 'none' && !rkb ? 'none' : '';
    $('lbSetTxt').textContent = $('labelLayout').selectedOptions[0].textContent.split(' (')[0] + ' · edge ' + $('labelEdge').value + ' mm';
    $('labelRoll').style.display = $('labelRollHint').style.display = lbMode === 'BIN' || lbMode === 'PART' || ct ? '' : 'none';
    var pool = labelPool();
    var n = Object.keys(lbSel).filter(function (k) { return lbSel[k]; }).length;
    if (lbMode === 'PART') {
      var show = pool.slice(0, 300);
      $('labelList').innerHTML = (pool.length ? show.map(function (r) {
        var p = r.part;
        return '<label class="item"><input type="checkbox" style="width:auto" data-lb="' + esc(p.sku) + '"' + (lbSel[p.sku] ? ' checked' : '') + '><span class="pbarp">' + code128Svg(codeOf(p)) + '</span>' +
          '<span class="swatch sw-' + esc(p.model) + '" style="height:22px"></span><div class="grow"><div class="t1">' + esc(p.name) + '</div><div class="t2">SKU ' + esc(codeOf(p)) + ' · ' + esc(MODEL_TAG[p.model] || p.model) + ' · ' + stockOf(p.sku).total + ' in stock</div></div>' +
          '<button type="button" class="pvbtn" data-pp="' + esc(p.sku) + '"><svg class="ic" aria-hidden="true"><use href="#i-eye"/></svg> Preview</button></label>';
      }).join('') : '<p class="hint empty">No parts match.</p>') + (pool.length > show.length ? '<p class="hint">Showing 300 of ' + pool.length + '. Search to narrow down, or "Select all shown" and print in batches.</p>' : '');
      qsa('[data-lb]', $('labelList')).forEach(function (c) { c.onchange = function () { lbSel[c.dataset.lb] = c.checked; $('labelPrint').textContent = 'Print selected labels (' + Object.keys(lbSel).filter(function (k) { return lbSel[k]; }).length + ')'; }; });
      qsa('#labelList [data-pp]').forEach(function (b) { b.onclick = function (e) { e.preventDefault(); e.stopPropagation(); previewPart(b.dataset.pp); }; });
      $('labelPrint').textContent = 'Print selected labels (' + n + ')';
      return;
    }
    if (ct) {
      $('labelList').innerHTML = pool.length ? pool.map(function (c) {
        return '<label class="item"><input type="checkbox" style="width:auto" data-lb="' + esc(c.loc) + '"' + (lbSel[c.loc] ? ' checked' : '') + '><span class="lqrp" data-qr="' + esc(c.loc) + '"></span><div class="grow"><div class="t1"><span class="mono">' + esc(c.loc) + '</span> · ' + esc(siteText(c.st)) + '</div><div class="t2">' + esc(cartonDoc(c)) + ' · ' + c.pcs + ' pcs · ' + esc(c.rows.map(function (r) { return P[r.sku].name + ' (' + num(r.qty) + ')'; }).join(', ')) + '</div><div class="t2" data-pkn="' + esc(c.loc) + '">' + packTxt(c) + '</div>' +
          (c.rows.some(function (r) { return !r.label_printed; }) ? '<span class="pill err">Not printed yet</span>' : '<span class="pill done">Printed ' + esc(c.rows[0].label_printed) + ' · reprint any time</span>') + '</div>' +
          '<label class="rkcp" title="Packed in small boxes? Pieces in each box: one sticker per box">pcs per box <input type="number" min="1" inputmode="numeric" data-pk="' + esc(c.loc) + '" value="' + esc(packOf(c.loc) || '') + '" placeholder="-"></label></label>';
      }).join('') : '<p class="hint empty">No cartons with parts. They appear here after <b>＋ Receive a shipment</b> in the Shipments tab.</p>';
      qsa('[data-lb]', $('labelList')).forEach(function (c) { c.onchange = function () { lbSel[c.dataset.lb] = c.checked; $('labelPrint').textContent = 'Print selected labels (' + Object.keys(lbSel).filter(function (k) { return lbSel[k]; }).length + ')'; }; });
      $('labelPrint').textContent = 'Print selected labels (' + n + ')';
      qsa('#labelList [data-pk]').forEach(function (inp) {
        inp.onclick = function (e) { e.stopPropagation(); };
        inp.onchange = function () { var v = Math.round(num(inp.value)); packSave(inp.dataset.pk, v); };   // shared with every device
        inp.oninput = function () { var v = Math.round(num(inp.value)); ctPack[inp.dataset.pk] = v > 0 ? v : 0; save('inv.ctPack', ctPack);
          var c = pool.filter(function (x) { return x.loc === inp.dataset.pk; })[0], t = document.querySelector('#labelList [data-pkn="' + CSS.escape(inp.dataset.pk) + '"]'); if (c && t) t.textContent = packTxt(c); };
      });
      fillQrs();
      qsa('#labelList [data-qr]').forEach(function (el) { el.onclick = null; });
      return;
    }
    if (lbMode === 'RACK') {
      $('labelList').innerHTML = pool.map(function (r) {
        var n = snap.locations.filter(function (l) { return normLoc_(l.loc).indexOf(r.loc + '-') === 0; }).length;
        return '<label class="item rk-' + (mkParts(rackModel[r.loc])[0] || 'none') + '"><input type="checkbox" style="width:auto" data-lb="' + r.loc + '"' + (lbSel[r.loc] ? ' checked' : '') + '><div class="grow"><div class="t1"><span class="rsno">Rack ' + esc(r.no || rackNoOf(r.loc)) + '</span></div><div class="t2">' + (function () { var bx = Object.keys(rackOcc(r.loc)).length; return bx + ' box' + (bx === 1 ? '' : 'es') + ' on this rack'; })() + '</div></div><label class="rkcp" title="How many stickers of this rack">× <input type="number" min="1" max="50" inputmode="numeric" data-cp="' + r.loc + '" value="' + rackCopies(r.loc) + '"></label><select class="rksel" data-rm="' + r.loc + '">' + RACK_MODELS.map(function (x) { return '<option value="' + x[0] + '"' + ((rackModel[r.loc] || '') === x[0] ? ' selected' : '') + '>' + x[1] + '</option>'; }).join('') + '</select><button type="button" class="pvbtn" data-pr="' + r.loc + '"><svg class="ic" aria-hidden="true"><use href="#i-eye"/></svg> Preview</button></label>';
      }).join('');
      qsa('[data-lb]', $('labelList')).forEach(function (c) { c.onchange = function () { lbSel[c.dataset.lb] = c.checked; $('labelPrint').textContent = 'Print selected signs (' + Object.keys(lbSel).filter(function (k) { return lbSel[k]; }).length + ')'; }; });
      qsa('#labelList [data-pr]').forEach(function (b) { b.onclick = function (e) { e.preventDefault(); e.stopPropagation(); previewRack(b.dataset.pr); }; });
      qsa('#labelList [data-cp]').forEach(function (inp) {
        inp.onclick = function (e) { e.stopPropagation(); };
        inp.oninput = function () { var v = Math.max(1, Math.min(50, Math.round(num(inp.value)) || 1)); lbCopies[inp.dataset.cp] = v; save('inv.rackCopies', lbCopies); };
      });
      qsa('#labelList [data-rm]').forEach(function (sel) {
        sel.onclick = function (e) { e.stopPropagation(); };
        sel.onchange = function () { if (sel.value) rackModel[sel.dataset.rm] = sel.value; else delete rackModel[sel.dataset.rm]; save('inv.rackModel', rackModel); renderLabels(); };
      });
      $('labelPrint').textContent = 'Print selected signs (' + n + ')';
      return;
    }
    var nb = needLabel(), segN = { BIN: 0, TOTE: 0 };
    nb.forEach(function (k) { segN[kindOf(k)]++; });
    qsa('#labelSeg button').forEach(function (x) {
      var base = { BIN: 'Bin labels', TOTE: 'White box labels', PART: 'Parts labels', RACK: 'Rack signs', RKBOX: 'Rack + parts', CARTON: 'Carton labels' }[x.dataset.lb];
      x.textContent = base + (segN[x.dataset.lb] ? ' (' + segN[x.dataset.lb] + ' new)' : '');
    });
    var grpHead = function (b, i) {   // "Rack + parts": a line and a heading between the blue bins and the white boxes
      if (lbMode !== 'RKBOX') return '';
      var t = b.type === 'TOTE' ? 'TOTE' : 'BIN'; if (i > 0 && (pool[i - 1].type === 'TOTE' ? 'TOTE' : 'BIN') === t) return '';
      var n = pool.filter(function (x) { return (x.type === 'TOTE' ? 'TOTE' : 'BIN') === t; }).length;
      return '<div class="lbgroup g-' + t + '"><b>' + (t === 'TOTE' ? '⬜ White boxes' : '🟦 Blue bins') + '</b><span>' + n + ' label' + (n === 1 ? '' : 's') + (t === 'TOTE' ? ' · printed on their own sheet' : ' · sticker sheet') + '</span><button type="button" class="pvbtn" data-lbg="' + t + '">☑ Tick all</button><button type="button" class="pvbtn" data-lbg0="' + t + '">☐ None</button></div>';
    };
    $('labelList').innerHTML = pool.length ? pool.map(function (b, i) {
      return grpHead(b, i) + (function () {
      if (b.empty) return '<label class="item"><input type="checkbox" style="width:auto" data-lb="' + esc(b.loc) + '"' + (lbSel[b.loc] ? ' checked' : '') + '><span class="lqrp" data-qr="' + esc(b.loc) + '"></span><span class="swatch sw-' + esc(b.model) + '" style="height:22px"></span><div class="grow"><div class="t1"><span class="mono">' + esc(b.loc) + '</span> · <i>empty now</i></div><div class="t2">Label kept, reprint any time · qty 0</div></div>' +
        '<button type="button" class="pvbtn" data-pv="' + esc(b.loc) + '"><svg class="ic" aria-hidden="true"><use href="#i-eye"/></svg> Preview</button><button type="button" class="pvbtn" data-wh="' + esc(b.loc) + '"><svg class="ic" aria-hidden="true"><use href="#i-pin"/></svg> Where</button>' + (b.printed ? '<span class="pill done">Printed ' + esc(b.printed) + '</span>' : '<span class="pill err">Not printed yet</span>') + '</label>';
      var p = P[b.rows[0].sku], mixed = b.rows.length > 1;
      return '<label class="item"><input type="checkbox" style="width:auto" data-lb="' + esc(b.loc) + '"' + (lbSel[b.loc] ? ' checked' : '') + '><span class="lqrp" data-qr="' + esc(b.loc) + '" title="Tap to see the QR code big"></span><span class="swatch sw-' + esc(p.model) + '" style="height:22px"></span><div class="grow"><div class="t1"><span class="mono">' + esc(b.loc) + '</span> · ' +
        (mixed ? 'Mixed box · ' + b.rows.length + ' parts' : esc(p.name)) + '</div><div class="t2">' +
        (mixed ? esc(b.rows.map(function (l) { return P[l.sku].name + ' (' + num(l.qty) + ')'; }).join(', ')) : 'SKU ' + esc(codeOf(p)) + (b.type === 'TOTE' ? ' · qty ' + num(b.rows[0].qty) : '')) + '</div></div>' +
        '<button type="button" class="pvbtn" data-pv="' + esc(b.loc) + '"><svg class="ic" aria-hidden="true"><use href="#i-eye"/></svg> Preview</button><button type="button" class="pvbtn" data-wh="' + esc(b.loc) + '"><svg class="ic" aria-hidden="true"><use href="#i-pin"/></svg> Where</button>' +
        (b.rows.some(function (r) { return !r.label_printed; }) ? '<span class="pill err">Not printed yet</span>' : '<span class="pill done">Printed ' + esc(b.rows[0].label_printed) + ' · reprint</span>') + '</label>';
      })();
    }).join('') : lbMode === 'RKBOX' ? '<p class="hint empty">No boxes on this rack yet.</p>' : '<p class="hint">' + ($('labelNew').checked ? 'All ' + (lbMode === 'BIN' ? 'blue bin' : 'white box') + ' labels are printed. Untick "Only labels not printed yet" to print one again.' : 'No ' + (lbMode === 'BIN' ? 'blue bins' : 'white boxes') + ' set up yet. They appear here after Add stock.') + '</p>';
    qsa('[data-lb]', $('labelList')).forEach(function (c) { c.onchange = function () { lbSel[c.dataset.lb] = c.checked; $('labelPrint').textContent = 'Print selected labels (' + Object.keys(lbSel).filter(function (k) { return lbSel[k]; }).length + ')'; }; });
    $('labelPrint').textContent = 'Print selected labels (' + n + ')';
    qsa('#labelList [data-lbg], #labelList [data-lbg0]').forEach(function (bt) { bt.onclick = function (e) {
      e.preventDefault(); var t = bt.dataset.lbg || bt.dataset.lbg0, on = !!bt.dataset.lbg;
      pool.forEach(function (x) { if ((x.type === 'TOTE' ? 'TOTE' : 'BIN') === t) lbSel[x.loc] = on; }); renderLabels();
    }; });
    fillQrs();
    qsa('#labelList [data-wh]').forEach(function (b) { b.onclick = function (e) { e.preventDefault(); e.stopPropagation(); whereBox(b.dataset.wh); }; });
    qsa('#labelList [data-pv]').forEach(function (b) { b.onclick = function (e) { e.preventDefault(); e.stopPropagation(); previewOne(b.dataset.pv); }; });
  }
  /** Draws the QR code of every box in the Labels list (the code is the box code, e.g. C1-T001). Tap one to see it big. */
  function fillQrs() {
    var els = qsa('#labelList [data-qr]'); if (!els.length) return;
    loadScript(QR_LIB).then(function () {
      var tries = 0, go = function () {
        if (!window.qrcode) { if (tries++ < 20) setTimeout(go, 150); return; }
        qsa('#labelList [data-qr]').forEach(function (el) {
          if (!el.innerHTML) el.innerHTML = qrSvg(el.dataset.qr);
          el.onclick = function (e) { e.preventDefault(); e.stopPropagation(); previewOne(el.dataset.qr); };
        });
      };
      go();
    }).catch(function () {
      qsa('#labelList [data-qr]').forEach(function (el) { el.textContent = 'QR'; el.classList.add('off'); });
    });
  }
  function bigQr(loc) {
    var rows = inBox(loc);
    modal('<h3 class="formtitle mono" style="text-align:center">' + esc(loc) + '</h3><div class="qrbig">' + qrSvg(loc) + '</div>' +
      '<p class="hint" style="text-align:center">' + KIND[kindOf(loc)].name + ' · ' + esc(rows.map(function (l) { return P[l.sku].name + ' (' + num(l.qty) + ')'; }).join(', ')) + '</p>' +
      '<p class="hint" style="text-align:center">This QR code goes on the printed label. Scanning it opens this box.</p>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Close</button><button type="button" class="big ok" data-x="stay" id="qrSticker">See the sticker</button></div>');
    $('qrSticker').onclick = function () { previewOne(loc); };
  }
  function qrSvg(text) {
    if (!window.qrcode) return '';
    var q = qrcode(0, 'M'); q.addData(text); q.make();
    return q.createSvgTag({ cellSize: 2, margin: 0, scalable: true });
  }
  /** The sticker pages (A4) as HTML: blue-bin labels on the chosen sheet layout, white-box labels two per page,
   *  rack signs two per page.  Used for printing and for the on-screen preview. */
  /* Rack signs: 155 x 55 mm, 5 per A4 portrait.  Each rack can be given a model; the sign then has that model's
   * colour (C1 orange, 400C blue, A200 green, Universal grey).  The choice is saved on this device. */
  var rackModel = load('inv.rackModel', {});
  var RACK_MODELS = SITE !== 'UAE' ? [['', 'No model']].concat(modelList()) : [['', 'No model'], ['NB3', 'C1'], ['OK4', '400C'], ['NB2', 'A200'], ['UNI', 'Universal'], ['NB3+OK4', 'Mixed C1 + 400C'], ['NB3+NB2', 'Mixed C1 + A200'], ['OK4+NB2', 'Mixed 400C + A200'], ['NB3+OK4+NB2', 'Mixed C1 + 400C + A200']];
  function rackSign(r) {
    var mr = typeof mapData === 'function' ? rackOn(mapData(), r.loc) : null, m = rackModel[r.loc] || (mr && mr.model) || '', a = mkParts(m), tag = TAGS[m] || '';
    if (a.length > 1) {   // mixed rack: colour bands of each model, all models named
      var PC = { NB3: '#ff5000', OK4: '#003cc8', NB2: '#008c32', UNI: '#8a929e', SN1: '#6a2bd9' };   // strong print colours
      var bg = 'linear-gradient(90deg,' + a.map(function (x, i) { return PC[x] + ' ' + (i * 100 / a.length) + '% ' + ((i + 1) * 100 / a.length) + '%'; }).join(',') + ')';
      return '<div class="lab racksign rk-mix" style="background:' + bg + ';border-color:#14181f"><div class="rs-k">RACK</div><div class="rs-n">' + esc(rackNo(mr) || r.loc) + '</div>' +
        '<div class="rs-m"><b>MIXED</b><span>' + esc(a.map(function (x) { return MAP_TAG[x]; }).join(' + ')) + '</span></div></div>';
    }
    return '<div class="lab racksign rk-' + (m || 'none') + '"><div class="rs-k">RACK</div><div class="rs-n">' + esc(rackNo(mr) || r.loc) + '</div>' +
      (tag ? '<div class="rs-m"><b>' + tag + '</b><span>' + esc((MODELS[m] || {}).name || '') + '</span></div>' : '') + '</div>';
  }
  function rackPages(signs) {
    var sh = '';
    for (var si = 0; si < signs.length; si += 5) {
      sh += '<div class="page" style="padding:11mm 27.5mm;grid-template-columns:155mm;grid-template-rows:repeat(5,51mm);row-gap:5mm">' + signs.slice(si, si + 5).map(rackSign).join('') + cutLines(210, 297, [25, 185], [8.5, 64.5, 120.5, 176.5, 232.5, 288.5]) + '</div>';
    }
    return sh;
  }
  // pieces per small box: shared setting 'ctPack' {CT-0001: 50}, so every device prints the same stickers; this device's own entries fill gaps until saved
  var ctPack = load('inv.ctPack', {});
  function packAll() {
    var row = (snap.settings || []).filter(function (r) { return r.key === 'ctPack'; })[0], v = {};
    try { v = row ? JSON.parse(row.value) || {} : {}; } catch (e) { v = {}; }
    return Object.assign({}, v, ctPack);   // this device's not-yet-saved edits win (0 = cleared)
  }
  function packOf(loc) { return packAll()[loc]; }
  function packSave(loc, v) {
    var all = packAll(); if (v > 0) all[loc] = v; else delete all[loc];
    Object.keys(all).forEach(function (k) { if (!BOXES[k] || !(all[k] > 0)) delete all[k]; });   // only cartons that still exist
    var json = JSON.stringify(all);
    return api('saveSetting', { key: 'ctPack', value: json }).then(function () {
      var row = (snap.settings = snap.settings || []).filter(function (x) { return x.key === 'ctPack'; })[0];
      if (row) row.value = json; else snap.settings.push({ key: 'ctPack', value: json, by: cfg.user });
      delete ctPack[loc]; save('inv.ctPack', ctPack);
    }).catch(function (e) { toast(e.code === 'ROLE' ? 'Saved on this phone only: a supervisor can save it for everyone.' : /Unknown setting/.test(e.message || '') ? 'Saved on this device only: the server needs the new backend files.' : (e.business ? e.message : 'Saved on this device only (no connection).'), 'bad'); });
  }
  /** A carton packed in small boxes of N: one sticker per box (the last box gets what is left). */
  function cartonBoxes(c) {
    var pk = packOf(c.loc); if (!(pk > 0) || pk >= c.pcs) return [c];
    var n = Math.ceil(c.pcs / pk), out = [];
    for (var i = 0; i < n; i++) out.push(Object.assign({}, c, { boxNo: i + 1, boxOf: n, boxPcs: i < n - 1 ? pk : c.pcs - pk * (n - 1) }));
    return out;
  }
  function packTxt(c) { var b = cartonBoxes(c); return b.length > 1 ? '→ ' + b.length + ' stickers, one per small box' : '→ 1 sticker'; }
  function cartonDoc(c) { return /OPENING-/.test(c.doc) ? 'Old stock' : c.doc; }
  /** Shipment carton sticker: QR + big CT code, where it is kept, the order it came on and how many pieces. */
  function cartonLabel(c) {
    var p = c.rows[0] && P[c.rows[0].sku], mdl = p ? p.model : 'UNI', models = {}; c.rows.forEach(function (r) { models[P[r.sku].model] = 1; });
    return '<div class="lab c-' + (Object.keys(models).length > 1 ? 'UNI' : mdl) + '"><div class="lh"><span>' + (c.boxOf ? 'BOX ' + c.boxNo + '/' + c.boxOf : 'CARTON') + '</span><span>' + (c.st.site === 'AUH' ? 'ABU DHABI' + (c.st.pallet ? ' P' + esc(c.st.pallet) : '') : 'WORKSHOP') + '</span></div>' +
      '<div class="lb"><div class="lq">' + qrSvg(c.loc) + '</div><div class="lt"><div class="lsku">' + esc(c.loc) + '</div>' +
      '<div class="lname">' + esc(cartonDoc(c)) + '</div><div class="lloc">' + (c.boxOf ? c.boxPcs : c.pcs) + ' pcs</div></div></div></div>';
  }
  function binLabel(b) {
    if (b.empty) return emptyLabel(b);
    var p = P[b.rows[0].sku], m = MODELS[p.model], mixed = b.rows.length > 1;
    return '<div class="lab c-' + p.model + '"><div class="lh"><span>' + esc(m.name) + '</span><span>' + (mixed ? 'MIXED · ' + b.rows.length : esc(p.system) + ' · ' + esc(p.abc)) + '</span></div>' +
      '<div class="lb"><div class="lq">' + qrSvg(b.loc) + '</div><div class="lt">' +
      (mixed ? '<div class="lname lmix">' + b.rows.map(function (l) { return esc(P[l.sku].name); }).join(' · ') + '</div>'
             : '<div class="lsku">' + esc(codeOf(p)) + '</div><div class="lname">' + esc(p.name) + '</div>') +
      '<div class="lloc">' + esc(b.loc) + '</div>' + labelPlace(b.loc) + '</div></div></div>';
  }
  function toteLabel(b) {
    if (b.empty) return emptyLabel(b);
    var l = b.rows[0], p = P[l.sku], m = MODELS[p.model];
    if (b.rows.length > 1) {
      return '<div class="lab tote c-' + p.model + '"><div class="lh"><span>MIXED BOX · ' + esc(m.name) + '</span><span>' + esc(b.loc) + '</span></div>' +
        '<div class="lb"><div class="lq">' + qrSvg(b.loc) + '</div><div class="lt"><div class="lmixlist">' + b.rows.map(function (x) {
          return '<div><b>' + num(x.qty) + '</b> × ' + esc(P[x.sku].name) + ' <span>' + esc(codeOf(P[x.sku])) + '</span></div>';
        }).join('') + '</div>' + labelPlace(b.loc) + '<div class="tmeta">Packed ' + esc(today()) + '</div></div></div></div>';
    }
    return '<div class="lab tote c-' + p.model + '"><div class="lh"><span>SEALED BULK · ' + esc(m.name) + '</span><span>' + esc(l.loc) + '</span></div>' +
      '<div class="lb"><div class="lq">' + qrSvg(l.loc) + '</div><div class="lt"><div><div class="lname">' + esc(p.name) + '</div><div class="lsku">' + esc(codeOf(p)) + '</div>' + labelPlace(l.loc) + '</div>' +
      '<div><div class="tmeta">EXACT QUANTITY</div><div class="tq">' + num(l.qty) + '</div><div class="tmeta">Sealed ' + esc(l.sealed_date || today()) + (l.notes ? ' · ' + esc(l.notes) : '') + '</div></div>' +
      '<div class="sealbox">Seal broken on ____/____/______ by __________</div></div></div></div>';
  }
  /** Cut lines for a paper trimmer: thin dashed lines from edge to edge of the sheet, only in the white space
   *  between stickers, so you can line the blade up at both ends of the paper.  xs / ys in mm. */
  function cutLines(W, H, xs, ys) {
    var o = '<svg class="cutl" viewBox="0 0 ' + W + ' ' + H + '" style="width:' + W + 'mm;height:' + H + 'mm" xmlns="http://www.w3.org/2000/svg">';
    var ln = function (x1, y1, x2, y2) { return '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="#444" stroke-width=".25" stroke-dasharray="2 1.2"/>'; };
    xs.forEach(function (x) { if (x > .5 && x < W - .5) o += ln(x, 0, x, H); });
    ys.forEach(function (y) { if (y > .5 && y < H - .5) o += ln(0, y, W, y); });
    return o + '</svg>';
  }
  function gridCuts(padT, padL, cols, rows, w, h, W, H) {
    var xs = [], ys = [], i;
    for (i = 0; i <= cols; i++) xs.push(padL + i * w);
    for (i = 0; i <= rows; i++) ys.push(padT + i * h);
    return cutLines(W, H, xs, ys);
  }
  function labelPages(kind, chosen) {
    var html = '';
    document.documentElement.style.setProperty('--edge', (Number(localStorage.getItem('inv.labelEdge') || 4)) + 'mm');
    if (kind === 'RKBOX') {
      var bins = chosen.filter(function (b) { return b.type !== 'TOTE'; }), totes = chosen.filter(function (b) { return b.type === 'TOTE'; });
      if (localStorage.getItem('inv.labelMix') === '0' || $('labelLayout').value === 'roll' || !bins.length || !totes.length) return labelPages('BIN', bins) + labelPages('TOTE', totes);
      // ♻ save paper: the white box labels first; the small bin labels go into the free quarters of their last page, the rest on bin sheets
      var Lm = LAYOUTS[$('labelLayout').value] || LAYOUTS['3x8'], bw = Lm[2], bh = Lm[3], fc = Math.max(1, Math.floor(148.5 / bw)), fr = Math.max(1, Math.floor(105 / bh)), perQ = fc * fr;
      var full = Math.floor(totes.length / 4) * 4, out = full ? labelPages('TOTE', totes.slice(0, full)) : '', last = totes.slice(full), bi = 0;
      if (last.length) {
        var cells = last.map(toteLabel);
        for (var q = last.length; q < 4; q++) {
          var part = bins.slice(bi, bi + perQ); bi += part.length;
          cells.push('<div class="binfill" style="grid-template-columns:repeat(' + fc + ',' + bw + 'mm);grid-template-rows:repeat(' + fr + ',' + bh + 'mm)">' + part.map(binLabel).join('') + '</div>');
        }
        out += '<div class="page land" style="grid-template-columns:148.5mm 148.5mm;grid-template-rows:105mm 105mm">' + cells.join('') + gridCuts(0, 0, 2, 2, 148.5, 105, 297, 210) + '</div>';
      }
      return out + labelPages('BIN', bins.slice(bi));
    }
    if (kind === 'BIN' || kind === 'PART' || kind === 'CARTON') {
      var lay = rollOnce ? 'roll' : $('labelLayout').value; rollOnce = false;   // the label printer button prints roll stickers whatever the dropdown says
      var L4 = LAYOUTS[lay], cols = L4[0], rows = L4[1], w = L4[2], h = L4[3], per = cols * rows;
      var one = function (r) { return kind === 'PART' ? partLabel(r.part) : kind === 'CARTON' ? cartonLabel(r) : binLabel(r); };
      if (lay === 'roll') return chosen.map(function (r) { return '<div class="page roll">' + one(r) + '</div>'; }).join('');
      var padT = Math.max(0, (297 - rows * h) / 2), padL = Math.max(0, (210 - cols * w) / 2);
      for (var i = 0; i < chosen.length; i += per) {
        html += '<div class="page" style="padding:' + padT + 'mm ' + padL + 'mm;grid-template-columns:repeat(' + cols + ',' + w + 'mm);grid-template-rows:repeat(' + rows + ',' + h + 'mm)">' +
          chosen.slice(i, i + per).map(function (r, k) {   // outer columns: stay clear of the paper edge the printer cannot reach
            var h0 = one(r), c = k % cols;
            return c === 0 ? h0.replace('class="lab', 'class="lab edgeL') : c === cols - 1 ? h0.replace('class="lab', 'class="lab edgeR') : h0;
          }).join('') + gridCuts(padT, padL, cols, rows, w, h, 210, 297) + '</div>';
      }
    } else {
      // white box labels: A4 landscape, 2 x 2 stickers of 148.5 x 105 mm
      for (var j = 0; j < chosen.length; j += 4) html += '<div class="page land" style="grid-template-columns:148.5mm 148.5mm;grid-template-rows:105mm 105mm">' + chosen.slice(j, j + 4).map(toteLabel).join('') + gridCuts(0, 0, 2, 2, 148.5, 105, 297, 210) + '</div>';
    }
    return html;
  }
  function withQr() { return loadScript(QR_LIB).catch(function () { toast('QR code library could not load. Labels show without QR codes.', 'bad'); }).then(function () {
    return new Promise(function (ok) { var t = 0, w = function () { if (window.qrcode || t++ > 20) ok(); else setTimeout(w, 150); }; w(); });
  }); }
  /** Rack signs: how many stickers of each rack (one per shelf by default, so every layer gets one). */
  var lbCopies = load('inv.rackCopies', {});
  function rackCopies(loc) {
    if (lbCopies[loc]) return lbCopies[loc];
    var mr = typeof mapData === 'function' ? rackOn(mapData(), loc) : null;
    return mr ? Math.max(1, layersOf(mr).length) : 1;
  }
  function selectedForPrint() {
    if (lbMode === 'RACK') { var out = []; RACKS.filter(function (r) { return lbSel[r.loc]; }).forEach(function (r) { for (var i = 0; i < rackCopies(r.loc); i++) out.push(r); }); return out; }
    if (lbMode === 'PART') return snap.parts.filter(function (p) { return lbSel[p.sku]; }).map(function (p) { return { loc: p.sku, part: p }; });
    if (lbMode === 'CARTON') { var cs = []; labelPool().filter(function (c) { return lbSel[c.loc]; }).forEach(function (c) { cartonBoxes(c).forEach(function (x) { cs.push(x); }); }); return cs; }
    if (lbMode === 'RKBOX') return Object.keys(lbSel).filter(function (k) { return lbSel[k] && BOXES[k]; }).map(function (k) { return labelBox(k); }).filter(Boolean);   // from every rack
    return labelPool().filter(function (b) { return lbSel[b.loc]; });
  }

  /** On-screen preview of the A4 sticker sheets, exactly as they will print, scaled to fit the screen. */
  function showPreview(html, title, after) {
    modal('<h3 class="formtitle">' + title + '</h3><div class="pvwrap"><div class="pvpages">' + html + '</div></div>' +
      '<p class="hint">Preview of the A4 sticker sheet' + (lbMode === 'BIN' ? ' (' + esc($('labelLayout').selectedOptions[0].textContent) + ')' : '') + '. Nothing is printed yet.</p>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Close</button>' + (after ? '<button type="button" class="big go" data-x="stay" id="pvPrint">Print these</button>' : '') + '</div>');
    var wrap = document.querySelector('#modalBody .pvwrap'), pages = document.querySelector('#modalBody .pvpages');
    var fit = function () {   // whole sheet visible: fit the width, and a landscape sheet also the height
      var pg = pages.firstChild, s = Math.min(1, (wrap.clientWidth - 4) / pg.offsetWidth, pg.classList.contains('land') ? (window.innerHeight * 0.55) / pg.offsetHeight : 1);
      pages.style.transform = 'scale(' + s + ')'; pages.style.transformOrigin = 'top left'; wrap.style.height = Math.ceil(Math.min(pages.scrollHeight * s, window.innerHeight * 0.62)) + 'px';
    };
    if (pages.firstChild) setTimeout(fit, 0);
    if (after) $('pvPrint').onclick = function () { closeModal(); after(); };
  }
  $('labelPreview').onclick = function () {
    var chosen = selectedForPrint();
    if (!chosen.length) return toast('Tick the labels to preview first', 'bad');
    if (lbMode === 'RACK') return showPreview(rackPages(chosen), 'Preview · ' + chosen.length + ' rack sign' + (chosen.length > 1 ? 's' : ''), $('labelPrint').onclick);
    withQr().then(function () { showPreview(labelPages(lbMode, chosen), 'Preview · ' + chosen.length + ' label' + (chosen.length > 1 ? 's' : ''), $('labelPrint').onclick); });
  };
  /** One box's sticker, big, from the QR window. */
  /** Labels: where is this box?  The whole rack from the front, its spot highlighted in yellow. */
  /** Rack picture you can work in: tap a box to pick it, drag a box onto another spot to swap the two positions
   *  (or move it there when the spot is empty).  opts = {onTap(box, hit), after()} */
  /** Boxes dragged in a rack picture are not saved at once: box -> new place, until Save (or Undo). */
  var dragDraft = {};
  function dragBar() {
    var n = Object.keys(dragDraft).length, bar = $('dragBar');
    if (!n) { if (bar) bar.remove(); return; }
    if (!bar) { bar = document.createElement('div'); bar.id = 'dragBar'; document.body.appendChild(bar); }
    bar.innerHTML = '<span>✋ <b>' + n + '</b> box' + (n === 1 ? '' : 'es') + ' moved · <b>not saved yet</b></span><button type="button" id="dgUndo">↶ Undo</button><button type="button" id="dgSave"><svg class="ic" aria-hidden="true"><use href="#i-save"/></svg> Save</button>';
    $('dgUndo').onclick = function () { dragDraft = {}; dragBar(); toast('Moves undone. Nothing was saved.', 'good'); renderAll(); if (dragRedraw && !$('modal').classList.contains('hidden')) dragRedraw(); };
    $('dgSave').onclick = function () {
      Object.keys(dragDraft).forEach(function (box) {
        var place = dragDraft[box];
        enqueue('setPlace', { id: uid(), loc: box, place: place }, '📍 ' + box + ' → ' + (place || 'no place'));
        (BOXES[box] || []).forEach(function (l2) { l2.place = place; });
      });
      var k = Object.keys(dragDraft).length; justSaved = {}; Object.keys(dragDraft).forEach(function (b) { justSaved[b] = 1; }); justSavedAt = Date.now();
      dragDraft = {}; dragBar(); toast('Saved: ' + k + ' box' + (k === 1 ? '' : 'es') + ' in their new places.', 'good'); doneBanner('✅ Done! ' + k + ' box' + (k === 1 ? '' : 'es') + ' moved and saved', 'They are shown in green on the racks.');
      setTimeout(markMoved, 20500); renderAll(); if (dragRedraw && !$('modal').classList.contains('hidden')) dragRedraw();
    };
  }
  var dragRedraw = null;
  function doneBanner(title, sub) {   // a big message in the middle of the screen, gone after 3.5 s or a tap
    var b = $('doneBanner'); if (b) b.remove();
    b = document.createElement('div'); b.id = 'doneBanner'; var ok = /^✅\s*/.test(title);
    b.innerHTML = (ok ? TICK : '') + '<b>' + esc(title.replace(/^✅\s*/, '')) + '</b>' + (sub ? '<span>' + esc(sub) + '</span>' : '');
    document.body.appendChild(b); b.onclick = function () { b.remove(); };
    setTimeout(function () { if (b.parentNode) b.remove(); }, 3500);
  }   // redraws the open window after Undo / Save
  /** Places picked with Ctrl (one by one) or Shift (from the first to the last, in a straight line), boxes and empty places alike.
   *  One rack at a time.  spots = ["shelf/place", ...] */
  var rkPick = { rack: '', spots: [], anchor: '' };
  function resetPick() { rkPick = { rack: '', spots: [], anchor: '' }; selBar(); markPicked(); }
  function pickedBoxes() { var occ = rackOcc(rkPick.rack); return rkPick.spots.map(function (k) { return occ[k]; }).filter(Boolean); }
  function pickSpot(r, hit, how) {
    if (rkPick.rack !== r.id) rkPick = { rack: r.id, spots: [], anchor: '' };
    var key = hit.shelf + '/' + hit.slot;
    if (how === 'range' && rkPick.anchor) {
      var a = rkPick.anchor.split('/').map(Number), k0 = a[0] * 1000 + a[1], k1 = hit.shelf * 1000 + hit.slot, lo = Math.min(k0, k1), hi = Math.max(k0, k1), L = layersOf(r);
      for (var sh = 1; sh <= L.length; sh++) for (var sl = 1; sl <= L[sh - 1].n; sl++) { var kk = sh * 1000 + sl, kk2 = sh + '/' + sl; if (kk >= lo && kk <= hi && rkPick.spots.indexOf(kk2) < 0) rkPick.spots.push(kk2); }
    } else {
      var i = rkPick.spots.indexOf(key);
      if (i >= 0) rkPick.spots.splice(i, 1); else rkPick.spots.push(key);
      rkPick.anchor = key;
    }
    if (!rkPick.anchor) rkPick.anchor = key;
    markPicked(); selBar();
  }
  var justSaved = {}, justSavedAt = 0;   // boxes saved by the last Save: shown green for a while
  function markMoved() {
    var NS = 'http://www.w3.org/2000/svg', fresh = Date.now() - justSavedAt < 20000, m = mapData();
    qsa('svg[data-rack]').forEach(function (svg) {
      qsa('.movemark', svg).forEach(function (x) { x.remove(); });
      var r = rackOn(m, svg.dataset.rack); if (!r) return;
      var occ = rackOcc(r.id);
      Object.keys(occ).forEach(function (k) {
        var bx = occ[k], pend = dragDraft[bx] !== undefined, done = fresh && justSaved[bx]; if (!pend && !done) return;
        var a = k.split('/').map(Number), c = cellRect(r, a[0], a[1]); if (!c) return;
        var g = document.createElementNS(NS, 'g'); g.setAttribute('class', 'movemark'); g.setAttribute('pointer-events', 'none');
        g.innerHTML = '<rect x="' + (c.x + 1) + '" y="' + (c.y + 1) + '" width="' + (c.w - 2) + '" height="' + (c.h - 2) + '" rx="4" fill="' + (pend ? 'rgba(255,152,0,.22)' : 'rgba(31,157,85,.25)') + '" stroke="' + (pend ? '#f57c00' : '#1f9d55') + '" stroke-width="3"' + (pend ? ' stroke-dasharray="5 3"' : '') + '/>' +
          '<circle cx="' + (c.x + c.w - 7) + '" cy="' + (c.y + 7) + '" r="6" fill="' + (pend ? '#f57c00' : '#1f9d55') + '"/><text x="' + (c.x + c.w - 7) + '" y="' + (c.y + 10) + '" text-anchor="middle" font-size="9" font-weight="800" fill="#fff">' + (pend ? '!' : '✓') + '</text>';
        svg.appendChild(g);
      });
    });
  }
  function markTapped() {   // the box (or empty place) tapped last glows yellow, so you can see which one is shown below
    var m = mapData();
    qsa('svg[data-rack]').forEach(function (svg) {
      qsa('.tapmark', svg).forEach(function (x) { x.remove(); });
      var r = rackOn(m, svg.dataset.rack), t = rkShown[svg.dataset.rack]; if (!r || !t) return;
      var pl = t.box ? placeOf(t.box) : t.hit; if (!pl || (t.box && pl.rack !== r.id)) return;
      var c = cellRect(r, pl.shelf, pl.slot); if (!c) return;
      var e = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); e.setAttribute('class', 'tapmark'); e.setAttribute('pointer-events', 'none');
      e.setAttribute('x', c.x); e.setAttribute('y', c.y); e.setAttribute('width', c.w); e.setAttribute('height', c.h); e.setAttribute('rx', 5);
      e.setAttribute('fill', 'rgba(255,212,0,.45)'); e.setAttribute('stroke', '#e0a800'); e.setAttribute('stroke-width', 4);
      e.innerHTML = '<animate attributeName="stroke-opacity" values="1;.4;1" dur="1.2s" repeatCount="indefinite"/>';
      svg.appendChild(e);
    });
  }
  function markPicked() {   // blue outline on every picked place, in every rack picture on screen
    markMoved(); markTapped();
    qsa('svg[data-rack]').forEach(function (svg) {
      qsa('.pickmark', svg).forEach(function (x) { x.remove(); });
      if (svg.dataset.rack !== rkPick.rack) return;
      var r = rackOn(mapData(), rkPick.rack); if (!r) return;
      rkPick.spots.forEach(function (k) {
        var a = k.split('/').map(Number), c = cellRect(r, a[0], a[1]); if (!c) return;
        var e = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); e.setAttribute('class', 'pickmark'); e.setAttribute('pointer-events', 'none');
        e.setAttribute('x', c.x + 1); e.setAttribute('y', c.y + 1); e.setAttribute('width', c.w - 2); e.setAttribute('height', c.h - 2); e.setAttribute('rx', 4);
        e.setAttribute('fill', 'rgba(30,111,217,.28)'); e.setAttribute('stroke', '#1e6fd9'); e.setAttribute('stroke-width', 3); svg.appendChild(e);
      });
    });
  }
  function selBar() {
    var n = rkPick.spots.length, nb = n ? pickedBoxes().length : 0, bar = $('selBar');
    if (!n) { if (bar) bar.remove(); return; }
    if (!bar) { bar = document.createElement('div'); bar.id = 'selBar'; document.body.appendChild(bar); }
    bar.innerHTML = '<span>☑ <b>' + n + '</b> place' + (n === 1 ? '' : 's') + ' picked on rack ' + esc(rackNoOf(rkPick.rack)) + (nb !== n ? ' (' + nb + ' with a box)' : '') + '</span><button type="button" id="spMove">⇄ Move / exchange</button>' + (isSup() && nb ? '<button type="button" id="spDel"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Delete ' + nb + '</button>' : '') + '<button type="button" id="spClr">✕</button>';
    $('spClr').onclick = resetPick;
    $('spMove').onclick = function () { askMovePicked(); };
    if ($('spDel')) $('spDel').onclick = function () { askDeletePicked(); };
  }
  /** Supervisor: start a rack fresh.  Every box on it is deleted (parts, quantities, places; labels go with the boxes).
   *  The shelves stay as they are.  The rack number must be typed to confirm. */
  function askClearRack(id) {
    var m = mapData(), r = rackOn(m, id); if (!r) return;
    var occ = rackOcc(id), list = Object.keys(occ).map(function (k) { return occ[k]; }), pcs = 0, parts = 0;
    list.forEach(function (b) { inBox(b).forEach(function (x) { if (num(x.qty)) { pcs += num(x.qty); parts++; } }); });
    if (!list.length) return toast('Rack ' + rackNo(r) + ' is already empty.', 'good');
    modal('<h3 class="formtitle">🧹 Clear rack ' + esc(rackNo(r)) + '?</h3>' +
      '<p class="hint"><b>' + list.length + '</b> box' + (list.length === 1 ? '' : 'es') + ' · <b>' + parts + '</b> part line' + (parts === 1 ? '' : 's') + ' · <b>' + pcs + ' pcs</b></p>' +
      '<p class="hint mono">' + list.map(esc).join(' · ') + '</p>' +
      '<div class="warn">Everything registered on this rack is deleted: the boxes and bins, the parts and quantities in them, their places and their labels. ' +
      (pcs ? 'The <b>' + pcs + ' pcs</b> are taken off the stock (History shows "Box deleted"). ' : '') + 'The shelves stay, so you can register the rack again from fresh.<br>This cannot be undone.</div>' +
      '<label class="lbl" for="clrNo">Type the rack number to confirm</label><input id="clrNo" class="mono" type="text" autocomplete="off" placeholder="' + esc(rackNo(r)) + '">' +
      '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big bad" data-x="stay" id="clrGo" disabled>🧹 Clear rack ' + esc(rackNo(r)) + '</button></div>');
    var want = String(rackNo(r)).replace(/^R/i, '').replace(/^0+/, '').toUpperCase();
    $('clrNo').oninput = function () { $('clrGo').disabled = this.value.trim().replace(/^R/i, '').replace(/^0+/, '').toUpperCase() !== want; };
    $('clrGo').onclick = function () {
      $('clrGo').disabled = true; $('clrNo').disabled = true; var done = 0;
      var next = function () {
        if (done >= list.length) {
          closeModal(); if (rkPick && rkPick.rack === id) resetPick();
          toast('Rack ' + rackNo(r) + ' cleared.', 'good');
          doneBanner('🧹 Rack ' + rackNo(r) + ' is empty', list.length + ' boxes deleted' + (pcs ? ' · ' + pcs + ' pcs taken off the stock' : '') + '. Register it again from fresh.');
          return refresh();
        }
        $('clrGo').textContent = 'Deleting ' + (done + 1) + ' of ' + list.length + '…';
        (rememberCode(list[done]), api('deleteBox', { loc: list[done], device: cfg.device })).then(function () { done++; next(); })
          .catch(function (e) { $('clrGo').disabled = false; $('clrGo').textContent = '🧹 Try again'; list = list.slice(done); done = 0; toast((e.business ? e.message : 'Deleting needs a connection.') + ' (stopped, tap again to go on)', 'bad'); refresh(); });
      };
      next();
    };
  }
  function askDeletePicked() {
    var list = pickedBoxes(), pcs = 0;
    list.forEach(function (b) { inBox(b).forEach(function (r) { pcs += num(r.qty); }); });
    modal('<h3 class="formtitle">🗑 Delete ' + list.length + ' box' + (list.length === 1 ? '' : 'es') + '?</h3><p class="hint mono">' + list.map(esc).join(' · ') + '</p>' +
      '<div class="warn">The boxes, their places and labels are removed.' + (pcs ? ' The <b>' + pcs + ' pcs</b> in them are taken off the stock (History shows "Box deleted").' : '') + '</div>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big bad" data-x="stay" id="spDelGo"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Delete ' + list.length + '</button></div>');
    var armed = false;
    $('spDelGo').onclick = function () {
      if (!armed) { armed = true; $('spDelGo').textContent = 'Tap again to delete ' + list.length; return; }
      $('spDelGo').disabled = true; var done = 0;
      var next = function () {
        if (done >= list.length) { closeModal(); resetPick(); toast(list.length + ' boxes deleted.', 'good'); return refresh(); }
        $('spDelGo').textContent = 'Deleting ' + (done + 1) + ' of ' + list.length + '…';
        (rememberCode(list[done]), api('deleteBox', { loc: list[done], device: cfg.device })).then(function () { done++; next(); })
          .catch(function (e) { $('spDelGo').disabled = false; toast((e.business ? e.message : 'Deleting needs a connection.') + ' (' + done + ' deleted)', 'bad'); refresh(); });
      };
      next();
    };
  }
  /** Picked places to another rack.  Exchange: each picked place swaps with the SAME shelf and place on the other rack
   *  (boxes keep their parts and quantities, empty places bring the other rack's box over).  Fill: the boxes go into free places.
   *  Waits for 💾 Save. */
  function askMovePicked() {
    var m = mapData(), A = rackOn(m, rkPick.rack), spots = rkPick.spots.slice(), how = 'swap', sh = 1;
    var racks = m.racks.filter(function (x) { return x.id !== A.id; }).sort(rackCmp);
    var rk = racks[0] ? racks[0].id : A.id;
    var draw = function () {
      var r = rackOn(m, rk), L = layersOf(r); sh = Math.min(sh, L.length);
      modal('<h3 class="formtitle">⇄ ' + spots.length + ' place' + (spots.length === 1 ? '' : 's') + ' of rack ' + esc(rackNo(A)) + '</h3>' +
        '<label class="lbl">With rack</label><div class="rsrow">' + racks.map(function (x) { return '<button type="button" class="rs' + (x.id === rk ? ' on' : '') + '" data-mpr="' + esc(x.id) + '" style="border-color:' + mkCol(rackModelOf(x)) + '">' + esc(rackNo(x)) + '</button>'; }).join('') + '</div>' +
        '<div class="rcv"><div class="seg2" style="margin-top:8px"><button type="button" data-mph="swap" class="' + (how === 'swap' ? 'on' : '') + '">⇄ Exchange · same shelf and place</button><button type="button" data-mph="fill" class="' + (how === 'fill' ? 'on' : '') + '">➜ Put into free places</button></div></div>' +
        (how === 'swap' ? '<p class="hint">Each picked place on rack ' + esc(rackNo(A)) + ' swaps with the same shelf and place on rack ' + esc(rackNo(r)) + '. The boxes keep their parts and pieces.</p>'
          : '<label class="lbl">Starting on shelf</label><div class="chips">' + L.map(function (x, i) { return '<button type="button" class="chip' + (i + 1 === sh ? ' on' : '') + '" data-mps="' + (i + 1) + '">Shelf ' + (i + 1) + '</button>'; }).reverse().join('') + '</div><p class="hint">The boxes go into the free places from the left, then the shelves above.</p>') +
        '<p class="hint">Nothing is saved until you tap <b>💾 Save</b> at the bottom (or <b>↶ Undo</b>).</p>' +
        '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="mpGo2">' + (how === 'swap' ? '⇄ Exchange' : 'Move here') + '</button></div>');
      qsa('#modalBody [data-mpr]').forEach(function (b) { b.onclick = function () { rk = b.dataset.mpr; draw(); }; });
      qsa('#modalBody [data-mph]').forEach(function (b) { b.onclick = function () { how = b.dataset.mph; draw(); }; });
      qsa('#modalBody [data-mps]').forEach(function (b) { b.onclick = function () { sh = Number(b.dataset.mps); draw(); }; });
      $('mpGo2').onclick = function () {
        var occA = rackOcc(A.id), occB = rackOcc(rk), n = 0;
        if (how === 'swap') {
          var bad = spots.filter(function (k) { var a = k.split('/').map(Number); return !(a[0] <= L.length && a[1] <= L[a[0] - 1].n); });
          if (bad.length) {   // the other shelf is smaller: offer to give it the same number of places first
            var need = {}, noShelf = [];
            bad.forEach(function (k) { var a = k.split('/').map(Number); if (a[0] > L.length) noShelf.push(a[0]); else need[a[0]] = Math.max(need[a[0]] || 0, a[1]); });
            if (noShelf.length) return toast('Rack ' + rackNo(r) + ' has no shelf ' + noShelf.join(', ') + '. Add it in ✏ Edit shelves first.', 'bad');
            var LA = layersOf(A), txt = Object.keys(need).map(function (k) { return 'shelf ' + k + ': ' + L[k - 1].n + ' → ' + need[k] + ' places'; }).join(', ');
            modal('<h3 class="formtitle">Rack ' + esc(rackNo(r)) + ' has fewer places</h3><p class="hint">Rack ' + esc(rackNo(A)) + ' has more places on this shelf than rack ' + esc(rackNo(r)) + ' (' + esc(txt) + ').</p>' +
              '<p class="hint">Give rack ' + esc(rackNo(r)) + ' the same number of places (like rack ' + esc(rackNo(A)) + '), then exchange?</p>' +
              '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="grGo"><svg class="ic" aria-hidden="true"><use href="#i-plus"/></svg> Add the places and exchange</button></div>');
            $('grGo').onclick = function () {
              var grow = function (mm) { var rr = mm && rackOn(mm, rk); if (!rr) return mm; var L2 = JSON.parse(JSON.stringify(layersOf(rr))); Object.keys(need).forEach(function (k) { var x = L2[k - 1], src = LA[k - 1]; x.n = need[k]; if (src && isTopLayer(LA, k - 1)) x.top = true; }); setLayers(rr, L2); return mm; };
              var live = grow(mapData()), dr = mapDraft();
              $('grGo').disabled = true;
              storeMap(live, dr ? grow(dr.m) : null).then(function () { m = mapData(); draw(); setTimeout(function () { $('mpGo2').onclick(); }, 50); })
                .catch(function (er) { $('grGo').disabled = false; toast(er.business ? er.message : 'Saving needs a connection. Try again.', 'bad'); });
            };
            return;
          }
          spots.forEach(function (k) {
            if (occA[k]) { dragDraft[normLoc_(occA[k])] = rk + '/' + k; n++; }
            if (occB[k]) { dragDraft[normLoc_(occB[k])] = A.id + '/' + k; n++; }
          });
          if (!n) return toast('All these places are empty on both racks.', 'bad');
        } else {
          var list = spots.map(function (k) { return occA[k]; }).filter(Boolean), free = [];
          if (!list.length) return toast('The picked places have no boxes.', 'bad');
          for (var s2 = sh; s2 <= L.length; s2++) for (var c = 1; c <= L[s2 - 1].n; c++) if (!occB[s2 + '/' + c]) free.push(s2 + '/' + c);
          if (free.length < list.length) return toast('Only ' + free.length + ' free places from shelf ' + sh + ' up on rack ' + rackNo(r) + '.', 'bad');
          list.forEach(function (bx, i) { dragDraft[normLoc_(bx)] = rk + '/' + free[i]; }); n = list.length;
        }
        closeModal(); resetPick(); dragBar(); renderAll();
        toast(n + ' boxes moved between rack ' + rackNo(A) + ' and ' + rackNo(r) + '. Check, then tap 💾 Save.', 'good');
        doneBanner('⇄ Exchanged ' + n + ' boxes · rack ' + rackNo(A) + ' ⇄ ' + rackNo(r), 'Shown in orange. Tap 💾 Save at the bottom to keep it.');
      };
    };
    draw();
  }
  function cellRect(r, shelf, slot) {
    var q = rackRows(r).rows.filter(function (x) { return x.shelf === shelf; })[0]; if (!q) return null;
    if (q.top) { var cw = RK.iw / q.cols, lv = Math.floor((slot - 1) / q.cols); return { x: RK.ox + ((slot - 1) % q.cols) * cw, y: q.y + q.h - (lv + 1) * RK.hSMALL, w: cw, h: RK.hSMALL }; }
    var cw2 = RK.iw / q.n; return { x: RK.ox + (slot - 1) * cw2, y: q.y, w: cw2, h: q.h };
  }
  var rkEdit = {};   // rack id -> true while ✏ Edit boxes is on
  function rackDrag(svg, r, opts) {
    if (!svg || !r) return;
    svg.style.touchAction = 'none'; svg.style.userSelect = 'none'; svg.style.webkitUserSelect = 'none';
    var NS = 'http://www.w3.org/2000/svg', st = null, ghost = null, hole = null, mark = null;
    var tile = function (c, code, fill) {   // a box drawn on top of the picture, for the drag and the swap animation
      var g = document.createElementNS(NS, 'g'); g.setAttribute('pointer-events', 'none');
      var w = Math.max(30, c.w - 6), h = Math.max(16, c.h - 6);
      g.innerHTML = '<rect x="' + (-w / 2) + '" y="' + (-h / 2) + '" width="' + w + '" height="' + h + '" rx="4" fill="' + fill + '" stroke="#5f6672" stroke-width="1.6" style="filter:drop-shadow(0 3px 4px rgba(0,0,0,.35))"/>' +
        '<text x="0" y="3.5" text-anchor="middle" font-size="' + Math.min(10, w / 6) + '" font-weight="800" fill="#14181f">' + esc(code) + '</text>';
      svg.appendChild(g); return g;
    };
    var box = function (c, fill, stroke, dash) {
      var e = document.createElementNS(NS, 'rect'); e.setAttribute('pointer-events', 'none');
      e.setAttribute('x', c.x + 2); e.setAttribute('y', c.y + 2); e.setAttribute('width', Math.max(2, c.w - 4)); e.setAttribute('height', Math.max(2, c.h - 4)); e.setAttribute('rx', 4);
      e.setAttribute('fill', fill); if (stroke) { e.setAttribute('stroke', stroke); e.setAttribute('stroke-width', 3); if (dash) e.setAttribute('stroke-dasharray', '6 4'); }
      svg.appendChild(e); return e;
    };
    var clear = function () { [ghost, hole, mark].forEach(function (x) { if (x) x.remove(); }); ghost = hole = mark = null; };
    var slide = function (items, ms, done) {   // items: [{g, from: c, to: c}]
      var t0 = performance.now();
      var step = function (t) {
        var k = Math.min(1, (t - t0) / ms), e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        items.forEach(function (it) { var x = it.from.x + it.from.w / 2 + ((it.to.x + it.to.w / 2) - (it.from.x + it.from.w / 2)) * e, y = it.from.y + it.from.h / 2 + ((it.to.y + it.to.h / 2) - (it.from.y + it.from.h / 2)) * e; it.g.setAttribute('transform', 'translate(' + x + ',' + y + ')'); });
        if (k < 1) requestAnimationFrame(step); else done();
      };
      requestAnimationFrame(step);
    };
    var at = function (e) { var pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; return pt.matrixTransform(svg.getScreenCTM().inverse()); };
    var occAll = function () { return rackOcc(r.id); };
    var put = function (box, place) { dragDraft[normLoc_(box)] = place; };   // kept until Save
    dragRedraw = opts.after || null;
    svg.dataset.rack = r.id; markPicked();
    var editing = function () { return !!rkEdit[r.id]; };   // moving boxes only in ✏ Edit boxes (Racks tab); otherwise a touch is a tap or a scroll
    svg.addEventListener('pointerdown', function (e) {
      var q = at(e), hit = rackHit(r, q.x, q.y); if (!hit) return;
      if (!editing()) { st = { x: e.clientX, y: e.clientY, hit: hit, box: occAll()[hit.shelf + '/' + hit.slot] || null, view: true }; return; }
      e.preventDefault();   // no text selection while dragging
      if (window.getSelection) window.getSelection().removeAllRanges();
      st = { x: e.clientX, y: e.clientY, hit: hit, box: occAll()[hit.shelf + '/' + hit.slot] || null, drag: false, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
      if (st.shift || st.ctrl) st.box = st.box ? st.box : null, st.pick = true;
      try { svg.setPointerCapture(e.pointerId); } catch (er) { }
    });
    svg.addEventListener('pointermove', function (e) {
      if (st && st.view) { if (Math.abs(e.clientX - st.x) + Math.abs(e.clientY - st.y) > 10) st = null; return; }   // the finger moved: scrolling, not a tap
      if (!st || !st.box || st.pick) return;
      if (!st.drag && Math.abs(e.clientX - st.x) + Math.abs(e.clientY - st.y) < 10) return;
      st.drag = true; var q = at(e), c0 = cellRect(r, st.hit.shelf, st.hit.slot);
      if (!ghost) { hole = box(c0, '#ffffff', '#9aa1ab', true); ghost = tile(c0, st.box, '#ffd400'); }
      var over = rackHit(r, q.x, q.y), oc = over && cellRect(r, over.shelf, over.slot);
      if (mark) { mark.remove(); mark = null; }
      if (oc && !(over.shelf === st.hit.shelf && over.slot === st.hit.slot)) { mark = box(oc, 'rgba(30,111,217,.18)', '#1e6fd9'); svg.appendChild(ghost); }
      ghost.setAttribute('transform', 'translate(' + q.x + ',' + q.y + ')');
    });
    var end = function (e) {
      if (!st) return; var s0 = st; st = null;
      var tap = function () { if (opts.onTap) pickShared(occAll(), s0.hit.shelf + '/' + s0.hit.slot, function (bx) { opts.onTap(bx, s0.hit); }); };
      if (s0.view) { tap(); return; }
      if (s0.pick) { clear(); pickSpot(r, s0.hit, s0.shift ? 'range' : 'toggle'); return; }   // Shift / Ctrl: pick places (boxes or empty)
      if (!s0.drag) { clear(); if (rkPick.spots.length) resetPick(); tap(); return; }
      var q = at(e), to = rackHit(r, q.x, q.y), from = cellRect(r, s0.hit.shelf, s0.hit.slot);
      if (mark) { mark.remove(); mark = null; }
      if (!to || (to.shelf === s0.hit.shelf && to.slot === s0.hit.slot)) {   // dropped outside or on itself: slide back
        var gb = ghost; ghost = null; slide([{ g: gb, from: { x: q.x - from.w / 2, y: q.y - from.h / 2, w: from.w, h: from.h }, to: from }], 180, function () { gb.remove(); clear(); });
        return;
      }
      var other = occAll()[to.shelf + '/' + to.slot], tc = cellRect(r, to.shelf, to.slot), g1 = ghost; ghost = null;
      var items = [{ g: g1, from: { x: q.x - tc.w / 2, y: q.y - tc.h / 2, w: tc.w, h: tc.h }, to: tc }];
      if (other) { box(tc, '#ffffff'); items.push({ g: tile(tc, other, '#bcd6f6'), from: tc, to: from }); }   // the other box slides to the old spot
      slide(items, 320, function () {
        put(s0.box, r.id + '/' + to.shelf + '/' + to.slot);
        if (other) put(other, r.id + '/' + s0.hit.shelf + '/' + s0.hit.slot);
        try { localStorage.setItem('inv.lastRack', r.id); } catch (er) { }
        toast((other ? 'Swapped ' + s0.box + ' ⇄ ' + other : s0.box + ' moved to shelf ' + to.shelf + ', box ' + to.slot) + '. Tap 💾 Save to keep it.', 'good');
        dragBar(); if (opts.after) opts.after(); else renderAll();
      });
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', function () { st = null; clear(); });
  }
  /** What is in a box, shown under a rack picture when a box is tapped.  open: show the Open button. */
  function boxInfoHtml(loc, open) {
    var rows = inBox(loc), pl = placeOf(loc), pcs = rows.reduce(function (a, r) { return a + num(r.qty); }, 0);
    return '<div class="bxinfo"><div class="bxh"><b class="mono">' + esc(loc) + '</b>' + kindTag(kindOf(loc)) + (pl ? '<span class="hint" style="margin:0">Shelf ' + pl.shelf + ' · box ' + pl.slot + '</span>' : '') + '<span class="bxpcs">' + pcs + ' pcs</span></div>' +
      (rows.length ? rows.map(function (r) { var p = P[r.sku];
        return '<div class="bxrow"><span class="pc-ph' + (p.photo_id ? '" data-photo="' + esc(p.photo_id) + '"' : ' none"') + '></span><span class="bxn"><b>' + esc(p.name) + '</b><small class="mono">' + esc(codeOf(p)) + ' · ' + esc(MODEL_TAG[p.model] || p.model) + '</small></span><span class="bxq">' + num(r.qty) + '<small>pcs</small></span></div>'; }).join('')
        : '<p class="hint">Empty box</p>') +
      '<div class="bxbtns">' + (open ? '<button type="button" class="pvbtn" data-bxo="' + esc(loc) + '"><svg class="ic" aria-hidden="true"><use href="#i-pin"/></svg> Open</button>' : '') + '<button type="button" class="pvbtn" data-bxm="' + esc(loc) + '">⇄ Move some parts</button>' + (isSup() ? '<button type="button" class="pvbtn" data-bxd="' + esc(loc) + '"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Delete box</button>' : '') + '</div></div>';
  }
  function bindBoxInfo(el, after) {
    if (!el) return;
    qsa('[data-bxo]', el).forEach(function (b) { b.onclick = function () { whereBox(b.dataset.bxo); }; });
    qsa('[data-bxm]', el).forEach(function (b) { b.onclick = function () { askMoveParts(b.dataset.bxm, after); }; });
    qsa('[data-bxd]', el).forEach(function (b) { b.onclick = function () { askDeleteBox(b.dataset.bxd); }; });
    setTimeout(fillPhotos, 0);
  }
  /** An empty place in a rack picture: say so, and let a supervisor remove that place from the shelf. */
  function emptySpotHtml(r, hit) {
    return '<div class="bxinfo" style="border-color:var(--line2);background:var(--soft)"><div class="bxh"><b>Empty place</b><span class="hint" style="margin:0">Rack ' + esc(rackNo(r)) + ' · shelf ' + hit.shelf + ' · place ' + hit.slot + '</span></div>' +
      '<p class="hint empty">No box here.</p>' + (isSup() ? '<div class="bxbtns"><button type="button" class="pvbtn" data-rms="' + esc(r.id) + '/' + hit.shelf + '/' + hit.slot + '">➖ Remove this empty place</button></div>' : '') + '</div>';
  }
  function showSpotInfo(el, r, hit, after) {
    if (!el) return; el.innerHTML = emptySpotHtml(r, hit);
    qsa('[data-rms]', el).forEach(function (b) { b.onclick = function () { var a = b.dataset.rms.split('/'); removeEmptySpot(a[0], Number(a[1]), Number(a[2]), after); }; });
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  /** Takes one empty place off a shelf.  On small bins stacked on top the whole column goes (both places must be empty).
   *  Boxes to the right keep their real spot: their place numbers are moved down by one.  Live for everyone at once. */
  function removeEmptySpot(rackId, shelf, slot, after) {
    var m = mapData(), r = rackOn(m, rackId); if (!r) return;
    var L = JSON.parse(JSON.stringify(layersOf(r))), i = shelf - 1, x = L[i], occ = rackOcc(rackId), remap = {};
    if (!x) return;
    var onShelf = Object.keys(occ).filter(function (k) { return Number(k.split('/')[0]) === shelf; }).map(function (k) { return { slot: Number(k.split('/')[1]), box: occ[k] }; });
    if (isTopLayer(L, i) && x.n > 1) {
      var c = Math.ceil(x.n / 2), col = (slot - 1) % c, other = col + 1 + (slot - 1 < c ? c : 0);
      if (other <= x.n && occ[shelf + '/' + (slot - 1 < c ? col + 1 + c : col + 1)]) return toast('The other place in this column has a box. Move it first.', 'bad');
      var hasTop = col + 1 + c <= x.n;
      onShelf.forEach(function (o) { var cc = (o.slot - 1) % c, lv = Math.floor((o.slot - 1) / c); if (cc > col) cc--; var ns = lv * (c - 1) + cc + 1; if (ns !== o.slot) remap[o.box] = rackId + '/' + shelf + '/' + ns; });
      x.n -= hasTop ? 2 : 1; x.top = true;   // stays stacked even under 12
    } else {
      if (x.n <= 1) return toast('This is the last place on the shelf. Remove the shelf in ✏ Edit shelves instead.', 'bad');
      onShelf.forEach(function (o) { if (o.slot > slot) remap[o.box] = rackId + '/' + shelf + '/' + (o.slot - 1); });
      x.n -= 1;
    }
    modal('<h3 class="formtitle">➖ Remove this empty place?</h3><p class="hint">Rack ' + esc(rackNo(r)) + ' · shelf ' + shelf + ' will have <b>' + x.n + '</b> places.' + (Object.keys(remap).length ? ' The boxes to the right keep their spot; their place numbers change.' : '') + '</p>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="rmsGo">Remove it</button></div>');
    $('rmsGo').onclick = function () {
      var apply = function (mm) { var rr = mm && rackOn(mm, rackId); if (rr) setLayers(rr, JSON.parse(JSON.stringify(L))); return mm; };
      var live = apply(mapData()), dr = mapDraft();
      $('rmsGo').disabled = true;
      storeMap(live, dr ? apply(dr.m) : null).then(function () {
        Object.keys(remap).forEach(function (bx) { enqueue('setPlace', { id: uid(), loc: bx, place: remap[bx] }, '📍 ' + bx + ' → ' + remap[bx]); (BOXES[bx] || []).forEach(function (l2) { l2.place = remap[bx]; }); });
        closeModal(); toast('Empty place removed. Shelf ' + shelf + ' now has ' + x.n + ' places.', 'good'); renderAll(); if (typeof after === 'function') after();
      }).catch(function (er) { $('rmsGo').disabled = false; toast(er.business ? er.message : 'Saving needs a connection. Try again.', 'bad'); });
    };
  }
  /** Fix a mix-up: every box on rack A goes to the same shelf and place on rack B, and B's boxes go to A.
   *  A box whose shelf / place does not exist on the other rack goes to the first free place there.  Waits for 💾 Save. */
  function askSwapRacks(aId) {
    var m = mapData(), racks = m.racks.filter(function (x) { return x.id !== aId; }).sort(rackCmp);
    var A = rackOn(m, aId), bId = '';
    var boxesOn = function (id) { var o = rackOcc(id); return Object.keys(o).map(function (k) { var x = k.split('/'); return { box: o[k], shelf: Number(x[0]), slot: Number(x[1]) }; }); };
    var draw = function () {
      var nA = boxesOn(aId).length, nB = bId ? boxesOn(bId).length : 0;
      modal('<h3 class="formtitle">⇄ Swap all boxes of rack ' + esc(rackNo(A)) + '</h3><p class="hint">For a mix-up: the ' + nA + ' boxes on rack ' + esc(rackNo(A)) + ' go to the other rack (same shelf and place), and its boxes come here.</p>' +
        '<label class="lbl">With rack</label><div class="rsrow">' + racks.map(function (x) { return '<button type="button" class="rs' + (x.id === bId ? ' on' : '') + '" data-swr="' + esc(x.id) + '" style="border-color:' + mkCol(rackModelOf(x)) + '">' + esc(rackNo(x)) + '</button>'; }).join('') + '</div>' +
        (bId ? '<p class="hint"><b>' + nA + '</b> boxes R' + '' + esc(rackNo(A)).replace(/^R/, '') + ' → ' + esc(rackNoOf(bId)) + ' · <b>' + nB + '</b> boxes ' + esc(rackNoOf(bId)) + ' → ' + esc(rackNo(A)) + '</p>' : '') +
        '<p class="hint">Nothing is saved until you tap <b>💾 Save</b> (or <b>↶ Undo</b>) at the bottom.</p>' +
        '<div class="btns"><button type="button" class="big" data-x="close">Cancel</button><button type="button" class="big ok" data-x="stay" id="swGo"' + (bId ? '' : ' disabled') + '>⇄ Swap them</button></div>');
      qsa('#modalBody [data-swr]').forEach(function (b) { b.onclick = function () { bId = b.dataset.swr; draw(); }; });
      $('swGo').onclick = function () {
        var B = rackOn(m, bId), fromA = boxesOn(aId), fromB = boxesOn(bId), taken = { a: {}, b: {} }, odd = [];
        var fits = function (r, sh, sl) { var L = layersOf(r); return sh >= 1 && sh <= L.length && sl >= 1 && sl <= L[sh - 1].n; };
        var plan = [];
        fromA.forEach(function (o) { plan.push({ box: o.box, to: B, tk: taken.b, shelf: o.shelf, slot: o.slot }); });
        fromB.forEach(function (o) { plan.push({ box: o.box, to: A, tk: taken.a, shelf: o.shelf, slot: o.slot }); });
        plan.forEach(function (p) { if (fits(p.to, p.shelf, p.slot)) { p.tk[p.shelf + '/' + p.slot] = 1; p.ok = true; } });
        plan.forEach(function (p) {
          if (p.ok) { dragDraft[normLoc_(p.box)] = p.to.id + '/' + p.shelf + '/' + p.slot; return; }
          var L = layersOf(p.to), spot = null;
          for (var s2 = 1; s2 <= L.length && !spot; s2++) for (var c = 1; c <= L[s2 - 1].n && !spot; c++) if (!p.tk[s2 + '/' + c]) spot = s2 + '/' + c;
          if (spot) { p.tk[spot] = 1; dragDraft[normLoc_(p.box)] = p.to.id + '/' + spot; odd.push(p.box); } else odd.push(p.box + ' (no room)');
        });
        closeModal(); dragBar(); renderAll();
        toast('Swapped: ' + fromA.length + ' boxes → ' + rackNo(B) + ', ' + fromB.length + ' boxes → ' + rackNo(A) + '. Check, then tap 💾 Save.' + (odd.length ? ' Placed in a free spot (place did not exist): ' + odd.join(', ') : ''), odd.length ? 'bad' : 'good');
      };
    };
    draw();
  }
  function showBoxInfo(el, loc, open, after, quiet) { if (!el) return; el.innerHTML = loc ? boxInfoHtml(loc, open) : ''; bindBoxInfo(el, after); if (loc && !quiet) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  var rkShown = {};   // Racks tab: rack id -> {box} or {hit} tapped last, shown again after the list is redrawn (background refresh)
  function whereBox(loc) {
    loc = normLoc_(loc);
    var pl = placeOf(loc), m = mapData(), r = pl && rackOn(m, pl.rack), rows = inBox(loc);
    var what = rows.map(function (x) { return esc(P[x.sku].name) + ' <b>(' + num(x.qty) + ')</b>'; }).join(' · ') || '<i>empty now</i>';
    if (!pl || !r) {
      modal('<h3 class="formtitle">📍 Where is ' + esc(loc) + '?</h3><p class="hint">' + what + '</p><div class="warn">This box has no place on a rack yet.</div>' +
        '<div class="btns"><button type="button" class="big" data-x="close">Close</button><button type="button" class="big ok" data-x="stay" id="whSet"><svg class="ic" aria-hidden="true"><use href="#i-pin"/></svg> Set its place</button></div>' +
        (isSup() ? '<p class="hint" style="text-align:center"><button type="button" class="pvbtn" id="whDel"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Delete box</button></p>' : ''));
      if ($('whDel')) $('whDel').onclick = function () { askDeleteBox(loc); };
      $('whSet').onclick = function () { askPlace(loc, function () { whereBox(loc); }); };
      return;
    }
    var mk = rackModelOf(r);
    modal('<h3 class="formtitle">📍 ' + esc(loc) + '</h3><p class="hint" style="margin-top:-4px">' + what + '</p>' +
      '<div class="whbig">RACK <b>' + esc(rackNo(r)) + '</b> · SHELF <b>' + pl.shelf + '</b> · BOX <b>' + pl.slot + '</b></div>' +
      '<p class="hint">' + esc(placeText(pl)) + (mkTag(mk) ? ' · ' + esc(mkTag(mk)) : '') + (r.name ? ' · ' + esc(r.name) : '') + '</p>' +
      '<div id="whRack" class="whrack">' + rackSvg(r, pl, loc, rackOcc(r.id, loc)) + '</div><div id="whInfo">' + boxInfoHtml(loc, false) + '</div>' +
      '<p class="hint">Yellow = this box. <b>Tap</b> another box to pick it · <b>drag</b> a box onto another spot to swap them, then <b>💾 Save</b>.</p>' +
      '<div class="btns"><button type="button" class="big" data-x="close">Close</button>' + (rows.length ? '<button type="button" class="big go" data-x="stay" id="whWay"><svg class="ic" aria-hidden="true"><use href="#i-map"/></svg> Show me the way</button>' : '') + '</div>' +
      '<p class="hint" style="text-align:center"><button type="button" class="pvbtn" id="whMove"><svg class="ic" aria-hidden="true"><use href="#i-pin"/></svg> Change place</button> <button type="button" class="pvbtn" id="whParts">⇄ Move some parts</button>' +
      (isSup() ? ' <button type="button" class="pvbtn" id="whFix"><svg class="ic" aria-hidden="true"><use href="#i-edit"/></svg> Fix quantity</button> <button type="button" class="pvbtn" id="whDel"><svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg> Delete box</button>' : '') + '</p>');
    if ($('whFix')) $('whFix').onclick = function () { if (!rows.length) return toast('The box is empty', 'bad'); askRemove(rows[0].sku, loc); };
    if ($('whDel')) $('whDel').onclick = function () { askDeleteBox(loc); };
    if ($('whWay')) $('whWay').onclick = function () { closeModal(); showWay(rows[0].sku, loc); };
    if ($('whParts')) $('whParts').onclick = function () { askMoveParts(loc); };
    $('whMove').onclick = function () { askPlace(loc, function () { whereBox(loc); }); };
    bindBoxInfo($('whInfo'), function () { whereBox(loc); });
    rackDrag(document.querySelector('#whRack svg'), r, { onTap: function (box, hit) { if (box && box !== loc) whereBox(box); else if (!box) showSpotInfo($('whInfo'), r, hit, function () { whereBox(loc); }); }, after: function () { renderAll(); whereBox(loc); } });
  }
  function previewOne(loc) {
    var b = labelBox(normLoc_(loc)); if (!b) return;
    var kind = b.type === 'TOTE' ? 'TOTE' : 'BIN';
    withQr().then(function () {
      var L4 = LAYOUTS[$('labelLayout').value], w = kind === 'BIN' ? L4[2] : 148.5, h = kind === 'BIN' ? L4[3] : 105;
      modal('<h3 class="formtitle mono">' + esc(b.loc) + ' · sticker</h3><div class="pvwrap one"><div class="pvone' + (kind === 'BIN' && L4 === LAYOUTS.roll ? ' roll' : '') + '" style="width:' + w + 'mm;height:' + h + 'mm">' + (kind === 'BIN' ? binLabel(b) : toteLabel(b)) + '</div></div>' +
        '<p class="hint">' + (kind === 'BIN' ? 'Real size ' + w + ' × ' + h + ' mm (' + esc($('labelLayout').selectedOptions[0].textContent) + '), shown bigger.' : 'White box label: 148.5 × 105 mm, 4 per A4 landscape sheet.') + '</p>' +
        '<div class="btns"><button type="button" class="big" data-x="close">Close</button><button type="button" class="big go" data-x="stay" id="pvOnePrint">Print this one</button></div>');
      $('pvOnePrint').onclick = function () {
        closeModal(); lbMode = kind; lbSel = {}; lbSel[b.loc] = true;
        qsa('#labelSeg button').forEach(function (x) { x.classList.toggle('on', x.dataset.lb === lbMode); });
        $('labelLayout').style.display = lbMode === 'BIN' ? '' : 'none';
        $('labelNew').checked = false; renderLabels(); $('labelPrint').onclick();
      };
      var wrap = document.querySelector('#modalBody .pvwrap'), one = document.querySelector('#modalBody .pvone');
      setTimeout(function () { var s = Math.min(3, (wrap.clientWidth - 6) / one.offsetWidth); one.style.transform = 'scale(' + s + ')'; wrap.style.height = Math.ceil(one.offsetHeight * s + 6) + 'px'; }, 0);
    });
  }

  var rollOnce = false;
  $('labelRoll').onclick = function () {
    if (!selectedForPrint().length) return toast('Tick the labels to print first', 'bad');
    rollOnce = true; $('labelPrint').onclick();
  };
  if (window.innerWidth > 700) $('lbSet').open = true;   // desktop: settings shown as before; phone: folded
  $('labelPrint').onclick = function () {
    var chosen = selectedForPrint();
    if (lbMode === 'RACK') {
      if (!chosen.length) return toast('Tick the rack signs to print first', 'bad');
      $('printArea').innerHTML = rackPages(chosen);
      setTimeout(function () { window.print(); }, 150);
      return;
    }
    if (!chosen.length) return toast('Tick the labels to print first', 'bad');
    if (lbMode === 'PART') {   // part labels: just print (no "printed" tracking)
      $('printArea').innerHTML = labelPages('PART', chosen);
      setTimeout(function () { window.print(); }, 150);
      return;
    }
    withQr().then(function () {
      $('printArea').innerHTML = labelPages(lbMode, chosen);
      setTimeout(function () {
        window.print();
        var locs = chosen.map(function (b) { return b.loc; }).filter(function (k, i, a) { return a.indexOf(k) === i; });   // a carton in small boxes prints several stickers
        modal('<h3 class="formtitle">Did the labels print OK?</h3><p class="hint">' + locs.length + ' label' + (locs.length > 1 ? 's' : '') + ': ' + esc(locs.join(', ')) + '</p>' +
          '<div class="btns"><button type="button" class="big" data-x="no">No, keep them on the list</button><button type="button" class="big ok" data-x="yes">Yes, mark printed</button></div>', function (x) {
          if (x !== 'yes') return;
          api('markPrinted', { locs: locs }).then(function () { toast(locs.length + ' label' + (locs.length > 1 ? 's' : '') + ' marked printed', 'good'); lbSel = {}; return refresh(); })
            .catch(function (e) { toast(e.business ? e.message : 'Needs a connection. Try again.', 'bad'); });
        });
      }, 150);
    });
  };

  /* ---------------- SETUP ---------------- */
  function renderSetup() {
    var m = mode();
    renderPlan();
    $('prefDark').checked = !!prefs.dark; $('prefSound').checked = prefs.sound !== false;
    $('connFields').style.display = EMBED || window.PREVIEW_ONLY ? 'none' : '';
    $('cfgSave').style.display = EMBED ? 'none' : '';
    $('demoPanel').style.display = m === 'DEMO' ? '' : 'none';
    $('connHint').textContent = m === 'EMBED' ? 'Opened from the Apps Script link. Connected to the Google Sheet.' :
      m === 'LIVE' ? 'Connected to the Google Sheet. Every device using this URL sees the same stock.' :
      'Not connected: demo mode. Paste the web app URL from the Apps Script setup to go live.';
    if (document.activeElement !== $('cfgUrl')) $('cfgUrl').value = cfg.url || '';
    $('appVer').textContent = 'App version ' + APP_VERSION;
    $('meInfo').textContent = signedIn() ? cfg.user + ' · ' + (ROLES[cfg.role] || 'Mechanic') + (cfg.user === ADMIN_NAME ? ' (admin PIN: use it to create the first supervisor)' : '') : 'Not signed in';
    var staff = snap.staff || [];
    $('staffList').innerHTML = staff.length ? staff.map(function (x) {
      var me = x.name === cfg.user;
      return '<div class="item staffrow' + (x.active ? '' : ' off') + '"><div class="grow"><div class="t1">' + esc(x.name) + (me ? ' (you)' : '') + '</div>' +
        '<div class="t2"><b>' + esc(ROLES[x.role] || x.role) + '</b>' + (x.active ? '' : ' · disabled') + (x.has_pin ? '' : ' · no PIN yet') + '</div></div>' +
        '<button data-pin="' + esc(x.name) + '">Reset PIN</button>' +
        (me ? '' : '<button data-role="' + esc(x.name) + '">' + (x.role === 'supervisor' ? 'Make mechanic' : 'Make supervisor') + '</button>' +
        '<button class="' + (x.active ? 'no' : 'ok') + '" data-onoff="' + esc(x.name) + '">' + (x.active ? 'Disable' : 'Enable') + '</button>') + '</div>';
    }).join('') : '<p class="hint empty">No staff yet. Add the 5 people above, each with their own PIN.</p>';
    qsa('[data-pin]', $('staffList')).forEach(function (b) { b.onclick = function () { resetPin(b.dataset.pin); }; });
    qsa('[data-role]', $('staffList')).forEach(function (b) {
      b.onclick = function () { var x = staffBy(b.dataset.role); setStaff({ name: x.name, role: x.role === 'supervisor' ? 'mechanic' : 'supervisor' }, x.name + ' is now a ' + (x.role === 'supervisor' ? 'mechanic' : 'supervisor')); };
    });
    qsa('[data-onoff]', $('staffList')).forEach(function (b) {
      b.onclick = function () { var x = staffBy(b.dataset.onoff); setStaff({ name: x.name, active: !x.active }, x.name + (x.active ? ' disabled' : ' enabled')); };
    });
  }
  function staffBy(name) { return (snap.staff || []).filter(function (x) { return x.name === name; })[0]; }
  function setStaff(p, okMsg) {
    return api('setStaff', p).then(function () { toast(okMsg, 'good'); return refresh(); }).catch(function (e) { toast(e.message, 'bad'); throw e; });
  }
  function resetPin(name) {
    modal('<h3>New PIN for ' + esc(name) + '</h3><p class="hint">4 to 8 digits. Tell ' + esc(name) + ' the new PIN. The old one stops working.</p>' +
      '<input id="newPin" type="password" inputmode="numeric" maxlength="8" class="countBig" autocomplete="new-password">' +
      '<div class="btns"><button class="big" data-x="cancel">Cancel</button><button class="big ok" data-x="stay" id="newPinGo">Save PIN</button></div>');
    $('newPinGo').onclick = function () {
      var v = $('newPin').value.trim(); if (!pinOk_(v)) return toast('PIN must be 4 to 8 digits', 'bad');
      closeModal();
      var mine = name === cfg.user;
      api('setStaff', { name: name, new_pin: v }).then(function () {
        if (mine) { cfg.pin = v; save('inv.cfg', cfg); }
        toast('PIN changed for ' + name, 'good'); return refresh();
      }).catch(function (e) { toast(e.message, 'bad'); });
    };
  }
  function saveUrl(url) {
    url = String(url || '').trim();
    if (url && !/^https:\/\/script\.google(usercontent)?\.com\/.+\/exec$/.test(url)) { toast('The URL should start with https://script.google.com/ and end with /exec', 'bad'); return false; }
    if (url !== (cfg.url || '')) { cfg.user = ''; cfg.pin = ''; cfg.role = ''; }   // another stock sheet has its own staff
    cfg.url = url; save('inv.cfg', cfg);
    snap = { parts: [], locations: [], staff: [], counts: [], version: -1 }; index();
    return true;
  }
  $('cfgSave').onclick = function () {
    var was = cfg.url || '';
    if (!saveUrl($('cfgUrl').value)) return;
    if ((cfg.url || '') !== was || !signedIn()) { showSignIn(mode() === 'DEMO' ? 'Demo mode. Sign in.' : 'Connected. Sign in with your name and PIN.'); return; }
    toast('Connecting…'); refresh().then(function () { if (online) toast('Connected ✓', 'good'); });
  };
  $('signOut').onclick = function () {
    if (window.PREVIEW_ONLY) save('inv.previewOut', true);
    var w = queue.filter(function (q) { return q.status === 'wait' && q.by === cfg.user; }).length;
    cfg.user = ''; cfg.pin = ''; cfg.role = ''; save('inv.cfg', cfg);
    showSignIn(w ? 'Signed out. ' + w + ' of your actions are still waiting to send and will be sent under your name.' : 'Signed out.');
  };
  $('locSku').addEventListener('input', function () { var p = P[this.value.trim().toUpperCase()]; $('locSkuName').textContent = p ? p.name + ' (' + MODELS[p.model].name + ')' : ''; });
  $('locSave').onclick = function () {
    var p = { loc: $('locId').value.trim().toUpperCase(), sku: $('locSku').value.trim().toUpperCase(), min: num($('locMin').value), qty: num($('locQty').value), device: cfg.device };
    api('saveLocation', p).then(function () { toast('Saved ' + p.loc, 'good'); $('locId').value = ''; $('locQty').value = 0; return refresh(); }).catch(function (e) { toast(e.message, 'bad'); });
  };
  $('bulkGo').onclick = function () {
    var rows = $('bulkText').value.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean).map(function (s) {
      var c = s.split(/[,;\t]/).map(function (x) { return x.trim(); });
      return { loc: (c[0] || '').toUpperCase(), sku: (c[1] || '').toUpperCase(), qty: num(c[2]), min: c[3] === undefined ? (isTote_(c[0]) ? 0 : 2) : num(c[3]) };
    });
    if (!rows.length) return;
    var out = $('bulkOut'), done = [], i = 0;
    $('bulkGo').disabled = true;
    var next = function () {
      if (i >= rows.length) {
        $('bulkGo').disabled = false;
        var ok = done.filter(function (r) { return r.ok; }).length, bad = done.filter(function (r) { return r.error; });
        out.innerHTML = ok + ' loaded, ' + done.filter(function (r) { return r.skipped; }).length + ' skipped (already exist), ' + bad.length + ' with problems' +
          (bad.length ? ':<br>' + bad.map(function (r) { return esc(r.loc) + ': ' + esc(r.error); }).join('<br>') : '.');
        return refresh();
      }
      var chunk = rows.slice(i, i + 40); i += 40;
      out.textContent = 'Loading ' + Math.min(i, rows.length) + ' of ' + rows.length + '…';
      api('saveLocations', { rows: chunk, device: cfg.device }).then(function (r) { done = done.concat(r.results); next(); })
        .catch(function (e) { $('bulkGo').disabled = false; out.textContent = 'Stopped: ' + e.message; });
    };
    next();
  };
  $('staffAdd').onclick = function () {
    var n = $('staffName').value.trim(), pin = $('staffPin').value.trim(), role = $('staffRole').value;
    if (!n) return toast('Enter a name', 'bad');
    if (!pinOk_(pin)) return toast('PIN must be 4 to 8 digits', 'bad');
    api('addStaff', { name: n, role: role, new_pin: pin }).then(function () {
      $('staffName').value = ''; $('staffPin').value = ''; toast('Added ' + n + ' (' + ROLES[role] + ')', 'good'); return refresh();
    }).catch(function (e) { toast(e.message, 'bad'); });
  };
  /* ---- Register a new part: pick the model, type the name and SKU, add photos.  The app code and ABC class are made automatically. ---- */
  var reg = { model: '', sys: '', sysSet: false, photos: [] };   // photos: data URLs waiting to be saved with the part
  function regGuessSys(name) {
    var n = String(name || '').toLowerCase();
    if (/screw|bolt|nut\b|washer|rivet|clip|spring|pin\b|plug|o-ring|gasket|seal|sticker|cap\b/.test(n)) return 'FST';
    if (/battery|bms|pcb|cable|wire|harness|connector|iot|light|lamp|charger|charging|controller|display|dashboard|switch|sensor|throttle|bell|horn|board|lock|speaker|antenna|fuse|motor controller/.test(n)) return 'ELC';
    if (/tire|tyre|wheel|brake|hub|rim|tube|disc|caliper|pad|fork|suspension|shock|motor/.test(n)) return 'WHL';
    if (/chain|pedal|crank|gear|sprocket|belt|derailleur|freewheel|cassette|bottom bracket/.test(n)) return 'DRV';
    return 'BDY';
  }
  function regCodeFor(model, sys, name) {
    var words = String(name || '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
    var stem = words.map(function (w) { return /^[A-Z]{2,4}$/.test(w) ? w : /^\d+$/.test(w) ? '' : w[0]; }).join('').slice(0, 8) || 'PART';
    var base = model + '-' + sys + '-' + stem, code = base, n = 2;
    while (P[code]) code = base + (n++);
    return code;
  }
  function regAbc(sys, price) {
    if (sys === 'FST') return 'C';
    var pr = Number(price); if (price !== '' && pr >= 0) return pr >= 20 ? 'A' : pr >= 3 ? 'B' : 'C';
    return sys === 'ELC' ? 'A' : 'B';
  }
  function regDraw() {
    if (!$('regPanel')) return;
    if (!reg.sysSet) reg.sys = $('partName').value.trim() ? regGuessSys($('partName').value) : reg.sys;
    qsa('#regModel [data-rm]').forEach(function (b) { b.classList.toggle('on', b.dataset.rm === reg.model); });
    qsa('#regSys [data-rs]').forEach(function (b) { b.classList.toggle('on', b.dataset.rs === reg.sys); });
    var ns = $('partNs').value.trim(), dup = ns && Object.keys(P).filter(function (k) { return String(P[k].ns_sku || '').trim() === ns; })[0];
    $('regDup').innerHTML = dup ? '⚠ SKU ' + esc(ns) + ' is already registered: <b>' + esc(P[dup].name) + '</b> (' + esc(MODEL_TAG[P[dup].model] || P[dup].model) + '). <button type="button" class="pvbtn" id="regOpen">Open it</button>' : '';
    if ($('regOpen')) $('regOpen').onclick = function () { showTab('take'); openPart(dup); };
    $('regPhotos').innerHTML = reg.photos.map(function (d, i) { return '<span class="regph" style="background-image:url(\'' + d + '\')"><button type="button" data-rpx="' + i + '" title="Remove">✕</button></span>'; }).join('');
    qsa('#regPhotos [data-rpx]').forEach(function (b) { b.onclick = function () { reg.photos.splice(Number(b.dataset.rpx), 1); regDraw(); }; });
    var ok = reg.model && reg.sys && $('partName').value.trim();
    $('regCode').textContent = ok ? 'App code (made automatically): ' + regCodeFor(reg.model, reg.sys, $('partName').value) + (reg.photos.length ? ' · ' + reg.photos.length + ' photo' + (reg.photos.length > 1 ? 's' : '') : '') : (!reg.model ? 'Pick the model first.' : '');
  }
  qsa('#regModel [data-rm]').forEach(function (b) { b.hidden = SITE_MODELS.indexOf(b.dataset.rm) < 0; b.onclick = function () { reg.model = b.dataset.rm; regDraw(); }; });
  if (SITE !== 'UAE') ['1', '2', '3'].forEach(function (d) { var o = document.querySelector('#schedDay option[value="' + d + '"]'), m = SITE_MODELS[d - 1]; if (o) o.textContent = o.textContent.split(' · ')[0] + ' · ' + (m ? TAGS[m] + ' A-items' : 'no model count'); });
  qsa('#regSys [data-rs]').forEach(function (b) { b.onclick = function () { reg.sys = b.dataset.rs; reg.sysSet = true; regDraw(); }; });
  $('partName').addEventListener('input', regDraw); $('partNs').addEventListener('input', regDraw);
  function regAddPhoto(dataUrl) {
    if (reg.photos.length >= MAX_PHOTOS) return toast('Up to ' + MAX_PHOTOS + ' photos', 'bad');
    shrink(dataUrl, 480, .75).then(function (d) { return d && d.length < 49000 ? d : shrink(dataUrl, 320, .6); }).then(function (d) {
      if (!d) return toast('That file is not a photo', 'bad');
      reg.photos.push(d); regDraw();
    });
  }
  $('regCam').onclick = function () { picCamera(function (d) { closeModal(); regAddPhoto(d); }, '📸 Photo of the new part'); };
  $('regGal').onclick = function () { $('regFile').value = ''; $('regFile').click(); };
  $('regFile').onchange = function () {
    [].slice.call(this.files || []).forEach(function (f) { var r = new FileReader(); r.onload = function () { regAddPhoto(r.result); }; r.readAsDataURL(f); });
  };
  if ($('fxSave')) $('fxSave').onclick = function () {
    var v = Number($('fxRate').value);
    if (!(v > 0.5 && v < 3)) return toast('Type the rate, e.g. 1.12 (dollars for 1 euro)', 'bad');
    api('saveSetting', { key: 'usdPerEur', value: String(v) }).then(function () {
      var row = (snap.settings = snap.settings || []).filter(function (x) { return x.key === 'usdPerEur'; })[0];
      if (row) row.value = String(v); else snap.settings.push({ key: 'usdPerEur', value: String(v) });
      applyFx(); renderAll(); toast('Exchange rate saved: 1 € = $ ' + v, 'good');
    }).catch(function (e) {
      if (e.business && /Unknown setting/.test(e.message)) {   // backend not updated yet: keep it on this device
        try { localStorage.setItem('inv.usdPerEur', String(v)); } catch (x) {}
        applyFx(); renderAll(); return toast('Saved on this device only (1 € = $ ' + v + '). Paste and deploy the new backend files to share it with every phone.', 'good');
      }
      toast(e.business ? e.message : 'Saving needs a connection. Try again.', 'bad');
    });
  };
  $('partSave').onclick = function (ev, ok) {
    var name = $('partName').value.trim(), ns = $('partNs').value.trim(), price = $('partPrice').value.trim(), weight = $('partWeight').value.trim();
    if (!reg.model) return toast('Pick the model: 400C, C1, A200 or Universal', 'bad');
    if (!name) { $('partName').focus(); return toast('Enter the part name', 'bad'); }
    if (!reg.sys) return toast('Pick the group', 'bad');
    var dup = ns && Object.keys(P).filter(function (k) { return String(P[k].ns_sku || '').trim() === ns; })[0];
    if (dup && !ok) return ask('SKU ' + ns + ' is already registered as "' + P[dup].name + '". Register another part with the same SKU?', 'Register it', function () { $('partSave').onclick(null, true); });
    var p = { sku: regCodeFor(reg.model, reg.sys, name), name: name, abc: regAbc(reg.sys, price), ns_sku: ns, price_eur: price, weight_g: weight };
    if (reg.photos.length) p.photo_id = '';   // the photos below become its photos
    var photos = reg.photos.slice(), btn = $('partSave');
    btn.disabled = true;
    api('savePart', p).then(function () {
      P[p.sku] = P[p.sku] || Object.assign({ model: reg.model, system: reg.sys, more_photos: '' }, p);
      var i = 0;
      var next = function () {
        if (i >= photos.length) return Promise.resolve();
        btn.textContent = 'Saving photo ' + (i + 1) + ' of ' + photos.length + '…';
        var d = photos[i++];
        return api('setPhoto', { sku: p.sku, data: d, action: 'add' }).then(function (r) {
          photoMem[r.id] = d; cachePut(r.id, d);
          if (P[p.sku]) { P[p.sku].photo_id = r.photo_id != null ? r.photo_id : (P[p.sku].photo_id || r.id); if (r.more_photos != null) P[p.sku].more_photos = r.more_photos; }
        }).then(next);
      };
      return next().then(function () {
        toast('Registered: ' + name + ' (' + (MODEL_TAG[reg.model] || reg.model) + ')' + (photos.length ? ' with ' + photos.length + ' photo' + (photos.length > 1 ? 's' : '') : ''), 'good');
        doneBanner('✅ ' + name + ' registered', (MODEL_TAG[reg.model] || reg.model) + ' · SKU ' + (ns || p.sku) + '. Give it a box: open the part, ➕ Add stock.');
        $('partName').value = ''; $('partNs').value = ''; $('partPrice').value = ''; $('partWeight').value = '';
        reg.photos = []; reg.sysSet = false; reg.sys = '';
        return refresh();
      });
    }).catch(function (e) { toast(e.business ? e.message : 'Saving needs a connection. Try again.', 'bad'); })
      .then(function () { btn.disabled = false; btn.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-plus"/></svg> Register part'; regDraw(); });
  };
  regDraw();
  /* --- Part photos: read the catalogue file in this browser, shrink each photo, save to the Photos tab --- */
  function jsonAfter(text, marker) {
    var i = text.indexOf(marker); if (i < 0) return null;
    i = text.indexOf('{', i); var depth = 0, str = false, q = '', esc2 = false;
    for (var j = i; j < text.length; j++) {
      var c = text[j];
      if (str) { if (esc2) esc2 = false; else if (c === '\\') esc2 = true; else if (c === q) str = false; continue; }
      if (c === '"' || c === "'") { str = true; q = c; } else if (c === '{') depth++; else if (c === '}') { if (--depth === 0) return JSON.parse(text.slice(i, j + 1)); }
    }
    return null;
  }
  function shrink(dataUrl, max, quality) {
    return new Promise(function (ok) {
      var img = new Image();
      img.onload = function () {
        var s = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        ok(c.toDataURL('image/jpeg', quality));
      };
      img.onerror = function () { ok(null); };
      img.src = dataUrl;
    });
  }
  $('photoGo').onclick = function () {
    var f = $('photoFile').files[0], out = $('photoOut');
    if (!f) return toast('Choose the catalogue file first', 'bad');
    $('photoGo').disabled = true; out.textContent = 'Reading the file…';
    f.text().then(function (text) {
      var data = jsonAfter(text, 'const DATA ='), thumbs = jsonAfter(text, 'const THUMBS =');
      if (!data || !thumbs || !data.parts) throw new Error('This is not the spare parts catalogue file');
      var want = {}, bySku = {}, link = {};
      snap.parts.forEach(function (p) { if (p.photo_id) want[p.photo_id] = 1; else if (p.ns_sku) bySku[String(p.ns_sku).trim()] = p.sku; });
      var pick = {};
      data.parts.forEach(function (cp) {
        var code = String(cp.sku || '').trim();
        if (!code || code === '#N/A' || code === 'Not found') code = ((/^img\d*\/(.+?) - /.exec(cp.id || '') || [])[1] || '').trim();
        if (code && !want[code] && bySku[code]) link[code] = bySku[code];   // a part with no photo yet: found by its SKU, gets this photo
        if (!code || !(want[code] || link[code]) || pick[code]) return;
        var src = [cp.id].concat(cp.alts || []).filter(function (k) { return k && thumbs[k]; })[0];
        if (src) pick[code] = thumbs[src];
      });
      var ids = Object.keys(pick), done = 0, saved = 0;
      if (!ids.length) throw new Error('No photos in the file match the parts list');
      var next = function () {
        var links = Object.keys(link).filter(function (c) { return pick[c]; });
        if (done >= ids.length && links.length) {   // give those parts their photo
          var c0 = links[0]; out.textContent = 'Linking the photo to ' + c0 + '…';
          return api('savePart', { sku: link[c0], photo_id: c0 }).then(function () { delete link[c0]; next(); })
            .catch(function (e) { out.textContent = 'Photos saved, but linking ' + c0 + ' stopped: ' + e.message + '. Tap Load photos again.'; $('photoGo').disabled = false; });
        }
        if (done >= ids.length) {
          out.textContent = saved + ' photos saved. Phones show them the next time a part is opened.'; refresh();
          photoMem = {}; qsa('[data-photo]').forEach(function (el) { delete el.dataset.state; }); renderAll(); syncPhotos(true);
          $('photoGo').disabled = false; return;
        }
        var batch = ids.slice(done, done + 12);
        Promise.all(batch.map(function (id) { return shrink(pick[id], 360, .72).then(function (d) { return d && d.length < 49000 ? { id: id, data: d } : shrink(pick[id], 240, .6).then(function (d2) { return d2 ? { id: id, data: d2 } : null; }); }); }))
          .then(function (items) { return api('savePhotos', { items: items.filter(Boolean) }); })
          .then(function (r) {
            saved += r.saved; done += batch.length;
            out.textContent = 'Saving photos… ' + done + ' of ' + ids.length;
            next();
          }).catch(function (e) { out.textContent = 'Stopped after ' + saved + ' photos: ' + e.message + '. Tap Load photos again to continue.'; $('photoGo').disabled = false; });
      };
      out.textContent = ids.length + ' photos found. Saving…'; next();
    }).catch(function (e) { out.textContent = e.message; $('photoGo').disabled = false; });
  };
  $('demoReset').onclick = function () { delete memStore[sk('inv.demo')]; try { localStorage.removeItem(sk('inv.demo')); } catch (e) {} demo = null; queue = []; saveQueue(); refresh(); toast('Demo data reset', 'good'); };

  /* ---------------- sign-in ---------------- */
  function showSignIn(msg) {
    $('signin').classList.remove('hidden');
    $('siMsg').textContent = msg || '';
    $('siMsg').className = 'hint' + (/^(Signed out|Demo|Connected)/.test(msg || '') ? ' info' : '');
    $('siPin').value = '';
    $('siConn').style.display = EMBED || window.PREVIEW_ONLY ? 'none' : '';
    $('siUrl').value = cfg.url || '';
    var m = mode();
    $('siVer').textContent = 'App version ' + APP_VERSION;
    $('siConnHint').textContent = m === 'DEMO' ? 'Not connected yet: this is demo mode with sample data (demo PINs: Mechanic A 1111, Mechanic B 2222, Supervisor 9999, Admin 1234). Type your workshop code to connect to your stock.' : 'Connected to your stock sheet.';
    if (m === 'DEMO') $('siConn').open = true;
    setStatus();
    qsa('#siSite [data-site]').forEach(function (b) { b.classList.toggle('on', b.dataset.site === SITE); });
    var sel = $('siName');
    sel.innerHTML = '<option value="">Loading names…</option>';
    siteBad = '';
    api('staffNames', {}, { user: '', pin: '' }).then(function (r) {
      var rs = r.site || (m === 'DEMO' ? SITE : 'UAE');   // sheets from before 4.01 do not say: they are the UAE one
      if (rs !== SITE && SITES[rs]) {
        if (EMBED) { try { localStorage.setItem('inv.site', rs); } catch (e) {} location.reload(); return; }   // the link itself belongs to one location
        siteBad = 'This phone is connected to the ' + SITES[rs].name + ' sheet. Tap ' + SITES[rs].name + ' above, or connect the ' + SITES[SITE].name + ' sheet below.';
        $('siMsg').className = 'hint'; $('siMsg').textContent = siteBad; $('siConn').open = true;
      }
      var names = (r.names || []).concat([ADMIN_NAME]);
      sel.innerHTML = '<option value="">Choose your name…</option>' + names.map(function (n) {
        return '<option value="' + esc(n) + '">' + esc(n === ADMIN_NAME ? 'Admin (first setup)' : n) + '</option>';
      }).join('');
      if (cfg.lastUser && names.indexOf(cfg.lastUser) >= 0) sel.value = cfg.lastUser;
    }).catch(function (e) {
      sel.innerHTML = '<option value="' + ADMIN_NAME + '">Admin (first setup)</option>';
      $('siMsg').className = 'hint'; $('siMsg').textContent = 'Cannot reach the stock sheet: ' + e.message + '. Check the connection below.';
      $('siConn').open = true;
    });
  }
  var siteBad = '';
  qsa('#siSite [data-site]').forEach(function (b) {
    b.onclick = function () {
      if (b.dataset.site === SITE) return;
      try { localStorage.setItem('inv.site', b.dataset.site); } catch (e) {}
      location.reload();   // every screen, list and saved item is per location: start fresh
    };
  });
  function doSignIn() {
    var user = $('siName').value, pin = $('siPin').value.trim();
    if (siteBad) return toast(siteBad, 'bad');
    if (!user) return toast('Choose your name', 'bad');
    if (!pin) return toast('Type your PIN', 'bad');
    $('siGo').disabled = true; $('siMsg').textContent = '';
    api('whoami', {}, { user: user, pin: pin }).then(function (r) {
      cfg.user = r.name; cfg.pin = pin; cfg.role = r.role; cfg.lastUser = r.name; save('inv.cfg', cfg);
      $('signin').classList.add('hidden'); $('siPin').value = '';
      toast('Signed in as ' + r.name + ' (' + ROLES[r.role] + ')', 'good');
      snap.version = -1;
      return refresh().then(flush);
    }).catch(function (e) {
      $('siMsg').className = 'hint'; $('siMsg').textContent = e.message; beep(false);
    }).then(function () { $('siGo').disabled = false; });
  }
  $('siGo').onclick = doSignIn;
  $('siPin').addEventListener('keydown', function (e) { if (e.key === 'Enter') doSignIn(); });
  $('siUrlSave').onclick = function () { if (saveUrl($('siUrl').value)) showSignIn(mode() === 'DEMO' ? 'Demo mode. Sign in.' : 'Connected. Sign in with your name and PIN.'); };

  /* Workshop code: connect.json (next to the app) holds the /exec URL locked with PBKDF2 + AES-GCM.
     Made by tools/make_connect_code.js.  The code is typed once per device instead of the long URL. */
  function b64bytes(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function unlockUrl(code) {
    var norm = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (norm.length < 6) return Promise.reject(new Error('Type the full workshop code'));
    if (!(window.crypto && crypto.subtle)) return Promise.reject(new Error('This browser cannot unlock the code. Paste the link instead.'));
    return fetch(SITE === 'UAE' ? 'connect.json' : 'connect-' + SITE.toLowerCase() + '.json', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('No workshop code is set up for this app. Paste the link instead.');
      return r.json();
    }).then(function (c) {
      return crypto.subtle.importKey('raw', new TextEncoder().encode(norm), 'PBKDF2', false, ['deriveKey']).then(function (base) {
        return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64bytes(c.salt), iterations: c.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
      }).then(function (key) {
        return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64bytes(c.iv) }, key, b64bytes(c.ct));
      }).then(function (buf) { return new TextDecoder().decode(buf); }, function () { throw new Error('Wrong workshop code'); });
    });
  }
  function connectWithCode() {
    var btn = $('siCodeGo'); btn.disabled = true; btn.textContent = 'Checking…';
    unlockUrl($('siCode').value).then(function (url) {
      if (saveUrl(url)) { $('siCode').value = ''; showSignIn('Connected. Sign in with your name and PIN.'); }
    }).catch(function (e) { beep(false); toast(e.message, 'bad'); })
      .then(function () { btn.disabled = false; btn.textContent = 'Connect'; });
  }
  $('siCodeGo').onclick = connectWithCode;
  $('siCode').addEventListener('keydown', function (e) { if (e.key === 'Enter') connectWithCode(); });
  $('meBtn').onclick = function () { if (!signedIn()) showSignIn(); else showTab('setup'); };

  /* ---------------- start ---------------- */
  var handlers = { scanInput: scanTake, restockInput: scanRestock, countInput: scanCount };
  onEnter('scanInput', scanTake);
  onEnter('restockInput', scanRestock);
  onEnter('countInput', scanCount);

  document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
  window.addEventListener('online', function () { online = true; flush(); });
  setInterval(poll, 8000);
  setInterval(flush, 15000);
  try {
    if (!EMBED && !window.PREVIEW_ONLY && 'serviceWorker' in navigator && location.protocol === 'https:') {
      var hadSw = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.register('sw.js').then(function (reg) { reg.update(); }).catch(function () {});
      // a new version took over: reload once so the screens match it (pending actions are safe in the queue)
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        try { if (hadSw && !sessionStorage.getItem('inv.reloaded')) { sessionStorage.setItem('inv.reloaded', '1'); location.reload(); } } catch (e) {}
      });
    }
  } catch (e) {}   // some embedded pages do not allow offline storage; the app still works online

  /* ---------- updates: the website publishes version.json; a phone with an older copy updates itself ---------- */
  var updating = false;
  function forceUpdate(why) {
    if (updating) return; updating = true;
    toast(why || 'Updating to the new version…', 'good');
    var jobs = [];
    try { if (navigator.serviceWorker) jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.map(function (r) { return r.unregister(); })); })); } catch (e) {}
    try { if (window.caches) jobs.push(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return /^stocks-v\d+$/.test(k); }).map(function (k) { return caches.delete(k); })); })); } catch (e) {}
    Promise.all(jobs).catch(function () {}).then(function () { setTimeout(function () { location.reload(); }, 600); });   // waiting actions stay in the queue
  }
  var lastUpdateCheck = 0;
  function checkForUpdate(manual) {
    if (EMBED || window.PREVIEW_ONLY || !/^https?:/.test(location.protocol)) { if (manual) toast('This copy updates with the Apps Script deployment.', 'good'); return; }
    if (!manual && Date.now() - lastUpdateCheck < 10 * 60000) return;
    lastUpdateCheck = Date.now();
    fetch('version.json?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (v) {
      if (!v || !v.version) { if (manual) toast('Could not check for updates. Try again with internet.', 'bad'); return; }
      if (v.version !== APP_VERSION) {
        var key = 'inv.updatedTo', tried = load(key, '');
        if (tried === v.version && !manual) return;            // tried once already this session: do not loop
        save(key, v.version);
        forceUpdate('New version ' + v.version.split(' ')[0] + '. Updating…');
      } else if (manual) toast('You have the newest version (' + APP_VERSION.split(' ')[0] + ').', 'good');
    }).catch(function () { if (manual) toast('Could not check for updates. Try again with internet.', 'bad'); });
  }
  $('checkUpdate').onclick = function () { checkForUpdate(true); };
  document.addEventListener('visibilitychange', function () { if (!document.hidden) checkForUpdate(false); });
  setTimeout(function () { checkForUpdate(false); }, 1500);

  setStatus();

  /* Android Back button: closes what is open (big photo, camera, part window), then goes to the previous tab.
   * Only on the first screen with nothing open does Back leave the app.  A spare history entry catches each press. */
  function handleBack() {
    var big = document.querySelector('.photoBig'); if (big) { big.remove(); return true; }
    if (!$('camModal').classList.contains('hidden')) { closeCam(); return true; }
    if (!$('modal').classList.contains('hidden')) { closeModal(); sel = null; renderAll(); return true; }
    if (!$('signin').classList.contains('hidden')) return false;
    while (tabTrail.length) { var t = tabTrail.pop(); if (t !== current && tabAllowed(t)) { showTab(t, true); return true; } }
    if (current !== 'take') { showTab('take', true); return true; }
    return false;
  }
  if (!EMBED && window.history && history.pushState) {
    try {
      history.replaceState({ inv: 'base' }, '');
      history.pushState({ inv: 'guard' }, '');
      window.addEventListener('popstate', function () {
        if (handleBack()) history.pushState({ inv: 'guard' }, '');
        else history.back();   // nothing left to close: leave the app
      });
    } catch (e) {}
  }
  // Setup link: <app link>#connect=<Apps Script /exec URL> connects this device in one tap.
  // The /exec URL stays out of the public code; share the setup link only with your team.
  var hc = /^#connect=(.+)$/.exec(location.hash || '');
  if (hc && !EMBED) {
    history.replaceState(null, '', location.pathname + location.search);
    var want = decodeURIComponent(hc[1]).trim();
    if (want !== (cfg.url || '') && saveUrl(want)) { showSignIn('Connected. Sign in with your name and PIN.'); flush(); return; }
  }
  // the preview page opens straight inside, as the demo supervisor (Sign out shows the sign-in screen)
  if (window.PREVIEW_ONLY && !signedIn() && !load('inv.previewOut', false)) { cfg.user = 'Supervisor'; cfg.pin = '9999'; cfg.role = 'supervisor'; save('inv.cfg', cfg); }
  if (signedIn()) refresh().then(flush); else { showSignIn(); flush(); }
})();
