/**
 * Inventory/Stocks core logic.  Shared by:
 *   - the Google Apps Script backend (pasted as Core.gs, store = Google Sheet tabs)
 *   - the app's demo mode (store = browser localStorage)
 * Every stock change goes through move() or resolveCount(), and every one is written to
 * the Movements log.  Nothing changes a quantity without a log line.
 */
var TABLES = {
  Parts:     ['sku', 'name', 'model', 'system', 'abc', 'ns_sku', 'tier_code', 'fits', 'unit', 'notes', 'price_eur', 'weight_g', 'photo_id', 'hs_code', 'reorder_at', 'more_photos', 'material', 'ytd_consumed', 'part_category', 'ship_mode', 'in_transit_stock'],
  Locations: ['loc', 'type', 'sku', 'qty', 'min', 'sealed_date', 'last_count', 'notes', 'label_printed', 'place'],
  Movements: ['id', 'ts', 'type', 'sku', 'from_loc', 'to_loc', 'qty', 'mechanic', 'vehicle', 'note', 'device'],
  Counts:    ['id', 'ts', 'loc', 'sku', 'expected', 'counted', 'variance', 'counter', 'status', 'resolved_by', 'resolved_ts'],
  Staff:     ['name', 'pin_hash', 'role', 'active'],
  Settings:  ['key', 'value', 'updated', 'by'],   // shared settings, e.g. the workshop map
  // one row per received shipment (the stock itself goes into cartons CT-0001 ... in Locations)
  Shipments: ['id', 'ts', 'doc_type', 'doc_no', 'doc_date', 'received_date', 'supplier', 'site', 'pallet', 'cartons', 'lines', 'pcs', 'received_by', 'notes']
};
/** Where cartons are kept: WS = in the workshop, set aside until restock;  AUH = the Abu Dhabi warehouse (on pallets). */
var SITES = { WS: 'Workshop (set aside)', AUH: 'Abu Dhabi warehouse' };

/** Sign-in.  Each person has their own PIN.  The Staff tab stores SHA-256(name + ':' + PIN), never the PIN.
 *  'Admin' + the admin PIN from setup() always works, so the first supervisor can be created. */
var ADMIN_NAME = 'Admin';
var ROLES = { mechanic: 'Mechanic', supervisor: 'Supervisor' };
/** Only supervisors may run these.  Mechanics can take, return, damaged, receive, restock, seal, count and add new parts
 *  (changing an existing part is checked in savePart). */
var SUPERVISOR_OPS = { importConsumption: 1, placeOrder: 1, deletePart: 1, usage: 1, deleteBox: 1, resolveCount: 1, saveLocation: 1, saveLocations: 1, addStaff: 1, setStaff: 1, saveMap: 1, saveSetting: 1 };
/** These never need a sign-in (the sign-in screen needs the list of names). */
var PUBLIC_OPS = { staffNames: 1 };
/** Everything a mechanic may do: look, and take parts out.  Every other request needs a supervisor. */
var MECHANIC_OPS = { whoami: 1, snapshot: 1, version: 1, history: 1, move: 1 };

function pinOk_(pin) { return /^\d{4,8}$/.test(String(pin == null ? '' : pin)); }
function isActive_(r) { return !/^(no|false|0|n)$/i.test(String(r.active == null ? '' : r.active).trim()); }
function staffKey_(name, pin) { return String(name).trim() + ':' + String(pin); }

/** Finds the active Staff row whose name and PIN hash match.  rows = Staff tab rows. */
function matchStaff_(rows, user, hash) {
  user = String(user || '').trim();
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (String(r.name).trim() === user && r.pin_hash && String(r.pin_hash).toLowerCase() === String(hash).toLowerCase() && isActive_(r))
      return { name: String(r.name).trim(), role: r.role === 'supervisor' ? 'supervisor' : 'mechanic' };
  }
  return null;
}

/** Movement types and how they change stock. */
var MOVE_TYPES = {
  OUT:     'Taken for repair (out of bin)',
  RETURN:  'Returned unused (back to bin)',
  SCRAP:   'Damaged / scrapped from stock',
  RECEIVE: 'New delivery received',
  RESTOCK: 'Break seal: tote to bin',
  SEAL:    'Tote counted and sealed',
  TRANSFER:'Moved between bins',
  ADJUST:  'Count correction'
};

function Core(store) {
  this.s = store;
}

Core.prototype.nowIso = function () { return new Date().toISOString(); };

Core.prototype.snapshot = function () {
  return {
    parts: this.s.rows('Parts'),
    locations: this.s.rows('Locations'),
    staff: this.s.rows('Staff').filter(function (r) { return r.name; }).map(function (r) {
      return { name: String(r.name).trim(), role: r.role === 'supervisor' ? 'supervisor' : 'mechanic', active: isActive_(r), has_pin: !!r.pin_hash };
    }),
    counts: this.s.rows('Counts').filter(function (c) { return c.status === 'REVIEW'; }),
    settings: this.settingsRows_().map(function (r) { return { key: r.key, value: r.value, updated: r.updated }; }),
    shipments: this.shipmentRows_().slice(-300),
    version: this.s.version()
  };
};

/** A box can hold several parts: one Locations row per box + part.
 *  findLoc_(box, sku) = that part's row in the box (null if the part is not in it).
 *  findLoc_(box) = the box's first row (for "does this box exist"). */
Core.prototype.findLoc_ = function (loc, sku) {
  loc = normLoc_(loc); sku = sku ? String(sku).toUpperCase() : '';
  var rows = this.s.rows('Locations'), first = null;
  for (var i = 0; i < rows.length; i++) {
    if (normLoc_(rows[i].loc) !== loc) continue;
    if (!sku || rows[i].sku === sku) return rows[i];
    if (!first) first = rows[i];
  }
  return sku ? null : first;
};

/** Every row (part) in a box. */
Core.prototype.boxRows_ = function (loc) {
  loc = normLoc_(loc);
  return this.s.rows('Locations').filter(function (r) { return normLoc_(r.loc) === loc; });
};

Core.prototype.findPart_ = function (sku) {
  var rows = this.s.rows('Parts');
  for (var i = 0; i < rows.length; i++) if (rows[i].sku === sku) return rows[i];
  return null;
};

Core.prototype.log_ = function (m) {
  var row = {};
  TABLES.Movements.forEach(function (k) { row[k] = m[k] == null ? '' : m[k]; });
  row.ts = row.ts || this.nowIso();
  this.s.append('Movements', row);
};

function num_(v) { var n = Number(v); return isFinite(n) ? n : 0; }
function fail_(msg, extra) { var e = new Error(msg); e.extra = extra; throw e; }

