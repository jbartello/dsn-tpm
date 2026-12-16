sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/ui/core/routing/HashChanger",
  "sap/ui/model/json/JSONModel",
  "dassian/tpm/ui5/model/D25Performance"
], function (Controller, HashChanger, JSONModel, D25) {
  "use strict";

  // Placeholders carried from the prototype (link to SAP % Complete / REC fields later).
  var PV_PCT = { DEMO: 19, MFG: 37 };
  var PV_REC = { DEMO: 0.58, MFG: 0.64 };

  // Month-end periods with time-phasing factors (plan/earn/act), matching the prototype.
  var PERIODS = [
    { id: "2025-12", label: "Dec 2025", f: { plan: 0.20, earn: 0.14, act: 0.16 } },
    { id: "2026-01", label: "Jan 2026", f: { plan: 0.36, earn: 0.28, act: 0.31 } },
    { id: "2026-02", label: "Feb 2026", f: { plan: 0.54, earn: 0.44, act: 0.49 } },
    { id: "2026-03", label: "Mar 2026", f: { plan: 0.70, earn: 0.61, act: 0.66 } },
    { id: "2026-04", label: "Apr 2026", f: { plan: 0.86, earn: 0.80, act: 0.83 } },
    { id: "2026-05", label: "May 2026", f: { plan: 1.00, earn: 1.00, act: 1.00 } }
  ];
  // With D25 connected the periods and their figures come from D25
  // (model/D25Performance.js), so nothing is time-phased here.
  if (D25.active()) { PERIODS = []; }
  var AS_REPORTED = { plan: 1, earn: 1, act: 1 };
  var PERIOD_MAP = {};
  PERIODS.forEach(function (p) { PERIOD_MAP[p.id] = p; });

  function fmtM(v) {
    var a = Math.abs(v), s = v < 0 ? "-" : "";
    return a >= 1e6 ? s + "$" + (a / 1e6).toFixed(1) + "M" : a >= 1e3 ? s + "$" + (a / 1e3).toFixed(0) + "K" : s + "$" + a.toFixed(0);
  }
  function critState(v, red, amber) { return v >= amber ? "Success" : (v >= red ? "Warning" : "Error"); }

  return Controller.extend("dassian.tpm.ui5.controller.ProjectValues", {
    onInit: function () {
      this.getView().setModel(new JSONModel({ kpi: {}, rows: [], pct: 0, rec: 0, nonrec: 0, multiProgram: false, note: "" }), "pv");
      // programs / projects / cams hold the selected keys; none selected means all.
      this.getView().setModel(new JSONModel({
        programs: [], projects: [], cams: [], period: D25.active() ? "" : "2026-05",
        projectOptions: [], camOptions: [], periods: PERIODS.map(function (p) { return { key: p.id, text: p.label }; })
      }), "flt");
      this._all = [];
      this._raw = [];
      var router = this.getOwnerComponent().getRouter();
      ["Home", "ProjectValues"].forEach(function (name) {
        router.getRoute(name).attachPatternMatched(this._followProgram, this);
      }, this);
      this._followProgram();
    },

    // The other screens work on one program (ui>/program). When it was changed
    // there, start from that program here.
    _followProgram: function () {
      var program = this.getOwnerComponent().getModel("ui").getProperty("/program");
      if (program === this._sharedProgram) { return; }
      this._sharedProgram = program;
      this.getView().getModel("flt").setProperty("/programs", program ? [program] : []);
      if (D25.active()) { this.getView().getModel("flt").setProperty("/period", ""); }   // open on its default period
      this._load();
    },

    onProgramChange: function (evt) {
      var keys = evt.getSource().getSelectedKeys(), ui = this.getOwnerComponent().getModel("ui");
      this.getView().getModel("flt").setProperty("/programs", keys);
      // keep the other screens on one of the selected programs
      if (keys.length && keys.indexOf(ui.getProperty("/program")) < 0) {
        this._sharedProgram = keys[0];
        ui.setProperty("/program", keys[0]);
      }
      this._applyPrograms();
    },
    onFilterChange: function () { this._compute(); },
    onPeriodChange: function () {
      if (D25.active()) { this._loadPeriod(); } else { this._compute(); }
    },

    // Read all control accounts; the filters then work on this copy.
    _load: function () {
      var that = this;
      this.getOwnerComponent().getModel().bindList("/ControlAccounts").requestContexts(0, 100000).then(function (ctxs) {
        that._all = ctxs.map(function (c) { return c.getObject(); });
        that._applyPrograms();
      });
    },

    // Narrow to the selected programs and offer only their projects and CAMs.
    // Selected projects / CAMs that those programs do not have are dropped.
    _applyPrograms: function () {
      var flt = this.getView().getModel("flt"), programs = flt.getProperty("/programs"), projSet = {}, camSet = {};
      this._selected = this._all.filter(function (o) { return !programs.length || programs.indexOf(o.ProgramID) >= 0; });
      this._selected.forEach(function (o) {
        if (o.ProjectID) { projSet[o.ProjectID] = true; }
        if (o.Manager) { camSet[o.Manager] = true; }
      });
      function offer(name, options, set) {
        var kept = flt.getProperty(name).filter(function (k) { return set[k]; });
        flt.setProperty(options, Object.keys(set).sort().map(function (k) { return { key: k, text: k }; }));
        flt.setProperty(name, kept);
      }
      offer("/projects", "/projectOptions", projSet);
      offer("/cams", "/camOptions", camSet);
      if (D25.active()) { this._loadPeriod(); return; }
      this._raw = this._selected;
      this._compute();
    },

    // D25 mode: offer the periods of the selected programs and read the figures
    // of the selected one.
    _loadPeriod: function () {
      var that = this, view = this.getView(), flt = view.getModel("flt"), accounts = this._selected || [];
      var call = this._call = (this._call || 0) + 1;
      var programs = flt.getProperty("/programs"), text = "";
      if (!programs.length) { programs = this.getOwnerComponent().getModel("ui").getProperty("/programs").map(function (p) { return p.key; }); }
      var show = function (rows, note) {
        if (call !== that._call) { return; }   // a filter changed meanwhile
        view.setBusy(false);
        that._raw = rows;
        that._note = note;
        that._compute();
      };
      view.setBusyIndicatorDelay(0).setBusy(true);
      D25.monthEnds(programs, flt.getProperty("/period")).then(function (m) {
        if (call !== that._call) { return null; }
        flt.setProperty("/periods", m.periods);
        flt.setProperty("/period", m.period);
        text = m.periods.filter(function (p) { return p.key === m.period; })[0].text;
        return D25.atPeriod(accounts, m.period);
      }).then(function (r) {
        if (!r) { return; }
        var left = r.missing, names = left.slice(0, 6).join(", ") + (left.length > 6 ? " and " + (left.length - 6) + " more" : "");
        show(r.rows, left.length ? "Not included, because D25 has no figures for " + text + ": " + names + "." : "");
      }).catch(function (e) { show([], "Could not load the figures from D25: " + e.message); });
    },

    // Apply the project / CAM / period filters to the cached rows and recompute everything.
    _compute: function () {
      var flt = this.getView().getModel("flt").getData();
      var f = D25.active() ? AS_REPORTED : (PERIOD_MAP[flt.period] || PERIOD_MAP["2026-05"]).f;
      var rows = [], plan = 0, earned = 0, actual = 0, bac = 0, eac = 0, vac = 0, bacOf = {};

      this._raw.forEach(function (o) {
        if (flt.projects.length && flt.projects.indexOf(o.ProjectID) < 0) { return; }
        if (flt.cams.length && flt.cams.indexOf(o.Manager) < 0) { return; }
        // time-phase PV/EV/AC by the selected month-end; BAC/EAC/VAC are at-completion (constant)
        var pv = (parseFloat(o.PlannedValue) || 0) * f.plan;
        var ev = (parseFloat(o.EarnedValue) || 0) * f.earn;
        var ac = (parseFloat(o.ActualCost) || 0) * f.act;
        var rBac = parseFloat(o.BAC) || 0, rEac = parseFloat(o.EAC) || 0, rVac = parseFloat(o.VAC) || 0;
        var cpi = ac ? ev / ac : 0, spi = pv ? ev / pv : 0;
        plan += pv; earned += ev; actual += ac; bac += rBac; eac += rEac; vac += rVac;
        bacOf[o.ProgramID] = (bacOf[o.ProgramID] || 0) + rBac;
        rows.push({
          program: o.ProgramID, wbs: o.ID, desc: o.Description, cam: o.Manager,
          pvT: fmtM(pv), evT: fmtM(ev), acT: fmtM(ac), bacT: fmtM(rBac), eacT: fmtM(rEac),
          vacT: fmtM(rVac), vac: rVac,
          cpiT: cpi.toFixed(3), spiT: spi.toFixed(3),
          cpiState: critState(cpi, 0.9, 1), spiState: critState(spi, 0.9, 1)
        });
      });

      var cpi = actual ? earned / actual : 0, spi = plan ? earned / plan : 0;
      // The placeholders are per program: average them, weighted by BAC.
      var shown = Object.keys(bacOf);
      function placeholder(values, fallback) {
        function of(p) { return values[p] != null ? values[p] : fallback; }
        if (!bac) { return shown.length ? of(shown[0]) : 0; }
        return shown.reduce(function (sum, p) { return sum + of(p) * bacOf[p]; }, 0) / bac;
      }
      var basePct = placeholder(PV_PCT, 20);
      var pct = window.__TPM_D25__ ? Math.round(bac ? earned / bac * 100 : 0)   // D25: BCWP / BAC
        : Math.round(basePct * f.earn);                           // % complete shifts with the period
      var ratio = placeholder(PV_REC, 0.6);
      var rec = bac * ratio, nonrec = bac * (1 - ratio);

      this.getView().getModel("pv").setData({
        rows: rows,
        multiProgram: shown.length > 1,
        note: this._note || "",
        pct: pct,
        rec: rec, nonrec: nonrec, recT: fmtM(rec), nonrecT: fmtM(nonrec),
        kpi: {
          bacT: fmtM(bac), eacT: fmtM(eac), vacT: fmtM(vac),
          cpiT: cpi.toFixed(3), spiT: spi.toFixed(3),
          cvT: fmtM(earned - actual), svT: fmtM(earned - plan),
          bcwsT: fmtM(plan), bcwpT: fmtM(earned), acwpT: fmtM(actual),
          cpiState: cpi >= 1 ? "Success" : (cpi >= 0.9 ? "Warning" : "Error"),
          spiState: spi >= 1 ? "Success" : (spi >= 0.9 ? "Warning" : "Error"),
          vacState: vac >= 0 ? "Success" : "Error"
        }
      });
    },

    onNavBack: function () { HashChanger.getInstance().setHash(""); }
  });
});
