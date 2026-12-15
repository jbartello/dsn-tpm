sap.ui.define([
  "sap/fe/core/AppComponent",
  "sap/ui/model/json/JSONModel"
], function (AppComponent, JSONModel) {
  "use strict";

  return AppComponent.extend("dassian.tpm.ui5.Component", {
    metadata: {
      manifest: "json"
    },
    init: function () {
      AppComponent.prototype.init.apply(this, arguments);
      // App-wide program selection, shared by the custom (freestyle) pages.
      // With D25 connected (localService/d25Adapter.js) the programs are the
      // D25 EV projects; otherwise the two sample programs.
      var d25 = window.__TPM_D25__ || null;
      var ui = new JSONModel({
        program: d25 ? d25.defaultProgram : "DEMO",
        programs: d25 ? [] : [{ key: "DEMO", text: "Demo" }, { key: "MFG", text: "MFG Program" }],
        backend: d25 ? d25.system + " · client " + d25.client : "Sample data",
        d25: !!d25,
        // Overview tile counts (all programs).
        counts: d25 ? {} : { ControlAccounts: 39, Risks: 13, ScheduleActivities: 65, Projects: 4, BaselineChanges: 9, Artifacts: 10 }
      });
      this.setModel(ui, "ui");
      if (d25) {
        var model = this.getModel();
        ["ControlAccounts", "Risks", "ScheduleActivities", "Projects", "BaselineChanges", "Artifacts"].forEach(function (set) {
          var list = model.bindList("/" + set, null, null, null, { $count: true });
          list.requestContexts(0, 1).then(function () { ui.setProperty("/counts/" + set, String(list.getCount() || 0)); });
        });
        this.getModel().bindList("/Programs").requestContexts(0, 1000).then(function (ctxs) {
          ui.setProperty("/programs", ctxs.map(function (c) {
            var p = c.getObject();
            return { key: p.ID, text: p.Description && p.Description !== p.ID ? p.ID + " — " + p.Description : p.ID, description: p.Description };
          }));
        });
      }
    }
  });
});