/**
 * One stock movement.
 * p = {id, type, loc, to_loc, qty, mechanic, vehicle, note, device, force}
 *   OUT/SCRAP: loc loses qty.  RETURN/RECEIVE: loc gains qty.
 *   RESTOCK/TRANSFER: loc (tote / source bin) -> to_loc (pick bin).
 *   SEAL: loc (a tote) is set to exactly qty and stamped with today's seal date.
 */
Core.prototype.move = function (p) {
  if (!p.id) fail_('Missing movement id');
  if (this.s.hasMovement(p.id)) return { ok: true, duplicate: true };   // phone retried a sent action
  var type = String(p.type || '').toUpperCase();
  if (!MOVE_TYPES[type] || type === 'ADJUST') fail_('Unknown action ' + p.type);
  var qty = Math.round(num_(p.qty));
  if (qty <= 0) fail_('Quantity must be 1 or more');
  var src = this.findLoc_(p.loc, p.sku);
  if (!src) fail_(p.sku && this.findLoc_(p.loc) ? p.sku + ' is not in box ' + normLoc_(p.loc) : 'Location ' + p.loc + ' is not set up');
  if (!src.sku) fail_('Location ' + src.loc + ' has no part assigned');
  var now = this.nowIso(), out = { ok: true };

  if (type === 'OUT' || type === 'SCRAP') {
    var have = num_(src.qty);
    if (have < qty && !p.force)
      fail_('System shows only ' + have + ' in ' + src.loc, { code: 'SHORT', have: have });
    if (have < qty) this.flagCount_(src, 'Over-pick: system had ' + have + ', took ' + qty);
    this.s.update('Locations', src, { qty: have - qty });
    this.log_({ id: p.id, ts: now, type: type, sku: src.sku, from_loc: src.loc, qty: qty, mechanic: p.mechanic, vehicle: p.vehicle, note: p.note, device: p.device });
    if (type === 'OUT') this.used_(src.sku, qty);
  } else if (type === 'RETURN' || type === 'RECEIVE') {
    this.s.update('Locations', src, { qty: num_(src.qty) + qty });
    this.log_({ id: p.id, ts: now, type: type, sku: src.sku, to_loc: src.loc, qty: qty, mechanic: p.mechanic, vehicle: p.vehicle, note: p.note, device: p.device });
    if (type === 'RETURN') this.used_(src.sku, -qty);
  } else if (type === 'SEAL') {
    if (src.type !== 'TOTE') fail_(src.loc + ' is not a bulk tote');
    var was = num_(src.qty);
    this.s.update('Locations', src, { qty: qty, sealed_date: now.slice(0, 10), last_count: now.slice(0, 10) });
    this.log_({ id: p.id, ts: now, type: 'SEAL', sku: src.sku, to_loc: src.loc, qty: qty - was, mechanic: p.mechanic, note: 'Sealed with ' + qty + (p.note ? ' - ' + p.note : ''), device: p.device });
  } else { // RESTOCK / TRANSFER
    var dst = this.findLoc_(p.to_loc, src.sku);
    if (!dst) fail_(this.findLoc_(p.to_loc) ? normLoc_(p.to_loc) + ' has no ' + src.sku + ' yet. Use Move to another box.' : 'Location ' + p.to_loc + ' is not set up');
    if (num_(src.qty) < qty && !p.force)
      fail_('System shows only ' + num_(src.qty) + ' in ' + src.loc, { code: 'SHORT', have: num_(src.qty) });
    var left = num_(src.qty) - qty, movedSku = src.sku;
    var srcPatch = { qty: left };
    if (src.type === 'TOTE' && type === 'RESTOCK') srcPatch.sealed_date = left > 0 ? 'OPENED ' + now.slice(0, 10) : '';
    // everything moved out: the old box lets go of the part, so the part only shows in its new box
    if (left === 0) { srcPatch.sku = ''; srcPatch.min = 0; srcPatch.sealed_date = ''; srcPatch.last_count = ''; out.released = true; }
    this.s.update('Locations', src, srcPatch);
    if (left === 0) this.labelOutdated_(src.loc);
    this.s.update('Locations', dst, { qty: num_(dst.qty) + qty });
    this.log_({ id: p.id, ts: now, type: type, sku: movedSku, from_loc: src.loc, to_loc: dst.loc, qty: qty, mechanic: p.mechanic, note: p.note, device: p.device });
    out.to = { loc: dst.loc, sku: dst.sku, qty: num_(dst.qty) };
    out.loc = { loc: src.loc, sku: movedSku, qty: left, min: num_(src.min) };
  }
  this.s.bump();
  if (!out.loc) out.loc = { loc: src.loc, sku: src.sku, qty: num_(src.qty), min: num_(src.min) };
  out.version = this.s.version();
  return out;
};

/** Parts taken out (or returned) count toward ytd_consumed, so the reorder thresholds follow real use. */
Core.prototype.used_ = function (sku, d) {
  var part = this.findPart_(sku); if (!part) return;
  this.s.update('Parts', part, { ytd_consumed: String(Math.max(0, Math.round(num_(part.ytd_consumed)) + d)) });
};

Core.prototype.flagCount_ = function (loc, note) {
  this.s.append('Counts', { id: 'F' + Date.now(), ts: this.nowIso(), loc: loc.loc, sku: loc.sku, expected: num_(loc.qty), counted: '', variance: '', counter: note, status: 'REVIEW', resolved_by: '', resolved_ts: '' });
};

/**
 * Blind count.  p = {id, loc, sku, counted, counter, attempt}   (sku: which part in the box)
 * The counter never sees the system quantity.  First mismatch: nothing saved, asked to recount.
 * Second mismatch: saved as REVIEW for a supervisor.  A match stamps last_count.
 */
Core.prototype.count = function (p) {
  var seen = p.id && this.s.rows('Counts').filter(function (r) { return r.id === String(p.id); })[0];
  if (seen) return { ok: true, duplicate: true, saved: true, match: seen.status === 'OK', version: this.s.version() };   // phone retried a sent count
  var loc = this.findLoc_(p.loc, p.sku);
  if (!loc) fail_('Location ' + p.loc + (p.sku ? ' has no ' + p.sku : ' is not set up'));
  var counted = Math.round(num_(p.counted)), expected = num_(loc.qty), now = this.nowIso();
  if (counted < 0 || String(p.counted).trim() === '') fail_('Enter the number you counted');
  var match = counted === expected;
  if (!match && num_(p.attempt) < 2) return { ok: true, match: false, recount: true };
  this.s.append('Counts', {
    id: p.id || 'C' + Date.now(), ts: now, loc: loc.loc, sku: loc.sku, expected: expected, counted: counted,
    variance: counted - expected, counter: p.counter || '', status: match ? 'OK' : 'REVIEW', resolved_by: '', resolved_ts: ''
  });
  this.s.update('Locations', loc, { last_count: now.slice(0, 10) });
  this.s.bump();
  return { ok: true, match: match, saved: true, version: this.s.version() };
};

