sap.ui.define([
  "sap/ui/core/mvc/ControllerExtension",
  "dassian/tpm/ui5/ext/BcrDetail",
  "dassian/tpm/ui5/ext/CaDetail",
  "sap/ui/core/routing/HashChanger"
], function (ControllerExtension, BcrDetail, CaDetail, HashChanger) {
  "use strict";

  // Fiori elements List Report extension. The app runs inside a custom sap.tnt
  // ToolPage shell, so FE's built-in list → object-page navigation (which needs
  // the FE RootViewController) throws. For Baseline Changes we intercept the row
  // press and open the rich BCR detail slide-out instead; Control Accounts open a
  // detail dialog (ext/CaDetail explains why not the Object Page); for every other entity
  // we route to its object page ourselves (e.g. #/ControlAccounts('X')), which
  // matches the app's own manifest routes. Also used by the Object Page, so rows
  // of embedded tables (Project -> Control Accounts) open the same way. (The toolbar "Create" action is handled by
  // the ext/BcrActions handler module, which FE loads from the manifest.)
  return ControllerExtension.extend("dassian.tpm.ui5.ext.ListReportExt", {
    override: {
      routing: {
        onBeforeNavigation: function (mParams) {
          var ctx = mParams && mParams.bindingContext;
          if (!ctx || typeof ctx.getPath !== "function") { return false; }
          if (ctx.getPath().indexOf("/BaselineChanges") === 0) {
            BcrDetail.open(this.base.getView(), ctx.getProperty("ID"), ctx);
            return true;   // cancel the default FE navigation
          }
          if (/(^|\/)ControlAccounts\([^/]*\)$/.test(ctx.getPath())) {
            CaDetail.open(this.base.getView(), ctx.getProperty("ID"));
            return true;
          }
          var go = function (path) { HashChanger.getInstance().setHash(path.replace(/^\//, "")); };
          if (typeof ctx.requestCanonicalPath === "function") {
            ctx.requestCanonicalPath().then(go, function () { go(ctx.getPath()); });
          } else {
            go(ctx.getPath());
          }
          return true;     // FE's own navigation needs its RootViewController
        }
      }
    }
  });
});
