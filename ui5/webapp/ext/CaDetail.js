sap.ui.define([
  "sap/m/Dialog", "sap/m/Button", "sap/m/Label", "sap/m/Text", "sap/m/ObjectStatus",
  "sap/m/Title", "sap/ui/layout/form/SimpleForm", "sap/m/BusyIndicator", "sap/m/MessageToast"
], function (Dialog, Button, Label, Text, ObjectStatus, Title, SimpleForm, BusyIndicator, MessageToast) {
  "use strict";

  // Control Account detail, opened from the Control Accounts list and from the
  // Control Accounts table on a Project page (see ext/ListReportExt).
  //
  // Why a dialog and not the Fiori elements Object Page: inside this app's custom
  // ToolPage shell, the ControlAccount Object Page creates unbound
  // "/ControlAccounts/<field>" property bindings that re-request data endlessly
  // until the browser tab runs out of memory (seen on the dev server and the
  // static build alike). The dialog reads the record directly and shows the same
  // General Information and Earned Value fields.

  var STATES = { 1: "Error", 2: "Warning", 3: "Success" };

  function money(v) {
    var n = parseFloat(v);
    return isNaN(n) ? "—" : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function ratio(v) {
    var n = parseFloat(v);
    return isNaN(n) ? "—" : n.toFixed(3);
  }

  function row(form, label, control) {
    form.addContent(new Label({ text: label }));
    form.addContent(control);
  }

  function build(ca) {
    var general = new SimpleForm({
      editable: false, layout: "ColumnLayout", columnsM: 2, columnsL: 2, columnsXL: 2,
      title: "General Information"
    });
    row(general, "WBS / CA", new Text({ text: ca.ID }));
    row(general, "Description", new Text({ text: ca.Description || "—" }));
    row(general, "Control Account Manager", new Text({ text: ca.Manager || "—" }));
    row(general, "Program", new Text({ text: ca.ProgramID || "—" }));
    row(general, "Project", new Text({ text: ca.ProjectID || "—" }));

    var evm = new SimpleForm({
      editable: false, layout: "ColumnLayout", columnsM: 2, columnsL: 2, columnsXL: 2,
      title: "Earned Value"
    });
    row(evm, "Planned Value (BCWS)", new Text({ text: money(ca.PlannedValue) }));
    row(evm, "Earned Value (BCWP)", new Text({ text: money(ca.EarnedValue) }));
    row(evm, "Actual Cost (ACWP)", new Text({ text: money(ca.ActualCost) }));
    row(evm, "Schedule Variance", new Text({ text: money(ca.ScheduleVariance) }));
    row(evm, "Cost Variance", new Text({ text: money(ca.CostVariance) }));
    row(evm, "BAC", new Text({ text: money(ca.BAC) }));
    row(evm, "EAC", new Text({ text: money(ca.EAC) }));
    row(evm, "VAC", new ObjectStatus({ text: money(ca.VAC), state: STATES[ca.VACCriticality] || "None" }));
    row(evm, "CPI", new ObjectStatus({ text: ratio(ca.CPI), state: STATES[ca.CPICriticality] || "None" }));
    row(evm, "SPI", new ObjectStatus({ text: ratio(ca.SPI), state: STATES[ca.SPICriticality] || "None" }));
    return [general, evm];
  }

  return {
    /**
     * @param {sap.ui.core.mvc.View} oView view to attach the dialog to (models, lifecycle)
     * @param {string} sId control account ID
     */
    open: function (oView, sId) {
      var oModel = oView.getModel();
      var dialog = new Dialog({
        title: "Control Account " + sId,
        contentWidth: "44rem",
        resizable: true,
        draggable: true,
        content: [new BusyIndicator({ size: "2rem" }).addStyleClass("sapUiMediumMargin")],
        endButton: new Button({ text: "Close", press: function () { dialog.close(); } }),
        afterClose: function () { dialog.destroy(); }
      });
      oView.addDependent(dialog);
      dialog.open();

      var sPath = "/ControlAccounts('" + String(sId).replace(/'/g, "''") + "')";
      var oBinding = oModel.bindContext(sPath, null, { $$groupId: "$direct" });
      oBinding.requestObject().then(function (ca) {
        if (dialog.bIsDestroyed) { return; }
        dialog.setTitle((ca.Description || "Control Account") + " — " + ca.ID);
        dialog.removeAllContent();
        build(ca).forEach(function (c) { dialog.addContent(c); });
        oBinding.destroy();
      }, function (err) {
        oBinding.destroy();
        if (dialog.bIsDestroyed) { return; }
        dialog.close();
        MessageToast.show("Could not load control account " + sId + ": " + (err && err.message));
      });
    }
  };
});