/** Supervisor decision on a REVIEW count.  p = {id, accept, by, counted (optional new figure)} */
Core.prototype.resolveCount = function (p) {
  var c = null, rows = this.s.rows('Counts');
  for (var i = 0; i < rows.length; i++) if (String(rows[i].id) === String(p.id)) c = rows[i];
  if (!c) fail_('Count ' + p.id + ' not found');
  if (c.status !== 'REVIEW') return { ok: true, already: c.status };
  var now = this.nowIso();
  if (p.accept) {
    var loc = this.findLoc_(c.loc, c.sku);
    if (!loc) fail_(c.loc + ' no longer has ' + c.sku);
    var target = p.counted !== undefined && p.counted !== '' ? Math.round(num_(p.counted)) : num_(c.counted);
    var delta = target - num_(loc.qty);
    this.s.update('Locations', loc, { qty: target, last_count: now.slice(0, 10) });
    this.log_({ id: 'ADJ-' + c.id, ts: now, type: 'ADJUST', sku: loc.sku, to_loc: loc.loc, qty: delta, mechanic: p.by, note: 'Count correction (was ' + (target - delta) + ', counted ' + target + ')', device: p.device });
  }
  this.s.update('Counts', c, { status: p.accept ? 'APPROVED' : 'REJECTED', resolved_by: p.by || '', resolved_ts: now });
  this.s.bump();
  return { ok: true, version: this.s.version() };
};

/**
 * Add or edit a bin/tote.  p = {loc, type, sku, min, qty, notes, by}
 * qty is only used when the location is new (opening stock) and is logged as ADJUST.
 */
Core.prototype.saveLocation = function (p) {
  var id = normLoc_(p.loc);
  if (!LOC_RE.test(id)) fail_('Box must look like C1-B014, A200-T003, R1-S3-B04, T-0001 or carton CT-0001');
  if (p.sku && !this.findPart_(p.sku)) fail_('Unknown SKU ' + p.sku);
  var type = isTote_(id) ? 'TOTE' : 'BIN';
  var ex = p.sku ? this.findLoc_(id, p.sku) : this.findLoc_(id), now = this.nowIso();
  if (!ex && p.sku) ex = this.boxRows_(id).filter(function (r) { return !r.sku; })[0] || null;   // an empty row of this box
  if (ex) {
    this.s.update('Locations', ex, { sku: p.sku || ex.sku, min: p.min === undefined ? ex.min : num_(p.min), notes: p.notes === undefined ? ex.notes : p.notes });
  } else {
    var qty = Math.max(0, Math.round(num_(p.qty)));
    this.s.append('Locations', { loc: id, type: type, sku: p.sku || '', qty: qty, min: num_(p.min), sealed_date: type === 'TOTE' && qty > 0 ? now.slice(0, 10) : '', last_count: qty > 0 ? now.slice(0, 10) : '', notes: p.notes || '' });
    if (qty > 0) this.log_({ id: 'OPEN-' + id + '-' + Date.now(), ts: now, type: 'ADJUST', sku: p.sku, to_loc: id, qty: qty, mechanic: p.by, note: 'Opening stock', device: p.device });
  }
  this.s.bump();
  return { ok: true, version: this.s.version() };
};

/** Delete a box or bin made by mistake (supervisor).  Pieces still in it are logged as ADJUST (taken off),
 *  then its rows are cleared from Locations.  p = {loc, by, device} */
Core.prototype.deleteBox = function (p) {
  var id = normLoc_(p.loc), self = this, now = this.nowIso(), rows = this.boxRows_(id);
  if (!rows.length) fail_('No box ' + id);
  rows.slice().forEach(function (r) {
    var q = Math.round(num_(r.qty));
    if (r.sku && q !== 0) self.log_({ id: 'DEL-' + id + '-' + r.sku + '-' + Date.now(), ts: now, type: 'ADJUST', sku: r.sku, to_loc: id, qty: -q, mechanic: p.by, note: 'Box deleted (mistake), had ' + q, device: p.device });
    self.s.clear('Locations', r);
  });
  // remember the highest number per code start, so a deleted code is never given to a new box again
  var mm = /^(.*?)(\d+)$/.exec(id);
  if (mm) { var hr = this.settingsRows_().filter(function (x) { return x.key === 'boxHigh'; })[0], hv = {}; try { hv = hr ? JSON.parse(hr.value) || {} : {}; } catch (e) { hv = {}; }
    if (!(num_(hv[mm[1]]) >= Number(mm[2]))) { hv[mm[1]] = Number(mm[2]); this.putSetting_('boxHigh', JSON.stringify(hv), p.by); } }
  this.s.bump();
  return { ok: true, deleted: id, version: this.s.version() };
};

/** Many locations at once (year-end count / first load).  p = {rows: [{loc, sku, qty, min}], by} */
Core.prototype.saveLocations = function (p) {
  var self = this, results = [];
  (p.rows || []).forEach(function (r) {
    try {
      if (self.findLoc_(r.loc, r.sku)) { results.push({ loc: r.loc, skipped: 'already exists' }); return; }
      self.saveLocation({ loc: r.loc, sku: r.sku, qty: r.qty, min: r.min, by: p.by, device: p.device });
      results.push({ loc: r.loc, ok: true });
    } catch (e) { results.push({ loc: r.loc, error: e.message }); }
  });
  return { ok: true, results: results, version: this.s.version() };
};

/** Add a part, or change one.  p = {sku, name, abc, ns_sku, notes, price_eur, weight_g, photo_id}; only the fields given are changed. */
/** Order level of a part: order more when the stock (all its bins and boxes together) is at or below it.
 *  Empty = default by ABC class: A (expensive) 1, B 3, C (screws, small parts) 10. */
/* ---------------- reorder forecast (parts come from China: sea 3 months, air 1 month) ----------------
 * burn = ytd_consumed / months * (1 + growth%).  Thresholds are checked against NET stock = on shelf + in transit,
 * so nothing is ordered twice while a shipment is on its way.  Category and ship mode can be overridden per part. */
