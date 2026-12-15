sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/m/MessageToast"
], function (Controller, MessageToast) {
  "use strict";

  /* =====================================================================
     Earned Value Status — ported from the TPM HTML prototype.
     WBS structure (wbsdict.json) + per-WP EV method + cost-loaded subtasks
     (migrated from the time-phased CAP data) with a method-aware % complete,
     rolled up budget-weighted (BCWP / BAC) through the WBS. LOE is time-based
     from the data date. EST work packages can status via the Earned Value
     Workbook (weighted task list, period-locked, weight/hours entry).

     Demo program only (project JTB001), matching the prototype. Rendered as an
     HTML island in a sap.ui.core.HTML control; inline handlers call window.DsnEV.
     All state is in-memory for the session.
  ===================================================================== */

  // ---- data (loaded from model/*.json) -------------------------------------
  var WBS_DICT = { rows: [] };            // demo WBS dictionary (rows)
  var CAP_TP = { months: [], rows: [] };  // demo time-phased (BCWS by WP)
  var dataReady = false;

  // ---- session state -------------------------------------------------------
  var PROGRAM = "DEMO";
  var period = "2026-05";
  var _bdTree = null, schedData = null;
  var evState = { expanded: {}, _init: false };
  var evPeriodState = {};                 // [periodId] = 'locked' | 'finalized'
  var evWb = {};                          // workbook state per WP
  var _rerender = function () {};         // set by the controller to refresh the HTML host

  // ---- constants -----------------------------------------------------------
  var PERIODS = [
    { id: "2025-12", label: "Dec 2025" },
    { id: "2026-01", label: "Jan 2026" },
    { id: "2026-02", label: "Feb 2026" },
    { id: "2026-03", label: "Mar 2026" },
    { id: "2026-04", label: "Apr 2026" },
    { id: "2026-05", label: "May 2026" }
  ];
  var PERIOD_MAP = {};
  PERIODS.forEach(function (p) { PERIOD_MAP[p.id] = p; });

  var PS_EV_METHODS = ["0/100", "25/75", "50/50", "% Complete", "Milestone (Weighted)",
    "Level of Effort (LOE)", "Apportioned Effort", "Earned Standards (EST)", "Units Complete"];

  // Resource catalog + per-WP mix profiles (deterministic by WBS id) — hours = $ / rate.
  var BD_RES = {
    catalog: [
      { id: "ENG", name: "Engineering", cls: "labor", rate: 165 },
      { id: "MFG", name: "Manufacturing", cls: "labor", rate: 95 },
      { id: "TEST", name: "Test & Integration", cls: "labor", rate: 120 },
      { id: "PM", name: "Program Management", cls: "labor", rate: 185 },
      { id: "MATL", name: "Material", cls: "cost" },
      { id: "ODC", name: "Other Direct Costs", cls: "cost" },
      { id: "SUB", name: "Subcontract", cls: "cost" }
    ],
    profiles: [
      [["ENG", 0.45], ["TEST", 0.15], ["PM", 0.10], ["MATL", 0.20], ["ODC", 0.10]],
      [["MFG", 0.40], ["ENG", 0.20], ["MATL", 0.25], ["SUB", 0.10], ["ODC", 0.05]],
      [["ENG", 0.30], ["MFG", 0.30], ["TEST", 0.20], ["PM", 0.10], ["ODC", 0.10]],
      [["SUB", 0.55], ["PM", 0.15], ["ENG", 0.15], ["MATL", 0.15]]
    ]
  };
  var BD_RATE = {};
  BD_RES.catalog.forEach(function (r) { BD_RATE[r.id] = r; });

  // ---- small helpers -------------------------------------------------------
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function addCommas(s) {
    if (s === "" || s == null) { return s; }
    var neg = String(s).charAt(0) === "-", t = neg ? String(s).slice(1) : String(s), parts = t.split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (neg ? "-" : "") + parts.join(".");
  }
  function bdUsd(v) { return "$" + addCommas(Math.round(v)); }
  function toast(msg) { MessageToast.show(msg); }
  function rerender() { _rerender(); }

  // ---- WBS tree ------------------------------------------------------------
  function bdHash(s) { var h = 0; for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) >>> 0; } return h; }
  function bdProfile(wp) { return BD_RES.profiles[bdHash(wp) % BD_RES.profiles.length]; }
  function bdParent(wbs, map) {
    var id = wbs;
    while (id.indexOf(".") > -1) { id = id.slice(0, id.lastIndexOf(".")); if (map[id]) { return id; } }
    return null;
  }
  function bdCmp(a, b) {
    var A = a.split("."), B = b.split(".");
    for (var i = 0; i < Math.min(A.length, B.length); i++) {
      var x = parseInt(A[i], 10), y = parseInt(B[i], 10);
      if (!isNaN(x) && !isNaN(y) && x !== y) { return x - y; }
      if (A[i] !== B[i]) { return A[i] < B[i] ? -1 : 1; }
    }
    return A.length - B.length;
  }
  function projRoots() {
    // Top-level project roots only (no dot, id begins with a letter), so stray SAP
    // network-activity rows like "5000560 0010" in the dictionary are excluded.
    return (WBS_DICT.rows || [])
      .filter(function (r) { return r.wbs && r.wbs.indexOf(".") < 0 && /^[A-Za-z]/.test(r.wbs); })
      .map(function (r) { return r.wbs; });
  }
  function bdBuild() {
    if (_bdTree) { return _bdTree; }
    var map = {}, roots = [], rootIds = projRoots();
    (WBS_DICT.rows || [])
      .filter(function (r) { return r.wbs && rootIds.some(function (pr) { return r.wbs === pr || r.wbs.indexOf(pr + ".") === 0; }); })
      .forEach(function (r) { map[r.wbs] = Object.assign({}, r, { children: [] }); });
    Object.keys(map).forEach(function (wbs) {
      var par = bdParent(wbs, map);
      if (par) { map[par].children.push(wbs); } else { roots.push(wbs); }
    });
    Object.keys(map).forEach(function (wbs) { map[wbs].children.sort(bdCmp); });
    roots.sort(bdCmp);
    _bdTree = { map: map, roots: roots };
    return _bdTree;
  }
  function bdLeaves(wbs) {
    var node = bdBuild().map[wbs];
    if (!node) { return []; }
    if (!node.children || node.children.length === 0) { return [wbs]; }
    var out = [];
    node.children.forEach(function (c) { out.push.apply(out, bdLeaves(c)); });
    return out;
  }
  function bdIsLeaf(wbs) { var n = bdBuild().map[wbs]; return !!n && (!n.children || n.children.length === 0); }
  function bdRollupBCWS(wbs) {
    var vals = new Array(CAP_TP.months.length).fill(0), pref = wbs + ".";
    (CAP_TP.rows || []).forEach(function (r) {
      if (r.type !== "BCWS") { return; }
      if (r.wp === wbs || (r.wp && r.wp.indexOf(pref) === 0)) { (r.vals || []).forEach(function (v, i) { vals[i] += (v || 0); }); }
    });
    return { vals: vals, total: vals.reduce(function (a, b) { return a + b; }, 0) };
  }
  function bdRollupByResource(wbs) {
    var n = CAP_TP.months.length, pref = wbs + ".", byRes = {};
    (CAP_TP.rows || []).forEach(function (r) {
      if (r.type !== "BCWS") { return; }
      if (!(r.wp === wbs || (r.wp && r.wp.indexOf(pref) === 0))) { return; }
      bdProfile(r.wp).forEach(function (pair) {
        var resId = pair[0], pct = pair[1];
        if (!byRes[resId]) { byRes[resId] = new Array(n).fill(0); }
        (r.vals || []).forEach(function (v, i) { byRes[resId][i] += (v || 0) * pct; });
      });
    });
    return byRes;
  }
  function bdNodeSpan(wbs) {
    var roll = bdRollupBCWS(wbs), s = -1, f = -1;
    (roll.vals || []).forEach(function (v, i) { if (v > 0.005) { if (s < 0) { s = i; } f = i; } });
    return { s: s, f: f };
  }
  function bdFirstOfMonth(s) {
    var p = String(s).split("/");
    if (p.length < 3) { return "—"; }
    return p[0] + "/01/" + p[2];
  }

  // ---- schedule (one cost-loaded subtask migrated per work package) --------
  function schedSeed() {
    if (schedData) { return schedData; }
    schedData = { tasks: {} };
    var months = CAP_TP.months, map = bdBuild().map, gid = 0;
    function migrate(wp) {
      var byRes = bdRollupByResource(wp);
      var ids = Object.keys(byRes).filter(function (id) { return byRes[id].some(function (v) { return Math.round(v) !== 0; }); });
      if (!ids.length) { schedData.tasks[wp] = []; return; }
      var span = bdNodeSpan(wp), res = {};
      ids.forEach(function (id) { res[id] = byRes[id].slice(); });
      schedData.tasks[wp] = [{
        id: String(++gid), name: (map[wp].desc || "Task 1"),
        start: months.length && span.s >= 0 ? bdFirstOfMonth(months[span.s]) : "",
        finish: months.length && span.f >= 0 ? months[span.f] : "",
        preds: [], res: res, added: []
      }];
    }
    function walk(w) { var n = map[w]; if (!n) { return; } if (n.children.length) { n.children.forEach(walk); } else { migrate(w); } }
    bdBuild().roots.forEach(walk);
    return schedData;
  }
  function schedTasks(wp) { var d = schedSeed(); if (!d.tasks[wp]) { d.tasks[wp] = []; } return d.tasks[wp]; }
  function schedTask(wp, id) { return schedTasks(wp).find(function (t) { return t.id === id; }); }

  // ---- EV methods & roll-up ------------------------------------------------
  function evNormMethod(raw) {
    var r = String(raw || "").toUpperCase();
    if (r.indexOf("LOE") >= 0 || r.indexOf("LEVEL OF EFFORT") >= 0) { return "Level of Effort (LOE)"; }
    if (r.indexOf("MLST") >= 0 || r.indexOf("MILESTONE") >= 0) { return "Milestone (Weighted)"; }
    if (r.indexOf("EST") >= 0 || r.indexOf("EARNED STANDARD") >= 0) { return "Earned Standards (EST)"; }
    if (r === "0/100") { return "0/100"; }
    if (r === "50/50") { return "50/50"; }
    if (r === "25/75") { return "25/75"; }
    if (r.indexOf("APPORTION") >= 0) { return "Apportioned Effort"; }
    if (r.indexOf("UNIT") >= 0) { return "Units Complete"; }
    return "% Complete";
  }
  function evMethodOf(wp) { return evNormMethod((bdBuild().map[wp] || {}).ev); }
  function isLOE(m) { return m === "Level of Effort (LOE)"; }
  function taskEvm(wp, t) { return t.evm || evMethodOf(wp); }
  function taskBAC(t) { var s = 0; Object.keys(t.res || {}).forEach(function (rid) { (t.res[rid] || []).forEach(function (v) { s += (v || 0); }); }); return s; }
  function evLoeFrac(t) {
    var months = CAP_TP.months, p = String(period).split("-");
    var key = p.length < 2 ? Infinity : (+p[0]) * 12 + (+p[1] - 1);
    var cum = 0, tot = 0;
    Object.keys(t.res || {}).forEach(function (rid) {
      (t.res[rid] || []).forEach(function (v, i) {
        tot += (v || 0); var mp = String(months[i]).split("/"); var mk = (+mp[2]) * 12 + (+mp[0] - 1);
        if (mk <= key) { cum += (v || 0); }
      });
    });
    return tot ? cum / tot : 0;
  }
  function taskPC(wp, t) { return isLOE(taskEvm(wp, t)) ? evLoeFrac(t) * 100 : (+t.pc || 0); }
  function taskBCWP(wp, t) { return taskPC(wp, t) / 100 * taskBAC(t); }
  function evNode(wbs) {
    var bac = 0, bcwp = 0;
    bdLeaves(wbs).forEach(function (wp) {
      if (wbOn(wp)) { var d = wpBacDollars(wp); bac += d; bcwp += wbTotalPC(wp) / 100 * d; }
      else { schedTasks(wp).forEach(function (t) { bac += taskBAC(t); bcwp += taskBCWP(wp, t); }); }
    });
    return { bac: bac, bcwp: bcwp, pc: bac ? bcwp / bac * 100 : 0 };
  }

  // ---- period lock / finalize ----------------------------------------------
  function evLockState() { return evPeriodState[period] || "open"; }
  function evLocked() { return evLockState() !== "open"; }
  function evToggleLock() {
    if (evLockState() === "finalized") { toast("Period is finalized — it cannot be reopened"); return; }
    if (evLockState() === "locked") { delete evPeriodState[period]; toast("Period unlocked — entries allowed"); }
    else { evPeriodState[period] = "locked"; toast("Period locked — no entries until unlocked"); }
    rerender();
  }
  function evFinalize() {
    if (evLockState() === "finalized") { return; }
    var lbl = PERIOD_MAP[period] ? PERIOD_MAP[period].label : period;
    if (!window.confirm("Finalize " + lbl + "? Once finalized, no more entries can be made for this period and it cannot be reopened.")) { return; }
    evPeriodState[period] = "finalized"; toast("✓ " + lbl + " finalized — entries closed");
    rerender();
  }

  // ---- setters -------------------------------------------------------------
  function evSetMethod(wp, id, val) { if (evLocked()) { toast("Period is " + evLockState() + " — unlock to edit"); return; } var t = schedTask(wp, id); if (t) { t.evm = val; rerender(); } }
  function evSetPC(wp, id, val) { if (evLocked()) { toast("Period is " + evLockState() + " — unlock to edit"); return; } var t = schedTask(wp, id); if (t) { t.pc = Math.max(0, Math.min(100, parseFloat(val) || 0)); rerender(); } }
  function evSetPeriod(v) { period = v; rerender(); }
  function evToggle(wbs) { evState.expanded[wbs] = !evState.expanded[wbs]; rerender(); }

  function evRows() {
    var out = [];
    function rec(wbs, depth) {
      var n = bdBuild().map[wbs]; out.push({ kind: "wbs", wbs: wbs, depth: depth, node: n });
      if (n.children.length) { if (evState.expanded[wbs]) { n.children.forEach(function (k) { rec(k, depth + 1); }); } }
      else if (evState.expanded[wbs]) {
        if (wbOn(wbs)) { out.push({ kind: "wb", wbs: wbs, depth: depth + 1 }); }
        else { schedTasks(wbs).forEach(function (t) { out.push({ kind: "task", wbs: wbs, depth: depth + 1, task: t }); }); }
      }
    }
    bdBuild().roots.forEach(function (r) { rec(r, 0); });
    return out;
  }
  function evPcCell(wp, t, method, pc, locked) {
    var dis = locked ? " disabled" : "";
    if (isLOE(method)) { return "<span class=\"ev-loe\" title=\"Level of Effort — time-based, calculated\">" + pc.toFixed(0) + "%</span>"; }
    if (method === "0/100") { return "<label class=\"ev-chk\"><input type=\"checkbox\" " + (pc >= 100 ? "checked" : "") + dis + " onchange=\"DsnEV.evSetPC('" + wp + "','" + t.id + "',this.checked?100:0)\"> " + (pc >= 100 ? "100%" : "0%") + "</label>"; }
    if (method === "50/50" || method === "25/75") {
      var mid = method === "50/50" ? 50 : 25;
      return "<select class=\"ev-sel\"" + dis + " onchange=\"DsnEV.evSetPC('" + wp + "','" + t.id + "',this.value)\"><option value=\"0\"" + (pc < mid ? " selected" : "") + ">0%</option><option value=\"" + mid + "\"" + ((pc >= mid && pc < 100) ? " selected" : "") + ">" + mid + "%</option><option value=\"100\"" + (pc >= 100 ? " selected" : "") + ">100%</option></select>";
    }
    return "<input class=\"ev-pc\" type=\"number\" min=\"0\" max=\"100\" value=\"" + Math.round(pc) + "\"" + dis + " onchange=\"DsnEV.evSetPC('" + wp + "','" + t.id + "',this.value)\">";
  }

  // ---- Earned Value Workbook (EST) -----------------------------------------
  function evIsEST(method) { return method === "Earned Standards (EST)"; }
  function evBacHours(wp) {
    var byRes = bdRollupByResource(wp), h = 0;
    Object.keys(byRes).forEach(function (rid) {
      var r = BD_RATE[rid];
      if (r && r.cls === "labor" && r.rate) { var d = 0; (byRes[rid] || []).forEach(function (v) { d += (v || 0); }); h += d / r.rate; }
    });
    return Math.round(h);
  }
  function wpBacDollars(wp) { var s = 0; schedTasks(wp).forEach(function (t) { s += taskBAC(t); }); return s; }
  function wbObj(wp) { if (!evWb[wp]) { evWb[wp] = { on: false, byPeriod: {} }; } if (!evWb[wp].byPeriod) { evWb[wp].byPeriod = {}; } return evWb[wp]; }
  function wbPeriodsBefore(pid) { var idx = PERIODS.findIndex(function (p) { return p.id === pid; }), out = []; for (var i = idx - 1; i >= 0; i--) { out.push(PERIODS[i].id); } return out; }
  function wbRows(wp) {
    var o = wbObj(wp), pid = period;
    if (!o.byPeriod[pid]) {
      var seed = null, prev = wbPeriodsBefore(pid);
      for (var i = 0; i < prev.length; i++) { if (o.byPeriod[prev[i]]) { seed = o.byPeriod[prev[i]]; break; } }
      o.byPeriod[pid] = seed
        ? seed.map(function (r) { return { name: r.name, weight: r.weight, pc: r.pc, since: r.since }; })
        : [{ name: "Task 1", weight: 100, pc: 0, since: pid }];
    }
    return o.byPeriod[pid];
  }
  function wbOn(wp) { return !!(evWb[wp] && evWb[wp].on) && evIsEST(evMethodOf(wp)); }
  function wbRowNew(r) { return !!r && r.since === period; }
  function wbTotalPC(wp) { var w = 0, e = 0; wbRows(wp).forEach(function (r) { var wt = (+r.weight || 0); w += wt; e += wt * (+r.pc || 0) / 100; }); return w ? e / w * 100 : 0; }
  function wbToggle(wp, checked) {
    if (evLocked()) { toast("Period is " + evLockState() + " — unlock to edit"); rerender(); return; }
    wbObj(wp).on = !!checked;
    if (checked) { evState.expanded[wp] = true; }
    rerender();
  }
  function wbEditGuard() { if (evLocked()) { toast("Period is " + evLockState() + " — unlock to edit"); return true; } return false; }
  function wbSetName(wp, i, v) { if (wbEditGuard()) { return; } var r = wbRows(wp)[i]; if (r) { r.name = v; } }
  function wbSetWeight(wp, i, v) { if (wbEditGuard()) { return; } var r = wbRows(wp)[i]; if (r) { r.weight = Math.max(0, parseFloat(v) || 0); rerender(); } }
  function wbSetHours(wp, i, v) { if (wbEditGuard()) { return; } var r = wbRows(wp)[i]; if (r) { var bac = evBacHours(wp), h = Math.max(0, parseFloat(v) || 0); r.weight = bac > 0 ? h / bac * 100 : 0; rerender(); } }
  function wbSetMode(wp, m) { wbObj(wp).mode = (m === "hours") ? "hours" : "weight"; rerender(); }
  function wbSetPC(wp, i, v) { if (wbEditGuard()) { return; } var r = wbRows(wp)[i]; if (r) { r.pc = Math.max(0, Math.min(100, parseFloat(v) || 0)); rerender(); } }
  function wbAddRow(wp) { if (wbEditGuard()) { return; } wbRows(wp).push({ name: "New task", weight: 0, pc: 0, since: period }); rerender(); }
  function wbDelRow(wp, i) {
    if (wbEditGuard()) { return; }
    var rs = wbRows(wp), r = rs[i]; if (!r) { return; }
    if (!wbRowNew(r)) { toast("Carried over from a prior period — can’t be removed (add-only)."); return; }
    if (rs.length <= 1) { return; }
    rs.splice(i, 1); rerender();
  }
  function wbPanelHtml(wp) {
    var bac = evBacHours(wp), rows = wbRows(wp), locked = evLocked(), dis = locked ? " disabled" : "";
    var mode = (wbObj(wp).mode === "hours") ? "hours" : "weight";
    var plabel = PERIOD_MAP[period] ? PERIOD_MAP[period].label : period;
    var totTH = 0, totEH = 0, totW = 0, anyCarried = false;
    var body = rows.map(function (r, i) {
      var wt = (+r.weight || 0), pc = (+r.pc || 0), th = wt / 100 * bac, eh = pc / 100 * th;
      var isNew = wbRowNew(r); if (!isNew) { anyCarried = true; }
      totTH += th; totEH += eh; totW += wt;
      var wtCell = mode === "weight"
        ? "<input class=\"wb-wt\" type=\"number\" min=\"0\" max=\"100\" step=\"1\" value=\"" + (+wt.toFixed(2)) + "\"" + dis + " onchange=\"DsnEV.wbSetWeight('" + wp + "'," + i + ",this.value)\">%"
        : wt.toFixed(1) + "%";
      var thCell = mode === "hours"
        ? "<input class=\"wb-th\" type=\"number\" min=\"0\" step=\"1\" value=\"" + (+th.toFixed(1)) + "\"" + dis + " onchange=\"DsnEV.wbSetHours('" + wp + "'," + i + ",this.value)\">"
        : th.toFixed(0);
      var delCell = locked ? "" : (isNew
        ? "<button class=\"wb-x\" title=\"Remove task\" onclick=\"DsnEV.wbDelRow('" + wp + "'," + i + ")\">✕</button>"
        : "<span class=\"wb-lock\" title=\"Carried from a prior period — can’t be removed\">🔒</span>");
      return "<tr>" +
        "<td><input class=\"wb-name\" type=\"text\" value=\"" + esc(r.name || "") + "\"" + dis + " onchange=\"DsnEV.wbSetName('" + wp + "'," + i + ",this.value)\"></td>" +
        "<td class=\"num\">" + wtCell + "</td>" +
        "<td class=\"num\">" + thCell + "</td>" +
        "<td class=\"num\"><input class=\"wb-pc\" type=\"number\" min=\"0\" max=\"100\" step=\"1\" value=\"" + pc + "\"" + dis + " onchange=\"DsnEV.wbSetPC('" + wp + "'," + i + ",this.value)\">%</td>" +
        "<td class=\"num\">" + eh.toFixed(1) + "</td>" +
        "<td class=\"wb-del\">" + delCell + "</td></tr>";
    }).join("");
    var tot = wbTotalPC(wp);
    var wOff = mode === "weight" ? Math.abs(totW - 100) > 0.01 : Math.abs(totTH - bac) > 0.5;
    var lockNote = locked ? " <span class=\"wb-frozen\">● " + (evLockState() === "finalized" ? "Finalized" : "Locked") + " — frozen</span>" : "";
    var modeToggle = "<span class=\"wb-mode\">Enter by: <button class=\"wb-modebtn" + (mode === "weight" ? " on" : "") + "\"" + (locked ? " disabled" : "") + " onclick=\"DsnEV.wbSetMode('" + wp + "','weight')\">Weight %</button><button class=\"wb-modebtn" + (mode === "hours" ? " on" : "") + "\"" + (locked ? " disabled" : "") + " onclick=\"DsnEV.wbSetMode('" + wp + "','hours')\">Task Hours</button></span>";
    var warnMsg = mode === "weight"
      ? "⚠ Weights total " + totW.toFixed(0) + "% — they should sum to 100% so task hours reconcile to BAC hours."
      : "⚠ Task hours total " + totTH.toFixed(0) + " — they should equal the BAC hours (" + bac.toLocaleString() + ").";
    return "<tr class=\"wb-row\"><td colspan=\"6\">" +
      "<div class=\"wb-wrap\">" +
        "<div class=\"wb-head\">" +
          "<span class=\"wb-title\">📒 Earned Value Workbook — " + esc(wp) + "</span>" +
          "<span class=\"wb-per\">Period: <strong>" + esc(plabel) + "</strong>" + lockNote + "</span>" +
          "<span class=\"wb-bac\">BAC Hours (baseline): <strong>" + bac.toLocaleString() + "</strong></span>" +
          "<span class=\"wb-tot\">Total %C: <strong>" + tot.toFixed(1) + "%</strong> <span class=\"wb-sub\">(" + totEH.toFixed(1) + " earned ÷ " + totTH.toFixed(0) + " task hrs)</span></span>" +
          modeToggle +
        "</div>" +
        "<table class=\"wb-tbl\">" +
          "<thead><tr><th>Task List</th><th class=\"num\">Weight</th><th class=\"num\">Task Hours</th><th class=\"num\">% Complete</th><th class=\"num\">Earned Hours</th><th></th></tr></thead>" +
          "<tbody>" + body + "</tbody>" +
          "<tfoot><tr><td>Total</td><td class=\"num " + ((mode === "weight" && wOff) ? "wb-warn" : "") + "\">" + totW.toFixed(0) + "%</td><td class=\"num " + ((mode === "hours" && wOff) ? "wb-warn" : "") + "\">" + totTH.toFixed(0) + "</td><td class=\"num\">—</td><td class=\"num\">" + totEH.toFixed(1) + "</td><td></td></tr></tfoot>" +
        "</table>" +
        (wOff ? "<div class=\"wb-note wb-warn\">" + warnMsg + "</div>" : "") +
        (anyCarried && !locked ? "<div class=\"wb-note\">🔒 Tasks carried from a prior period can’t be removed — add new tasks going forward and update their % complete.</div>" : "") +
        (locked ? "" : "<button class=\"wb-add\" onclick=\"DsnEV.wbAddRow('" + wp + "')\">＋ Add task</button>") +
      "</div></td></tr>";
  }

  // ---- full render ---------------------------------------------------------
  function renderEvStatus(progName, projects) {
    if (!dataReady) { return "<div class=\"evHost\"><p class=\"module-intro\">Loading Earned Value data…</p></div>"; }
    if (projects.indexOf("JTB001") < 0) {
      return "<div class=\"evHost\"><p class=\"module-intro\">Earned Value Status for <strong>" + esc(progName) + "</strong>.</p>" +
        "<div class=\"placeholder-note\">Earned Value Status uses the cost-loaded schedule, available for the <strong>Demo</strong> program (project JTB001). Switch the Program selector to <strong>Demo</strong>.</div></div>";
    }
    schedSeed();
    var map = bdBuild().map;
    if (!evState._init) { Object.keys(map).forEach(function (w) { if (w.split(".").length <= 3) { evState.expanded[w] = true; } }); evState._init = true; }
    var tot = bdBuild().roots.reduce(function (a, r) { var n = evNode(r); return { bac: a.bac + n.bac, bcwp: a.bcwp + n.bcwp }; }, { bac: 0, bcwp: 0 });
    var totPc = tot.bac ? tot.bcwp / tot.bac * 100 : 0;
    function tile(label, val, sub) { return "<div class=\"tile\"><div class=\"t-label\">" + label + "</div><div class=\"t-value\">" + val + "</div><div class=\"t-sub\">" + sub + "</div></div>"; }
    var dd = "<span class=\"ev-dd\">Data date: <select onchange=\"DsnEV.evSetPeriod(this.value)\">" + PERIODS.map(function (pd) { return "<option value=\"" + pd.id + "\"" + (pd.id === period ? " selected" : "") + ">" + pd.label + "</option>"; }).join("") + "</select></span>";
    var locked = evLocked(), state = evLockState();
    var rows = evRows().map(function (r) {
      if (r.kind === "wb") { return wbPanelHtml(r.wbs); }
      if (r.kind === "task") {
        var wp = r.wbs, t = r.task, method = taskEvm(wp, t), bac = taskBAC(t), pc = taskPC(wp, t), bcwp = pc / 100 * bac;
        var msel = "<select class=\"ev-msel\"" + (locked ? " disabled" : "") + " onchange=\"DsnEV.evSetMethod('" + wp + "','" + t.id + "',this.value)\">" + PS_EV_METHODS.map(function (m) { return "<option" + (m === method ? " selected" : "") + ">" + esc(m) + "</option>"; }).join("") + "</select>";
        return "<tr class=\"ev-task\"><td class=\"ev-name\" style=\"padding-left:" + (8 + r.depth * 16) + "px\">" + esc(t.id) + " · " + esc(t.name) + "</td><td>" + msel + "</td><td class=\"ev-wbk\"></td><td class=\"num\">" + bdUsd(bac) + "</td><td class=\"num\">" + evPcCell(wp, t, method, pc, locked) + "</td><td class=\"num\">" + bdUsd(bcwp) + "</td></tr>";
      }
      var isWP = bdIsLeaf(r.wbs), roll = evNode(r.wbs);
      var hasKids = r.node.children.length > 0 || (isWP && schedTasks(r.wbs).length > 0);
      var open = !!evState.expanded[r.wbs];
      var caret = hasKids ? "<span class=\"bd-caret\" onclick=\"DsnEV.evToggle('" + r.wbs + "')\">" + (open ? "▾" : "▸") + "</span>" : "<span class=\"bd-caret\"></span>";
      var methodCol = isWP ? "<span class=\"ev-wpm" + (isLOE(evMethodOf(r.wbs)) ? " ev-loe" : "") + "\">" + esc(evMethodOf(r.wbs)) + "</span>" : "";
      var wbCell = (isWP && evIsEST(evMethodOf(r.wbs)))
        ? "<td class=\"ev-wbk\"><label class=\"ev-wbk-lbl\" title=\"Earned Value workbook (Earned Standards)\"><input type=\"checkbox\" " + (wbOn(r.wbs) ? "checked" : "") + (locked ? " disabled" : "") + " onchange=\"DsnEV.wbToggle('" + r.wbs + "',this.checked)\"> Workbook</label></td>"
        : "<td class=\"ev-wbk\"></td>";
      return "<tr class=\"ev-wbs" + (isWP ? " ev-wp" : "") + "\"><td class=\"ev-name\" style=\"padding-left:" + (8 + r.depth * 16) + "px\">" + caret + "<span class=\"ev-wid\">" + esc(r.wbs) + "</span> · " + esc(r.node.desc || "") + "</td><td>" + methodCol + "</td>" + wbCell + "<td class=\"num\">" + (roll.bac ? bdUsd(roll.bac) : "—") + "</td><td class=\"num\">" + roll.pc.toFixed(0) + "%</td><td class=\"num\">" + (roll.bcwp ? bdUsd(roll.bcwp) : "—") + "</td></tr>";
    }).join("");
    var stateLabel = { open: "Open", locked: "Locked", finalized: "Finalized" }[state];
    var lockBar = "<div class=\"ev-lockbar\">" +
      "<span class=\"ev-state ev-state-" + state + "\">● Period " + stateLabel + "</span>" +
      "<button class=\"btn\" onclick=\"DsnEV.evToggleLock()\"" + (state === "finalized" ? " disabled" : "") + ">" + (state === "locked" ? "🔓 Unlock Period" : "🔒 Lock Period") + "</button>" +
      "<button class=\"btn\" onclick=\"DsnEV.evFinalize()\"" + (state === "finalized" ? " disabled" : "") + ">" + (state === "finalized" ? "✓ Finalized" : "✓ Finalize Period") + "</button>" +
      "<span class=\"ev-lock-note\">" + (state === "finalized" ? "Entries are permanently closed for this period." : state === "locked" ? "Entries are frozen — unlock to make changes." : "Entries are open for this period.") + "</span></div>";
    return "<div class=\"evHost\">" +
      "<p class=\"module-intro\">Earned Value Status for <strong>" + esc(progName) + "</strong> — project JTB001. Set each task’s EV method &amp; % complete; the work package %C rolls up budget-weighted (BCWP ÷ BAC). LOE is time-based from the data date. EST work packages can tick <strong>EV Workbook</strong> to status via a weighted Earned-Standards task list. " + dd + "</p>" +
      lockBar +
      "<div class=\"tile-grid\" style=\"margin-bottom:18px\">" +
        tile("Budget at Complete", bdUsd(tot.bac), "Σ task BAC") +
        tile("Earned Value (BCWP)", bdUsd(tot.bcwp), "Σ %C × BAC") +
        tile("% Complete", totPc.toFixed(1) + "%", "Budget-weighted") +
        tile("Data Date", PERIOD_MAP[period] ? PERIOD_MAP[period].label : "—", "LOE basis") +
      "</div>" +
      "<div class=\"card\"><div class=\"card-head\"><span class=\"ch-title\">WBS · Work Packages · Tasks</span></div>" +
        "<div class=\"card-body\" style=\"padding:0\"><div class=\"ev-wrap\"><table class=\"ev-tbl\">" +
          "<thead><tr><th>WBS / Task</th><th>EV Method</th><th>EV Workbook</th><th class=\"num\">BAC</th><th class=\"num\">% Complete</th><th class=\"num\">BCWP</th></tr></thead>" +
          "<tbody>" + rows + "</tbody></table></div></div></div></div>";
  }

  // The window namespace the inline HTML handlers call.
  var API = {
    evToggle: evToggle, evSetPeriod: evSetPeriod, evSetMethod: evSetMethod, evSetPC: evSetPC,
    evToggleLock: evToggleLock, evFinalize: evFinalize,
    wbToggle: wbToggle, wbSetName: wbSetName, wbSetWeight: wbSetWeight, wbSetHours: wbSetHours,
    wbSetMode: wbSetMode, wbSetPC: wbSetPC, wbAddRow: wbAddRow, wbDelRow: wbDelRow
  };

  return Controller.extend("dassian.tpm.ui5.controller.EarnedValueStatus", {
    onInit: function () {
      window.DsnEV = API;
      var html = this.byId("evHtml");
      _rerender = this._render.bind(this);
      if (!dataReady) {
        var base = sap.ui.require.toUrl("dassian/tpm/ui5/model");
        var that = this;
        Promise.all([
          fetch(base + "/wbsdict.json").then(function (r) { return r.json(); }),
          fetch(base + "/cap.json").then(function (r) { return r.json(); })
        ]).then(function (res) {
          var wd = res[0], cap = res[1];
          WBS_DICT = (wd && wd.demo) ? wd.demo : (wd || { rows: [] });
          CAP_TP = (cap && cap.tp) ? cap.tp : (cap || { months: [], rows: [] });
          dataReady = true;
          _bdTree = null; schedData = null;
          that._render();
        }).catch(function (e) {
          if (html) { html.setContent("<div class=\"evHost\"><div class=\"placeholder-note\">Could not load Earned Value data: " + esc(e && e.message || e) + "</div></div>"); }
        });
      }
      this._render();
    },

    _progName: function () {
      var ui = this.getOwnerComponent().getModel("ui");
      var id = ui ? ui.getProperty("/program") : "DEMO";
      return id === "MFG" ? "MFG Program" : "Demo";
    },
    _projects: function () {
      var ui = this.getOwnerComponent().getModel("ui");
      var id = ui ? ui.getProperty("/program") : "DEMO";
      return id === "DEMO" ? ["JTB001"] : ["DD"];
    },

    onProgramChange: function () {
      var ui = this.getOwnerComponent().getModel("ui");
      PROGRAM = ui ? ui.getProperty("/program") : "DEMO";
      this._render();
    },

    _render: function () {
      var html = this.byId("evHtml");
      if (html && window.__TPM_D25__) {
        // This screen is the prototype's Earned Value workbook, built on the
        // demo WBS dictionary and time-phased plan (model/*.json). It has no
        // D25 source yet, so it is not shown as if it were D25 data.
        html.setContent("<div class=\"evHost\"><div class=\"placeholder-note\">Earned Value Status still runs on the prototype's demo WBS and is not connected to D25 yet. " +
          "For D25 figures by control account use Project Values or Variance Analysis.</div></div>");
        return;
      }
      if (html) { html.setContent(renderEvStatus(this._progName(), this._projects())); }
    },

    onExit: function () { if (window.DsnEV === API) { try { delete window.DsnEV; } catch (e) { window.DsnEV = null; } } }
  });
});
