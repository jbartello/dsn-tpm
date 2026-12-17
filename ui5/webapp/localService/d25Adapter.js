/*
 * D25 data adapter: fills the TPM entity sets from the Earned Value services
 * on SAP D25 (client 100), the same services the apps in the D25 launchpad
 * space /VNO/SP_EV (page /VNO/PG_EV) use.
 *
 * Loaded by bootstrap.js only when the dev server's /sap proxy reaches D25
 * (ui5/d25-proxy.js with credentials in ui5/.env). It registers
 * window.__TPM_DATA_PROVIDER__, which staticMock.js calls instead of reading
 * data/*.json, so every screen (Fiori elements and custom) reads D25 data
 * through the app's own OData model without being rewritten.
 *
 * Mapping (D25 -> TPM):
 *   EV project  (C_EV_PROJECT_SD_UI / Project)          -> Program
 *   PS project  (C_EV_PROJECT_SD_UI / PSLink)           -> Project
 *   Control account (C_EV_PROJECT_SD_UI / ControlAccount)
 *     + burdened EV figures for the project's default status period
 *       (C_EV_PERFORMANCE_SD_UI / Performance, CA tree, live data)  -> ControlAccount
 *   BCR (C_EV_BCR_SD_UI / BaselineChangeRequest)        -> BaselineChange
 *   Risks, ScheduleActivities: no EV service holds them -> empty
 *   Artifacts: document catalog, not program data      -> sample data/Artifacts.json
 *
 * Read-only: edits made in the app stay in the browser until reload. The
 * exceptions are Project Setup, Reporting Hierarchies and Project EAC, which
 * show D25's own apps (ext/D25Frame.js).
 */