var REORDER = { months: 11.1, growth: 0 };   // the app sets this from the shared setting 'reorderCfg'
var PART_CATS = ['Wear & Physical', 'Electronic & Core', 'Reworked (410xxxx)', 'Donor / Ultra-Slow'];
var SHIP_MODES = ['Sea Freight (3 mos)', 'Air Freight (1 mo)', 'Air / Donor Harvest', 'Rework / Refurbish'];
var WEAR_RE = /\b(grip|throttle|blinker|fender|mudguard|tyre|tire|bearing|cover|kickstand|pad|sticker|screw|bolt|nut|washer|spring|mirror|bell|stand|brake|cable cover)s?\b/i;
var ELEC_RE = /\b(iot|dashboard|charger|mainboard|controller|motor|display|lock|module|board|bms|sensor|cable|harness|light|lamp|led|battery|screen|speaker|antenna|gps|wire|wiring|converter)s?\b/i;
function roundUp_(x) { return Math.ceil(x - 1e-9); }   // Excel ROUNDUP(x, 0) for x >= 0, without 3.0000001 -> 4
function partCat_(p) {
  if (PART_CATS.indexOf(p.part_category) >= 0) return p.part_category;
  if (/^410/.test(String(p.ns_sku || '')) || /rework|refurb/i.test(p.name || '')) return PART_CATS[2];
  if (p.material === 'ELECTRONIC' || p.material === 'CABLE') return PART_CATS[1];
  if (p.material) return PART_CATS[0];
  var n = String(p.name || '');
  if (/^dashboard pad/i.test(n) || (WEAR_RE.test(n) && !/\b(controller|motor|display|iot|mainboard|charger)\b/i.test(n))) return PART_CATS[0];
  return ELEC_RE.test(n) ? PART_CATS[1] : PART_CATS[0];
}
/** Everything the "Parts to order" view needs for one part.  onShelf = live stock in the app (all boxes and cartons). */
function forecast_(p, onShelf, cfg) {
  cfg = cfg || REORDER;
  var months = Number(cfg.months) > 0 ? Number(cfg.months) : 11.1, growth = Number(cfg.growth) || 0;
  var since = Date.parse(cfg.since || ''); if (since > 0) months += Math.max(0, Date.now() - since) / 864e5 / 30.44;   // take-outs since the import keep adding, so the time grows too
  var has = String(p.ytd_consumed == null ? '' : p.ytd_consumed).trim() !== '', ytd = has ? Math.max(0, Number(p.ytd_consumed) || 0) : 0;
  var burn = ytd / months * (1 + growth / 100), cat = partCat_(p), elec = cat === PART_CATS[1], tier, mode, thr, qty;
  if (cat === PART_CATS[2]) { tier = 'R'; mode = SHIP_MODES[3]; thr = roundUp_(burn * 1.5); qty = roundUp_(burn * 2); }
  else if (cat !== PART_CATS[3] && burn >= 10) { tier = 'A'; mode = elec ? SHIP_MODES[1] : SHIP_MODES[0]; thr = roundUp_(burn * (elec ? 1.5 : 4)); qty = roundUp_(burn * (elec ? 2 : 5)); }
  else if (cat !== PART_CATS[3] && burn >= 3) { tier = 'B'; mode = elec ? SHIP_MODES[1] : SHIP_MODES[0]; thr = roundUp_(burn * (elec ? 1.5 : 4)); qty = roundUp_(burn * (elec ? 2 : 4.5)); }
  else if (cat !== PART_CATS[3] && burn >= 1) { tier = 'C'; mode = SHIP_MODES[1]; thr = Math.max(2, roundUp_(burn * 1.5)); qty = Math.max(3, roundUp_(burn * 2.5)); }
  else { tier = 'D'; mode = SHIP_MODES[2]; thr = ytd >= 4 ? 1 : 0; qty = ytd >= 4 ? 2 : 1; if (cat !== PART_CATS[2]) cat = PART_CATS[3]; }
  if (SHIP_MODES.indexOf(p.ship_mode) >= 0) mode = p.ship_mode;
  var manual = String(p.reorder_at == null ? '' : p.reorder_at).trim(); if (manual !== '' && Number(manual) >= 0) thr = Math.floor(Number(manual));
  var transit = Math.max(0, Math.round(Number(p.in_transit_stock) || 0)), net = Math.max(0, Number(onShelf) || 0) + transit;
  var status = thr === 0 ? 'DONOR / ON-DEMAND' : net <= thr ? 'ORDER NOW' : net <= thr * 1.25 ? 'WATCH / LOW' : 'OK';
  return { has: has, ytd: ytd, burn: burn, cat: cat, tier: tier, mode: mode, threshold: thr, orderQty: qty, transit: transit, net: net, status: status,
    qty: status === 'ORDER NOW' ? Math.max(qty, thr + qty - net) : 0, manual: manual !== '' };
}

function reorderLevel_(part) {
  var v = String(part && part.reorder_at != null ? part.reorder_at : '').trim();
  if (v !== '' && Number(v) >= 0) return Math.floor(Number(v));
  if (part && String(part.ytd_consumed == null ? '' : part.ytd_consumed).trim() !== '') return forecast_(part, 0).threshold;   // from real consumption
  return { A: 1, B: 3, C: 10 }[part && part.abc] || 3;
}

/** p = {sku, level}: level '' = back to the default.  Everyone signed in may change it. */
Core.prototype.setReorder = function (p) {
  var part = this.findPart_(String(p.sku || '').toUpperCase());
  if (!part) fail_('Unknown part ' + p.sku);
  var v = p.level === '' || p.level == null ? '' : Number(p.level);
  if (v !== '' && !(v >= 0 && v <= 100000 && v === Math.floor(v))) fail_('Order level must be a whole number');
  this.s.update('Parts', part, { reorder_at: v === '' ? '' : String(v) });
  this.s.bump();
  return { ok: true, version: this.s.version() };
};

Core.prototype.savePart = function (p, who) {
  if (!/^(OK4|NB3|NB2|UNI|SN1)-(ELC|WHL|BDY|DRV|FST)-[A-Z0-9]+$/.test(p.sku || '')) fail_('SKU must look like OK4-ELC-CTRL');
  if (p.abc !== undefined && !/^[ABC]$/.test(p.abc)) fail_('ABC class must be A, B or C');
  if (p.part_category !== undefined && p.part_category !== '' && PART_CATS.indexOf(p.part_category) < 0) fail_('Unknown part category');
  if (p.ship_mode !== undefined && p.ship_mode !== '' && SHIP_MODES.indexOf(p.ship_mode) < 0) fail_('Unknown ship mode');
  ['ytd_consumed', 'in_transit_stock'].forEach(function (k) { if (p[k] !== undefined && p[k] !== '' && !(Number(p[k]) >= 0 && Number(p[k]) <= 1000000)) fail_(k === 'in_transit_stock' ? 'In transit must be 0 or more' : 'Consumed must be 0 or more'); });
  if (p.material !== undefined && !/^(|RUBBER|PLASTIC|METAL|ALUMINUM|STICKER|CABLE|ELECTRONIC|PLASTIC_RUBBER|PLASTIC_METAL)$/.test(p.material)) fail_('Pick one of the materials in the list');
  ['price_eur', 'weight_g'].forEach(function (k) {
    var okNum = k === 'price_eur' ? /^\s*\d+(?:[.,]\d+)?\s*(EUR|USD|AED)?\s*$/i.test(String(p[k])) : Number(p[k]) >= 0;   // a price may carry its currency: "10 USD"
    if (p[k] !== undefined && p[k] !== '' && !okNum) fail_(k === 'price_eur' ? 'Price must be a number' : 'Weight must be a number of grams');
  });
  var ex = this.findPart_(p.sku);
  if (ex && who && who.role !== 'supervisor') fail_(p.sku + ' already exists. Only a supervisor can change an existing part.', { code: 'ROLE' });
  if (ex) {
    var patch = {};
    ['name', 'abc', 'ns_sku', 'notes', 'price_eur', 'weight_g', 'photo_id', 'hs_code', 'material', 'ytd_consumed', 'part_category', 'ship_mode', 'in_transit_stock'].forEach(function (k) { if (p[k] !== undefined) patch[k] = p[k]; });
    this.s.update('Parts', ex, patch);
  } else {
    if (!p.name) fail_('Enter the part name');
    this.s.append('Parts', {
      sku: p.sku, name: p.name, model: p.sku.slice(0, 3), system: p.sku.slice(4, 7), abc: p.abc || 'B', ns_sku: p.ns_sku || '',
      unit: 'pcs', notes: p.notes || '', price_eur: p.price_eur || '', weight_g: p.weight_g || '',
      photo_id: p.photo_id !== undefined ? p.photo_id : (p.ns_sku || '')    // Drive photos are named "<NetSuite SKU> - <name>"
    });
  }
  this.s.bump();
  return { ok: true, version: this.s.version() };
};

