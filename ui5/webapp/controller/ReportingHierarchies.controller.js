sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "dassian/tpm/ui5/ext/D25Frame"
], function (Controller, D25Frame) {
  "use strict";

  var D25_INTENT = "EVHierarchy-manageProject";

  return Controller.extend("dassian.tpm.ui5.controller.ReportingHierarchies", {
    onInit: function () {
      if (D25Frame.active()) {
        D25Frame.show(this.byId("d25App"), D25_INTENT, "Reporting Hierarchies (D25)");
      }
    },
    onOpenLaunchpad: function () { D25Frame.openInNewTab(D25_INTENT); }
  });
});