(function () {
  "use strict";

  var ROOT = "/sap/opu/odata4/vno/";
  var SVC = {
    project: ROOT + "c_ev_project_sb_ui_v4/srvd/vno/c_ev_project_sd_ui/0001/",
    perf: ROOT + "c_ev_performance_sb_ui_v4/srvd/vno/c_ev_performance_sd_ui/0001/",
    bcr: ROOT + "c_ev_bcr_sb_ui_v4/srvd/vno/c_ev_bcr_sd_ui/0001/"
  };

  function q(params) {
    return Object.keys(params).map(function (k) { return k + "=" + encodeURIComponent(params[k]); }).join("&");
  }

  // Synchronous GET used once at startup, before UI5 loads, so the app can
  // open on a real D25 program.
  // Tried twice: one slow or failed answer should not switch the app to sample data.
  function getSync(url) {
    var x;
    for (var i = 0; i < 2; i++) {
      x = new XMLHttpRequest();
      x.open("GET", url, false);
      x.setRequestHeader("Accept", "application/json");
      try { x.send(); } catch (e) { continue; }
      if (x.status === 200) { return JSON.parse(x.responseText).value; }
    }
    throw new Error(url + " " + x.status);
  }

  // A few requests at a time, so the D25 work processes are not flooded.
  var running = 0, waiting = [];
  function limited(fn) {
    return new Promise(function (resolve, reject) {
      function go() {
        running++;
        fn().then(resolve, reject).then(function () {
          running--;
          if (waiting.length) { waiting.shift()(); }
        });
      }
      if (running < 8) { go(); } else { waiting.push(go); }
    });
  }
  function getJson(url) {
    return limited(function () {
      return fetch(url, { headers: { Accept: "application/json" }, credentials: "same-origin" }).then(function (r) {
        if (!r.ok) { throw new Error("D25 " + r.status + " " + url); }
        return r.json();
      });
    });
  }

  // Async GET of a whole entity set. Ask for up to 5000 rows at once (the EV
  // services rebuild their tree for every page, so one big page is far faster
  // than many small ones). If D25 still pages the result, fetch the following
  // pages four at a time until one comes back short.
  var BIG = 5000;
  function getAll(svc, path, params) {
    var base = svc + path + "?" + q(params);
    return getJson(base + "&$top=" + BIG).then(function (first) {
      var rows = first.value || [], size = rows.length;
      if (!first["@odata.nextLink"] || !size) { return rows; }
      function batch(skip) {
        var pages = [];
        for (var i = 0; i < 4; i++) { pages.push(getJson(base + "&$skip=" + (skip + i * size) + "&$top=" + size)); }
        return Promise.all(pages).then(function (more) {
          var done = false;
          more.forEach(function (d) {
            var v = d.value || [];
            if (!done) { rows = rows.concat(v); }
            if (v.length < size) { done = true; }
          });
          return done ? rows : batch(skip + 4 * size);
        });
      }
      return batch(size);
    });
  }

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function dec(v, places) { return String(Number(num(v).toFixed(places === undefined ? 2 : places))); }
  function idxCrit(v, hasData) {
    if (!hasData) { return 0; }
    return v >= 0.95 ? 3 : v >= 0.9 ? 2 : 1;
  }
  function vacCrit(vac, bac) {
    if (vac >= 0) { return 3; }
    return bac && vac / bac > -0.1 ? 2 : 1;
  }
  // EV fields of a control account from its Performance row. Without a row (not
  // in that period) there is only the target value.
  function figures(p, target) {
    var pv = p ? num(p.BCWSBurdened) : 0, ev = p ? num(p.BCWPBurdened) : 0, ac = p ? num(p.ACWPBurdened) : 0;
    var bac = p ? num(p.BACBurdened) : num(target);
    var eac = p ? num(p.EACBurdened) : bac;
    var spi = pv ? ev / pv : 0, cpi = ac ? ev / ac : 0, vac = bac - eac;
    return {
      PlannedValue: dec(pv), EarnedValue: dec(ev), ActualCost: dec(ac),
      ScheduleVariance: dec(ev - pv), CostVariance: dec(ev - ac),
      SPI: dec(spi, 3), CPI: dec(cpi, 3),
      BAC: dec(bac), EAC: dec(eac), VAC: dec(vac),
      CPICriticality: idxCrit(cpi, !!ac), SPICriticality: idxCrit(spi, !!pv), VACCriticality: p ? vacCrit(vac, bac) : 0
    };
  }
  function uuidHex(u) { return String(u || "").replace(/-/g, "").toUpperCase(); }

  // ---------------------------------------------------------- startup info
  var perfProjects = getSync(SVC.perf + "Project?" + q({
    $select: "ProjectUUID,ProjectExtID,Description,DefaultFiscalYear,DefaultFiscalPeriod,ProjectCurrency"
  }));
  var withStatus = perfProjects.filter(function (p) { return p.DefaultFiscalYear && p.DefaultFiscalYear !== "0"; });
  var preferred = withStatus.filter(function (p) { return /^DEMO/i.test(p.ProjectExtID); })[0] || withStatus[0] || perfProjects[0];

  window.__TPM_D25__ = {
    system: "D25",
    client: "100",
    defaultProgram: preferred ? preferred.ProjectExtID : "",
    loadedAt: null,
    // For model/D25Performance.js.
    perfProjects: perfProjects,
    figures: figures,
    controlAccounts: {},   // [ControlAccount.ID] = { nodeKey, target }
    readPerformance: function (set, params) { return getAll(SVC.perf, set, params); }
  };

  // ---------------------------------------------------------- data provider
  window.__TPM_DATA_PROVIDER__ = function () {
    var active = { $filter: "IsActiveEntity eq true" };
    return Promise.all([
      getAll(SVC.project, "Project", Object.assign({ $select: "ProjectUUID,ProjectExtID,Description,ProgramManagerName", $orderby: "ProjectUUID" }, active)),
      getAll(SVC.project, "PSLink", Object.assign({ $select: "ProjectUUID,PSProject,PSProjectDescription,Sequence", $orderby: "PSLinkUUID" }, active)),
      getAll(SVC.project, "ControlAccount", Object.assign({
        $select: "CAUUID,ProjectUUID,CAExtID,Description,CAM,CAMName,WBSElementExternalID,TargetValue",
        $orderby: "CAUUID"
      }, active)),
      Promise.all(withStatus.map(function (p) {
        return getAll(SVC.perf, "Performance", {
          $filter: "ProjectUUID eq " + p.ProjectUUID + " and TreeID eq 'CA' and NodeType eq 'CA'" +
            " and FiscalYear eq '" + p.DefaultFiscalYear + "' and FiscalPeriod eq '" + p.DefaultFiscalPeriod + "'",
          $select: "NodeKey,DataSource,CAManager,BCWSBurdened,BCWPBurdened,ACWPBurdened,BACBurdened,EACBurdened",
          $orderby: "NodeKey,DataSource"
        }).catch(function (e) { console.warn("D25 performance for " + p.ProjectExtID + " not loaded: " + e.message); return []; });
      })),
      getAll(SVC.bcr, "BaselineChangeRequest", Object.assign({
        $select: "BCRID,ProjectExtID,Title,NewChangeType,StatusText,SubmittedAt,SubmittedBy,LocalCreatedAt,LocalCreatedBy",
        $orderby: "BCRUUID"
      }, active))
    ]).then(function (res) {
      var evProjects = res[0], links = res[1], cas = res[2], perfByProject = res[3], bcrs = res[4];

      // Live (L) figures win over other data sources for the same CA.
      var perf = {};
      perfByProject.forEach(function (rows) {
        rows.forEach(function (r) {
          var prev = perf[r.NodeKey];
          if (!prev || r.DataSource === "L") { perf[r.NodeKey] = r; }
        });
      });

      var programs = [], projects = [], projectIds = {}, programOf = {}, projectsOfProgram = {};
      evProjects.forEach(function (p) {
        programOf[p.ProjectUUID] = p.ProjectExtID;
        programs.push({ ID: p.ProjectExtID, Name: p.ProjectExtID, Description: p.Description || p.ProjectExtID });
        projectsOfProgram[p.ProjectExtID] = [];
      });
      function addProject(id, name, program) {
        var key = projectIds[id] ? program + ":" + id : id;
        projectIds[key] = true;
        projects.push({ ID: key, Name: name || id, ProgramID: program });
        projectsOfProgram[program].push({ id: key, ps: id });
      }
      links.slice().sort(function (a, b) { return num(a.Sequence) - num(b.Sequence); }).forEach(function (l) {
        var program = programOf[l.ProjectUUID];
        if (program) { addProject(l.PSProject, l.PSProjectDescription, program); }
      });
      evProjects.forEach(function (p) {
        if (!projectsOfProgram[p.ProjectExtID].length) { addProject(p.ProjectExtID, p.Description, p.ProjectExtID); }
      });

      var caIds = {}, controlAccounts = [];
      cas.forEach(function (c) {
        var program = programOf[c.ProjectUUID];
        if (!program) { return; }
        var wbs = c.WBSElementExternalID || "";
        var owner = projectsOfProgram[program].filter(function (p) { return wbs.indexOf(p.ps) === 0; })
          .sort(function (a, b) { return b.ps.length - a.ps.length; })[0] || projectsOfProgram[program][0];
        var id = c.CAExtID || wbs || c.CAUUID;
        if (caIds[id]) { id = program + ":" + id; }
        caIds[id] = true;

        var nodeKey = "CA" + uuidHex(c.CAUUID), p = perf[nodeKey];
        window.__TPM_D25__.controlAccounts[id] = { nodeKey: nodeKey, target: c.TargetValue };
        controlAccounts.push(Object.assign({
          ID: id,
          ProgramID: program,
          ProjectID: owner.id,
          Description: c.Description || id,
          Manager: c.CAMName || c.CAM || (p && p.CAManager) || ""
        }, figures(p, c.TargetValue)));
      });

      function day(ts) {
        if (!ts) { return ""; }
        var d = new Date(ts);
        return isNaN(d) ? "" : ("0" + (d.getMonth() + 1)).slice(-2) + "/" + ("0" + d.getDate()).slice(-2) + "/" + d.getFullYear();
      }
      var baselineChanges = bcrs.map(function (b) {
        return {
          ID: b.BCRID, ProgramID: b.ProjectExtID, Title: b.Title, Type: b.NewChangeType || "",
          Status: b.StatusText || "", DateSubmitted: day(b.SubmittedAt || b.LocalCreatedAt),
          Originator: b.SubmittedBy || b.LocalCreatedBy || "", Priority: "", CustomerDirected: false
        };
      });

      window.__TPM_D25__.loadedAt = new Date().toISOString();
      window.__TPM_D25__.counts = {
        Programs: programs.length, Projects: projects.length, ControlAccounts: controlAccounts.length,
        ControlAccountsWithEV: controlAccounts.filter(function (c) { return c.VACCriticality; }).length,
        BaselineChanges: baselineChanges.length
      };
      return {
        Programs: programs,
        Projects: projects,
        ControlAccounts: controlAccounts,
        BaselineChanges: baselineChanges,
        Risks: [],
        ScheduleActivities: []
      };
    });
  };
})();