var LOC_RE = /^(R\d+-S\d+-B\d+(-[A-Z])?|T-?\d+|(A200|C1|OK|UNI|SN1)-[BT]\d{3,}|CT-\d{4,})$/;
/** Shipment cartons: CT-0001, CT-0002 ...  Kept aside in the workshop or at the Abu Dhabi warehouse until they are spread into boxes. */
function isCarton_(id) { return /^CT-/.test(String(id || '').toUpperCase()); }
/** Box codes made by the app say which vehicle the parts are for: C1-B014 = C1 blue bin 14, A200-T003 = A200 white box 3.
 *  Older codes R1-S3-B04 (blue bin) and T-0001 (white box) still work. */
function isTote_(id) { return /^T|^(A200|C1|OK|UNI|SN1)-T/.test(String(id || '').toUpperCase()); }
function pad2_(n) { n = String(Number(n)); return n.length < 2 ? '0' + n : n; }
/** One spelling per box: R1-S2-B5 -> R01-S2-B05, t1 -> T-0001.  Racks are R01 ... R15. */
function normLoc_(v) {
  var s = String(v || '').trim().toUpperCase().replace(/\s+/g, '');
  var m = /^R0*(\d+)-S0*(\d+)-B0*(\d+)(-[A-Z])?$/.exec(s);
  if (m) return 'R' + pad2_(m[1]) + '-S' + Number(m[2]) + '-B' + pad2_(m[3]) + (m[4] || '');
  var mc = /^(A200|C1|OK|UNI|SN1)-?([BT])-?0*(\d+)$/.exec(s);
  if (mc) return mc[1] + '-' + mc[2] + ('00' + Number(mc[3])).slice(-Math.max(3, String(Number(mc[3])).length));
  var ct = /^CT-?0*(\d+)$/.exec(s);
  if (ct) return 'CT-' + ('000' + Number(ct[1])).slice(-Math.max(4, String(Number(ct[1])).length));
  var t = /^T-?0*(\d+)$/.exec(s);
  if (t) return 'T-' + ('000' + Number(t[1])).slice(-4);
  return s;
}

/** Makes sure box `id` has a row for `sku`: the part's row, an empty row of the box, or a new row.
 *  A box may hold several parts (mixed box); each part has its own row and count.  Returns the part's row. */
Core.prototype.ensureBox_ = function (id, sku, min) {
  id = normLoc_(id);
  if (!LOC_RE.test(id)) fail_('Box must look like C1-B014, A200-T003, R1-S3-B04, T-0001 or carton CT-0001');
  var ex = this.findLoc_(id, sku);
  if (ex) return ex;
  var empty = this.boxRows_(id).filter(function (r) { return !r.sku; })[0];
  if (empty) {
    this.s.update('Locations', empty, { sku: sku, min: min !== undefined && min !== '' ? num_(min) : num_(empty.min) });
    this.labelOutdated_(id);
    return this.findLoc_(id, sku);
  }
  this.s.append('Locations', { loc: id, type: isCarton_(id) ? 'CARTON' : isTote_(id) ? 'TOTE' : 'BIN', sku: sku, qty: 0, min: num_(min), sealed_date: '', last_count: '', notes: '', label_printed: '' });
  this.labelOutdated_(id);
  return this.findLoc_(id, sku);
};

/** The box's printed label no longer matches what is inside: show it again under "needs a label". */
Core.prototype.labelOutdated_ = function (id) {
  var self = this;
  this.boxRows_(id).forEach(function (r) { if (r.label_printed) self.s.update('Locations', r, { label_printed: '' }); });
};

/** Settings rows; [] while the Settings tab does not exist yet (before setup() has run once). */
Core.prototype.settingsRows_ = function () { try { return this.s.rows('Settings') || []; } catch (e) { return []; } };

/** The workshop map (racks, entrance, walls) as JSON, shared by every phone.  p = {map: {...}}  Supervisors only. */
Core.prototype.saveMap = function (p) {
  var json = JSON.stringify(p.map || {});
  if (json.length > 45000) fail_('The map is too big');
  var m = p.map || {};
  if (!(m.w >= 6 && m.w <= 80 && m.h >= 6 && m.h <= 80) || !Array.isArray(m.racks)) fail_('This is not a workshop map');
  return this.putSetting_('map', json, p.by);
};

/** One Settings row (key -> value); added when missing. */
Core.prototype.putSetting_ = function (key, value, by) {
  var row = this.settingsRows_().filter(function (r) { return r.key === key; })[0], now = this.nowIso();
  if (row) this.s.update('Settings', row, { value: value, updated: now, by: by || '' });
  else this.s.append('Settings', { key: key, value: value, updated: now, by: by || '' });
  this.s.bump();
  return { ok: true, version: this.s.version() };
};

