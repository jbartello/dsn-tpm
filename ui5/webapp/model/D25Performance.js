sap.ui.define([], function () {
  "use strict";

  /* =====================================================================
     Reads the D25 EV Performance service (/VNO/C_EV_PERFORMANCE_SD_UI) for
     the screens with a period selection. Only usable in D25 mode, when
     localService/d25Adapter.js has set window.__TPM_D25__.

     All figures are the burdened measures, as in the D25 EV Performance app.
     Closed periods use data source C (frozen at close); an open period uses
     L (live, calculated now). Results are kept until the page is reloaded,
     like the rest of the D25 data.
  ===================================================================== */

  var cache = {};
  function once(key, fn) {
    if (!cache[key]) {
      cache[key] = fn().catch(function (e) { delete cache[key]; throw e; });
    }
    return cache[key];
  }
  function read(set, params) { return window.__TPM_D25__.readPerformance(set, params); }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function key(year, period) { return year + "/" + period; }
  // Fiscal periods are unpadded strings ("1", "11"), so sort them as numbers.
  function order(r) { return num(r.FiscalYear) * 1000 + num(r.FiscalPeriod); }
  function byPeriod(a, b) { return order(a) - order(b); }
  function where(p, st) {
    return "ProjectUUID eq " + p.ProjectUUID + " and FiscalYear eq '" + st.FiscalYear + "' and FiscalPeriod eq '" + st.FiscalPeriod + "'";
  }

  // The EV project behind a TPM program, or null if it has no status period yet.
  function project(program) {
    var p = window.__TPM_D25__.perfProjects.filter(function (r) { return r.ProjectExtID === program; })[0];
    return p && p.DefaultFiscalYear && p.DefaultFiscalYear !== "0" ? p : null;
  }
  function defaultPeriod(p) { return key(p.DefaultFiscalYear, p.DefaultFiscalPeriod); }

  // A period as MM/YYYY.
  function periodText(r) { return ("0" + r.FiscalPeriod).slice(-2) + "/" + r.FiscalYear; }

  // Status periods of a project: [{ id, label, live, FiscalYear, FiscalPeriod }], oldest first.
  function periods(p) {
    return once("periods", function () {
      return read("Period", {
        $select: "ProjectUUID,FiscalYear,FiscalPeriod,MeasureSource",
        $orderby: "ProjectUUID,FiscalYear,FiscalPeriod"
      });
    }).then(function (rows) {
      return rows.filter(function (r) { return r.ProjectUUID === p.ProjectUUID; }).sort(byPeriod).map(function (r) {
        var live = r.MeasureSource === "L";
        return {
          id: key(r.FiscalYear, r.FiscalPeriod), label: periodText(r) + (live ? " (live)" : ""), live: live,
          FiscalYear: r.FiscalYear, FiscalPeriod: r.FiscalPeriod
        };
      });
    });
  }

  // Month End choices for one or more programs: every period any of them has,
  // oldest first. Resolves to { periods: [{ key, text }], period }, where period
  // is the current choice if it is still offered, else the default period of the
  // first program that has one. Marked live only if it is live for all of them.
  function monthEnds(programs, current) {
    var found = programs.map(project).filter(Boolean);
    return Promise.all(found.map(periods)).then(function (lists) {
      var byId = {};
      [].concat.apply([], lists).forEach(function (st) {
        var e = byId[st.id] = byId[st.id] || { st: st, live: true };
        e.live = e.live && st.live;
      });
      var options = Object.keys(byId).map(function (id) { return byId[id]; })
        .sort(function (a, b) { return byPeriod(a.st, b.st); })
        .map(function (e) { return { key: e.st.id, text: periodText(e.st) + (e.live ? " (live)" : "") }; });
      if (!options.length) { return { periods: [{ key: "", text: "No status period" }], period: "" }; }
      return { periods: options, period: byId[current] ? current : defaultPeriod(found[0]) };
    });
  }

  // Performance rows of a project's control accounts for a period, by node key:
  // the closed figures if there are any, else the live ones.
  function accountRows(p, st) {
    return once("accounts|" + p.ProjectUUID + "|" + st.id, function () {
      return read("Performance", {
        $filter: where(p, st) + " and TreeID eq 'CA' and NodeType eq 'CA'",
        $select: "NodeKey,DataSource,BCWSBurdened,BCWPBurdened,ACWPBurdened,BACBurdened,EACBurdened",
        $orderby: "NodeKey,DataSource"
      }).then(function (rows) {
        var source = ["C", "L", "N"].filter(function (s) { return rows.some(function (r) { return r.DataSource === s; }); })[0], map = {};
        rows.forEach(function (r) { if (r.DataSource === source) { map[r.NodeKey] = r; } });
        return map;
      });
    });
  }

  // The given /ControlAccounts rows with their figures for a period. They are
  // loaded with each program's default period. Programs that do not have the
  // period are left out and named in missing. Without a period id (no program
  // has one) the rows stay as they are. Resolves to { rows, missing }.
  function atPeriod(accounts, id) {
    if (!id) { return Promise.resolve({ rows: accounts, missing: [] }); }
    var names = accounts.map(function (o) { return o.ProgramID; }).filter(function (n, i, all) { return all.indexOf(n) === i; });
    return Promise.all(names.map(function (name) {
      var p = project(name);
      if (!p) { return null; }
      if (id === defaultPeriod(p)) { return "loaded"; }
      return periods(p).then(function (list) {
        var st = list.filter(function (x) { return x.id === id; })[0];
        return st ? accountRows(p, st) : null;
      });
    })).then(function (res) {
      var of = {}, info = window.__TPM_D25__;
      names.forEach(function (n, i) { of[n] = res[i]; });
      return {
        rows: accounts.filter(function (o) { return of[o.ProgramID]; }).map(function (o) {
          if (of[o.ProgramID] === "loaded") { return o; }
          var ca = info.controlAccounts[o.ID];
          return Object.assign({}, o, info.figures(of[o.ProgramID][ca.nodeKey], ca.target));
        }),
        missing: names.filter(function (n) { return !of[n]; })
      };
    });
  }

  // Hierarchies available for a status period, and the data source to read.
  function scope(p, st) {
    return once("scope|" + p.ProjectUUID + "|" + st.id, function () {
      return read("Scope", {
        $filter: where(p, st),
        $select: "TreeID,DataSource,TreeType,TreeOrder,HierarchyID,StatusDate,RootStatusKey",
        $orderby: "TreeID,DataSource"
      }).then(function (rows) {
        var source = rows.some(function (r) { return r.DataSource === "C"; }) ? "C" : "L";
        rows = rows.filter(function (r) { return r.DataSource === source; })
          .sort(function (a, b) { return a.TreeOrder - b.TreeOrder || (a.HierarchyID < b.HierarchyID ? -1 : 1); });
        if (!rows.length) { throw new Error("no EV status for period " + st.label); }
        return { source: source, rootKey: rows[0].RootStatusKey, statusDate: rows[0].StatusDate, trees: rows };
      });
    });
  }

  // Nodes of one hierarchy for a status period.
  function nodes(p, st, source, treeId) {
    return once(["nodes", p.ProjectUUID, st.id, source, treeId].join("|"), function () {
      return read("Performance", {
        $filter: where(p, st) + " and TreeID eq '" + treeId + "' and DataSource eq '" + source + "'",
        $select: "NodeKey,ParentNodeKey,NodeType,NodeID,NodeDescription,SortKey,ETCNotApplicable," +
          "BACBurdened,BCWSBurdened,BCWPBurdened,ACWPBurdened,EACBurdened,SVBurdened,CVBurdened,VACBurdened," +
          "SPIBurdened,CPIBurdened," +
          "SVBurdenedCriticality,CVBurdenedCriticality,VACBurdenedCriticality,SPIBurdenedCriticality,CPIBurdenedCriticality",
        $orderby: "NodeKey"
      });
    });
  }

  // Everything Project Analytics draws, for the project total.
  function analytics(p, st) {
    return once("analytics|" + p.ProjectUUID + "|" + st.id, function () {
      return scope(p, st).then(function (sc) {
        var view = "ProjectUUID eq " + p.ProjectUUID + " and ViewYear eq '" + st.FiscalYear + "' and ViewPeriod eq '" + st.FiscalPeriod + "'" +
          " and StatusKey eq '" + sc.rootKey + "'";
        return Promise.all([
          read("SCurve", {
            $filter: view, $orderby: "FiscalYear,FiscalPeriod",
            $select: "FiscalYear,FiscalPeriod,IsStatusPeriod,CumBCWSBurdened,CumBCWPBurdened,CumACWPBurdened,EACProjectionBurdened"
          }),
          read("ByPeriod", {
            $filter: view, $orderby: "FiscalYear,FiscalPeriod",
            $select: "FiscalYear,FiscalPeriod,BCWSBurdened,BCWPBurdened,ACWPBurdened,ETCBurdened"
          }),
          read("Trend", {
            $filter: "ProjectUUID eq " + p.ProjectUUID + " and TreeID eq 'CA' and NodeKey eq '" + sc.rootKey + "'",
            $orderby: "FiscalYear,FiscalPeriod", $select: "FiscalYear,FiscalPeriod,CPIBurdened,SPIBurdened"
          }),
          // All periods, because Trend has no TCPI.
          read("KPI", {
            $filter: "ProjectUUID eq " + p.ProjectUUID, $orderby: "FiscalYear,FiscalPeriod,DataSource",
            $select: "FiscalYear,FiscalPeriod,DataSource,BACBurdened,EACBurdened,VACBurdened,CPIBurdened,SPIBurdened,TCPIBACBurdened"
          }),
          read("IndependentEAC", {
            $filter: where(p, st) + " and StatusKey eq '" + sc.rootKey + "' and DataSource eq '" + sc.source + "'",
            $orderby: "IEACSequence", $select: "IEACSequence,IEACDescription,IEACStatus,IEACStatus_Text,IEACBurdened"
          }),
          nodes(p, st, sc.source, "CA")
        ]).then(function (r) {
          var kpi = r[3].filter(function (k) { return key(k.FiscalYear, k.FiscalPeriod) === st.id && k.DataSource === sc.source; })[0];
          if (!kpi) { throw new Error("no KPI figures for period " + st.label); }
          return {
            project: p, period: st, scope: sc,
            sCurve: r[0].sort(byPeriod), byPeriod: r[1], trend: r[2], kpis: r[3], kpi: kpi, ieac: r[4],
            controlAccounts: r[5].filter(function (n) { return n.NodeType === "CA"; })
          };
        });
      });
    });
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  return {
    active: function () { return !!window.__TPM_D25__; },
    project: project, periods: periods, defaultPeriod: defaultPeriod, periodText: periodText,
    monthEnds: monthEnds, atPeriod: atPeriod,
    scope: scope, nodes: nodes, analytics: analytics,
    num: num, order: order, esc: esc,
    sourceText: function (source) { return source === "C" ? "closed period" : "live, calculated now"; }
  };
});