/** Known shared settings and their check.  countPlan = when the cycle counts happen (see app.js countPlan()). */
var SETTING_CHECKS = {
  usdPerEur: function (v) { return typeof v === 'number' && v > 0.5 && v < 3; },   // exchange rate: US dollars for 1 euro
  incoming: function (v) {   // invoices / orders expected soon: [{id, ref, supplier, eta: 'YYYY-MM-DD', note, pages: [photo ids], by, added}]
    return Array.isArray(v) && v.length <= 200 && v.every(function (x) {
      return x && typeof x.id === 'string' && /^\d{4}-\d\d-\d\d$/.test(x.eta || '') && Array.isArray(x.pages || []) && (x.pages || []).length <= 6 &&
        String(x.ref || '').length <= 80 && String(x.supplier || '').length <= 80 && String(x.note || '').length <= 500 &&
        Array.isArray(x.files || []) && (x.files || []).length <= 10 && Array.isArray(x.fileOf || []) &&
        Array.isArray(x.lines || []) && (x.lines || []).length <= 200 && (x.lines || []).every(function (l) { return l && typeof l.sku === 'string' && l.qty >= 1 && l.qty <= 1e6; });   // lines = what is on it [{sku, qty}]   // files = the original PDF / photos in Drive [{id, name, mime}]
    });
  },
  ctPack: function (v) {   // pieces per small box for shipment cartons: {'CT-0001': 50}
    return v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length <= 3000 &&
      Object.keys(v).every(function (k) { return /^CT-\d{4,}$/.test(k) && Math.round(v[k]) === v[k] && v[k] >= 1 && v[k] <= 100000; });
  },
  reorderCfg: function (v) { return v && typeof v === 'object' && Number(v.months) >= 1 && Number(v.months) <= 36 && Number(v.growth) >= -90 && Number(v.growth) <= 500; },   // analysis months, fleet growth %
  countPlan: function (v) {
    var d = /^\d{4}-\d\d-\d\d$/;
    return v && typeof v === 'object' && { '1w': 1, '2w': 1, '1m': 1, '2m': 1, '3m': 1 }[v.cycleEvery] && d.test(v.cycleStart || '') &&
      { 3: 1, 6: 1, 12: 1 }[v.fullEvery] && d.test(v.fullStart || '') && v.warnDays >= 1 && v.warnDays <= 30;
  }
};
/** A shared setting other than the map.  p = {key, value}  Supervisors only, known keys only. */
/** Consumption export (NetSuite no. / tier code / name / qty) -> ytd_consumed per part.  Stock and in-transit are not touched.
 *  Parts in the file but not in the catalogue are added (UNI model).  Parts with a value but missing from the file go to 0. */
Core.prototype.importConsumption = function (p) {
  var rows = (p.rows || []).slice(0, 3000), self = this, parts = this.s.rows('Parts'), byNs = {}, byTier = {}, seen = {}, matched = 0, created = [], zeroed = 0;
  if (!rows.length) fail_('The file has no parts in it');
  parts.forEach(function (r) { if (r.ns_sku) byNs[String(r.ns_sku).trim()] = r; if (r.tier_code) byTier[String(r.tier_code).trim().toUpperCase()] = r; });
  rows.forEach(function (x) {
    var ns = String(x.ns || '').replace(/\D/g, ''), tier = String(x.tier || '').trim().toUpperCase(), q = Math.max(0, Math.round(num_(x.qty)));
    var part = byNs[ns] || (tier && byTier[tier]);
    if (!part) {
      if (!ns) return;
      var name = String(x.name || '').trim().slice(0, 120) || ('Part ' + ns), sku = 'UNI-' + (ELEC_RE.test(name) ? 'ELC' : 'BDY') + '-N' + ns;
      part = self.findPart_(sku);
      if (!part) { self.s.append('Parts', { sku: sku, name: name, model: 'UNI', system: sku.slice(4, 7), abc: 'C', ns_sku: ns, tier_code: tier, unit: 'pcs', notes: 'Added from a consumption import', photo_id: ns }); part = self.findPart_(sku); created.push(name); }
      byNs[ns] = part;
    } else matched++;
    seen[part.sku] = (seen[part.sku] || 0) + q;
  });
  Object.keys(seen).forEach(function (sku) { var r = self.findPart_(sku); if (String(r.ytd_consumed) !== String(seen[sku])) self.s.update('Parts', r, { ytd_consumed: String(seen[sku]) }); });
  this.s.rows('Parts').forEach(function (r) { if (!seen[r.sku] && String(r.ytd_consumed || '') !== '' && String(r.ytd_consumed) !== '0') { self.s.update('Parts', r, { ytd_consumed: '0' }); zeroed++; } });
  this.s.bump();
  return { ok: true, matched: matched, created: created, zeroed: zeroed, parts: Object.keys(seen).length, version: this.s.version() };
};

/** A purchase order was placed: p.items = [{sku, qty}] go into in_transit_stock (taken off again when the shipment is received). */
Core.prototype.placeOrder = function (p) {
  var self = this, items = (p.items || []).slice(0, 1000), n = 0;
  items.forEach(function (x) { if (!self.findPart_(String(x.sku || '').toUpperCase())) fail_('Unknown SKU ' + x.sku); if (!(Math.round(num_(x.qty)) > 0)) fail_('Quantity must be 1 or more'); });
  items.forEach(function (x) { var r = self.findPart_(String(x.sku).toUpperCase()); self.s.update('Parts', r, { in_transit_stock: String(Math.round(num_(r.in_transit_stock)) + Math.round(num_(x.qty))) }); n++; });
  this.s.bump();
  return { ok: true, parts: n, version: this.s.version() };
};

Core.prototype.saveSetting = function (p) {
  var check = SETTING_CHECKS[String(p.key || '')], v = p.value;
  if (!check) fail_('Unknown setting ' + p.key);
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = null; } }
  if (!check(v)) fail_(p.key === 'usdPerEur' ? 'The rate must be a number like 1.12' : p.key === 'incoming' ? 'The incoming invoice needs a date (and at most 6 pages)' : p.key === 'ctPack' ? 'Pieces per box must be a whole number' : p.key === 'reorderCfg' ? 'Months must be 1 to 36 and growth -90% to 500%' : 'This count plan is not complete');
  return this.putSetting_(String(p.key), JSON.stringify(v), p.by);
};

/** Where a box sits: "R01/3/2" = rack R01, shelf 3 from the bottom, 2nd box from the left.  p = {loc, place}  ('' clears it) */
Core.prototype.setPlace = function (p) {
  var place = String(p.place || '').trim().toUpperCase();
  if (place && !/^R\d{2}\/\d{1,2}\/\d{1,2}$/.test(place) && !/^(WS|AUH)(\/P\d{1,3})?$/.test(place)) fail_('Place must look like R01/3/2, WS or AUH/P3');
  var rows = this.boxRows_(p.loc);
  if (!rows.length) fail_('Box ' + p.loc + ' is not set up');
  var self = this;
  rows.forEach(function (r) { self.s.update('Locations', r, { place: place }); });
  this.s.bump();
  return { ok: true, version: this.s.version() };
};

/** Labels were printed for these boxes.  p = {locs: [box codes]} */
Core.prototype.markPrinted = function (p) {
  var self = this, day = this.nowIso().slice(0, 10), n = 0;
  (p.locs || []).slice(0, 500).forEach(function (loc) {
    self.boxRows_(loc).forEach(function (r) { self.s.update('Locations', r, { label_printed: day }); n++; });
  });
  this.s.bump();
  return { ok: true, marked: n, version: this.s.version() };
};

/** Delete a part from the catalogue (supervisor).  Only when it has NO stock anywhere.  Its empty lines in boxes go too;
 *  the boxes themselves stay (with their other parts).  p = {sku} */
Core.prototype.deletePart = function (p) {
  var sku = String(p.sku || '').toUpperCase(), part = this.findPart_(sku), self = this;
  if (!part) fail_('No part ' + sku);
  var rows = this.s.rows('Locations').filter(function (r) { return String(r.sku).toUpperCase() === sku; });
  var pcs = rows.reduce(function (a, r) { return a + Math.round(num_(r.qty)); }, 0);
  if (pcs !== 0) fail_(part.name + ' still has ' + pcs + ' pcs in stock. Move or fix them first.');
  rows.slice().forEach(function (r) { self.s.clear('Locations', r); });
  this.s.clear('Parts', part);
  this.s.bump();
  return { ok: true, deleted: sku, lines: rows.length, version: this.s.version() };
};

/** Sticker check: these boxes have NO sticker (clears the printed date, so they show in "print labels").  p = {locs} */
Core.prototype.markNoSticker = function (p) {
  var self = this, n = 0;
  (p.locs || []).slice(0, 500).forEach(function (loc) { self.boxRows_(loc).forEach(function (r) { self.s.update('Locations', r, { label_printed: '' }); n++; }); });
  this.s.bump();
  return { ok: true, marked: n, version: this.s.version() };
};

/** Add stock of a part into a box (new box, empty box, or the box that already holds it).  Logged as RECEIVE.
 *  p = {id, sku, loc, qty, min, note} */
Core.prototype.putAway = function (p) {
  if (!p.id) fail_('Missing movement id');
  if (this.s.hasMovement(p.id)) return { ok: true, duplicate: true };
  var part = this.findPart_(String(p.sku || '').toUpperCase());
  if (!part) fail_('Unknown SKU ' + p.sku);
  if (Math.round(num_(p.qty)) <= 0) fail_('Quantity must be 1 or more');
  var box = this.ensureBox_(p.loc, part.sku, p.min);
  return this.move({ id: p.id, type: 'RECEIVE', loc: box.loc, sku: part.sku, qty: p.qty, mechanic: p.mechanic, note: p.note, device: p.device });
};

/** Move stock of a part from one box to another (the part is added to the other box).  p = {id, sku, from, to, qty, force} */
Core.prototype.moveStock = function (p) {
  if (!p.id) fail_('Missing movement id');
  if (this.s.hasMovement(p.id)) return { ok: true, duplicate: true };
  var src = this.findLoc_(p.from, p.sku);
  if (!src || !src.sku) fail_('Box ' + p.from + (p.sku ? ' has no ' + p.sku : ' is not set up'));
  if (normLoc_(p.to) === src.loc) fail_('Choose a different box to move to');
  var dst = this.ensureBox_(p.to, src.sku);
  return this.move({ id: p.id, type: src.type === 'TOTE' ? 'RESTOCK' : 'TRANSFER', loc: src.loc, sku: src.sku, to_loc: dst.loc, qty: p.qty, force: p.force, mechanic: p.mechanic, note: p.note, device: p.device });
};

Core.prototype.shipmentRows_ = function () { try { return this.s.rows('Shipments') || []; } catch (e) { return []; } };

/** Receive a shipment into cartons.  Every line is logged as RECEIVE with the order number, so History shows where stock came from.
 *  p = {id, doc_type: 'PO'|'TO'|'OTHER', doc_no, doc_date, received_date, supplier, site: 'WS'|'AUH', pallet, notes,
 *       cartons: [{loc: 'CT-0001', lines: [{sku, qty}]}]} */
Core.prototype.receiveShipment = function (p) {
  if (!p.id) fail_('Missing shipment id');
  if (this.shipmentRows_().some(function (r) { return r.id === p.id; })) return { ok: true, duplicate: true };
  var docType = { PO: 'PO', TO: 'TO', OTHER: 'OTHER' }[String(p.doc_type || '').toUpperCase()] || fail_('Choose Purchase order or Transfer order');
  var docNo = String(p.doc_no || '').trim(); if (!docNo) fail_('Enter the ' + (docType === 'TO' ? 'Transfer order' : docType === 'PO' ? 'Purchase order' : 'document') + ' number');
  var site = SITES[p.site] ? p.site : fail_('Choose where the cartons are kept');
  var pallet = String(p.pallet || '').replace(/\D/g, '');
  var place = site === 'AUH' && pallet ? 'AUH/P' + Number(pallet) : site;
  var cartons = (p.cartons || []).filter(function (c) { return c && (c.lines || []).some(function (l) { return Math.round(num_(l.qty)) > 0; }); });
  if (!cartons.length) fail_('Add at least one carton with a part and a quantity');
  var self = this, n = 0, pcs = 0, note = docType + ' ' + docNo, codes = [];
  // check everything first, so a shipment is saved completely or not at all
  cartons.forEach(function (c) {
    var loc = normLoc_(c.loc);
    if (!isCarton_(loc) || !LOC_RE.test(loc)) fail_('Carton code must look like CT-0001');
    c.lines.forEach(function (l) { if (Math.round(num_(l.qty)) > 0 && !self.findPart_(String(l.sku || '').toUpperCase())) fail_('Unknown SKU ' + l.sku); });
  });
  cartons.forEach(function (c, ci) {
    var loc = normLoc_(c.loc); codes.push(loc);
    c.lines.forEach(function (l, li) {
      var q = Math.round(num_(l.qty)); if (q <= 0) return;
      var sku = String(l.sku).toUpperCase(), box = self.ensureBox_(loc, sku, 0);
      self.move({ id: p.id + '-' + ci + '-' + li, type: 'RECEIVE', loc: box.loc, sku: sku, qty: q, mechanic: p.mechanic, note: note + (p.supplier ? ' from ' + p.supplier : ''), device: p.device });
      n++; pcs += q;
      var part = self.findPart_(sku), tr = part ? Math.round(num_(part.in_transit_stock)) : 0;   // it arrived: no longer in transit
      if (tr > 0) self.s.update('Parts', part, { in_transit_stock: String(Math.max(0, tr - q)) });
    });
    self.boxRows_(loc).forEach(function (r) { self.s.update('Locations', r, { place: place, notes: note }); });
  });
  this.s.append('Shipments', { id: p.id, ts: this.nowIso(), doc_type: docType, doc_no: docNo, doc_date: p.doc_date || '', received_date: p.received_date || this.nowIso().slice(0, 10),
    supplier: p.supplier || '', site: site, pallet: pallet, cartons: codes.join(' '), lines: n, pcs: pcs, received_by: p.mechanic || '', notes: p.notes || '' });
  this.s.bump();
  return { ok: true, cartons: codes, lines: n, pcs: pcs, version: this.s.version() };
};

/** Pieces from a scale reading.  Returns null when the part has no weight per piece. */
function piecesFromGrams_(grams, weightG) {
  var g = Number(grams), w = Number(weightG);
  if (!(w > 0) || !(g >= 0)) return null;
  return Math.round(g / w);
}

Core.prototype.history = function (p) {
  var n = Math.min(num_(p.limit) || 50, 500);
  var rows = p.sku || p.loc ? this.s.rows('Movements') : this.s.tail('Movements', n);   // a part's history: the whole log, not only the newest actions
  if (p.sku) rows = rows.filter(function (r) { return r.sku === p.sku; });
  if (p.loc) rows = rows.filter(function (r) { return r.from_loc === p.loc || r.to_loc === p.loc; });
  return { ok: true, rows: rows.slice(-n).reverse() };
};

/** Take-out record: every movement of the given kinds (default OUT) from p.from to p.to (YYYY-MM-DD, both included).  Supervisors. */
Core.prototype.usage = function (p) {
  var from = String(p.from || '0000-00-00'), to = String(p.to || '9999-12-31'), types = {};
  String(p.types || 'OUT').split(',').forEach(function (t) { types[t.trim().toUpperCase()] = 1; });
  var rows = this.s.rows('Movements').filter(function (r) {
    var d = String(r.ts || '').slice(0, 10);
    return types[String(r.type).toUpperCase()] && d >= from && d <= to;
  });
  return { ok: true, rows: rows.slice(-20000), from: from, to: to };
};

/** Names shown on the sign-in screen (active people only). */
Core.prototype.staffNames = function () {
  var names = this.s.rows('Staff').filter(function (r) { return r.name && r.pin_hash && isActive_(r); })
    .map(function (r) { return String(r.name).trim(); });
  names.sort(function (a, b) { return a.localeCompare(b); });
  return { ok: true, names: names };
};

Core.prototype.findStaff_ = function (name) {
  var want = String(name || '').trim().toLowerCase(), rows = this.s.rows('Staff');
  for (var i = 0; i < rows.length; i++) if (String(rows[i].name).trim().toLowerCase() === want) return rows[i];
  return null;
};

/** p = {name, role, pin_hash}.  The transport turns the typed PIN into pin_hash before this runs. */
Core.prototype.addStaff = function (p) {
  var name = String(p.name || '').trim();
  if (!name) fail_('Enter a name');
  if (name.length > 40 || /[:,]/.test(name)) fail_('Use a short name without : or ,');
  if (name.toLowerCase() === ADMIN_NAME.toLowerCase()) fail_('"' + ADMIN_NAME + '" is reserved. Pick another name.');
  if (this.findStaff_(name)) fail_(name + ' already exists. Use Reset PIN instead.');
  if (!ROLES[p.role]) fail_('Choose mechanic or supervisor');
  if (!p.pin_hash) fail_('Enter a PIN of 4 to 8 digits');
  this.s.append('Staff', { name: name, pin_hash: p.pin_hash, role: p.role, active: 'yes' });
  this.s.bump();
  return { ok: true, version: this.s.version() };
};

/** p = {name, role?, active?, pin_hash?}.  Reset a PIN, change a role, disable or enable a person. */
Core.prototype.setStaff = function (p, who) {
  var row = this.findStaff_(p.name);
  if (!row) fail_('No staff member called ' + p.name);
  var patch = {};
  if (p.role !== undefined) { if (!ROLES[p.role]) fail_('Choose mechanic or supervisor'); patch.role = p.role; }
  if (p.active !== undefined) patch.active = p.active ? 'yes' : 'no';
  if (p.pin_hash) patch.pin_hash = p.pin_hash;
  var self = who && String(who.name).toLowerCase() === String(row.name).trim().toLowerCase();
  if (self && (patch.active === 'no' || patch.role === 'mechanic')) fail_('You cannot disable yourself or remove your own supervisor role. Ask another supervisor.');
  if (!Object.keys(patch).length) fail_('Nothing to change');
  this.s.update('Staff', row, patch);
  this.s.bump();
  return { ok: true, version: this.s.version() };
};

/**
 * Single entry point used by every transport (Apps Script and demo).
 * who = {name, role} of the signed-in person, already checked by the transport.
 * The names in the log always come from who, never from the request, so nobody can log under someone else's name.
 */
Core.prototype.handle = function (op, p, who) {
  p = p || {};
  if (op === 'staffNames') return this.staffNames();
  if (!who || !who.name) fail_('Please sign in', { code: 'AUTH' });
  if (who.role !== 'supervisor' && (!MECHANIC_OPS[op] || (op === 'move' && String(p.type || '').toUpperCase() !== 'OUT'))) fail_('Only a supervisor can do this', { code: 'ROLE' });
  p.mechanic = who.name; p.counter = who.name; p.by = who.name;
  switch (op) {
    case 'whoami': return { ok: true, name: who.name, role: who.role };
    case 'snapshot': return this.snapshot();
    case 'version': return { version: this.s.version() };
    case 'move': return this.move(p);
    case 'putAway': return this.putAway(p);
    case 'moveStock': return this.moveStock(p);
    case 'receiveShipment': return this.receiveShipment(p);
    case 'count': return this.count(p);
    case 'resolveCount': return this.resolveCount(p);
    case 'saveLocation': return this.saveLocation(p);
    case 'saveLocations': return this.saveLocations(p);
    case 'savePart': return this.savePart(p, who);
    case 'setReorder': return this.setReorder(p);
    case 'markNoSticker': return this.markNoSticker(p);
    case 'deletePart': return this.deletePart(p);
    case 'markPrinted': return this.markPrinted(p);
    case 'saveMap': return this.saveMap(p);
    case 'saveSetting': return this.saveSetting(p);
    case 'importConsumption': return this.importConsumption(p);
    case 'placeOrder': return this.placeOrder(p);
    case 'setPlace': return this.setPlace(p);
    case 'deleteBox': return this.deleteBox(p);
    case 'history': return this.history(p);
    case 'usage': return this.usage(p);
    case 'addStaff': return this.addStaff(p);
    case 'setStaff': return this.setStaff(p, who);
  }
  fail_('Unknown request ' + op);
};

if (typeof module !== 'undefined') module.exports = { isCarton_: isCarton_, SITES: SITES, piecesFromGrams_: piecesFromGrams_, Core: Core, TABLES: TABLES, MOVE_TYPES: MOVE_TYPES, ADMIN_NAME: ADMIN_NAME, ROLES: ROLES, SUPERVISOR_OPS: SUPERVISOR_OPS, MECHANIC_OPS: MECHANIC_OPS, PUBLIC_OPS: PUBLIC_OPS, pinOk_: pinOk_, staffKey_: staffKey_, matchStaff_: matchStaff_, isActive_: isActive_ };
