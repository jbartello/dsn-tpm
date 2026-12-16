sap.ui.define([
  "sap/fe/core/rootView/RootViewBaseController",
  "sap/m/MessageBox"
], function (RootViewBaseController, MessageBox) {
  "use strict";

  // The root view is a custom sap.tnt ToolPage shell, but Fiori elements pages
  // (List Report / Object Page) call into the app's root view controller for
  // row navigation, page binding and error pages (isFclEnabled,
  // onContextBoundToView, updateUIStateForView, displayErrorPage, viewState...).
  // Extending FE's RootViewBaseController provides all of that; it finds the
  // page container through the manifest's routing controlId ("appContent").

  // routes that should highlight another nav entry: the start page (Home) is
  // Project Values, and object pages belong to their list
  var ROUTE_TO_NAV = {
    Home: "ProjectValues",
    ControlAccountsObjectPage: "ControlAccountsList",
    BaselineChangesObjectPage: "BaselineChangesList",
    ProjectsObjectPage: "ProjectsList"
  };

  return RootViewBaseController.extend("dassian.tpm.ui5.controller.App", {
    onInit: function () {
      RootViewBaseController.prototype.onInit.apply(this, arguments);
      // Reporting Hierarchies exists only in D25. Removed rather than hidden:
      // Project Setup would keep its expand arrow.
      if (!window.__TPM_D25__) { this.byId("navHierarchies").destroy(); }
      this._router = this.getOwnerComponent().getRouter();
      this._router.attachRouteMatched(this._onRouteMatched, this);
    },

    onNavSelect: function (evt) {
      var item = evt.getParameter("item");
      var key = item && item.getKey && item.getKey();
      if (key) { this._router.navTo(key); }
    },

    displayErrorPage: function (sMessage, mParameters) {
      MessageBox.error((mParameters && mParameters.description) || sMessage, {
        title: (mParameters && mParameters.title) || undefined
      });
      return Promise.resolve(true);
    },

    onToggleNav: function () {
      var tp = this.byId("toolPage");
      tp.setSideExpanded(!tp.getSideExpanded());
    },

    // Keep the side-navigation highlight in sync with whatever route is active,
    // including navigations triggered from launchpad tiles or in-page links.
    _onRouteMatched: function (evt) {
      var name = evt.getParameter("name");
      var key = ROUTE_TO_NAV[name] || name;
      var sn = this.byId("sideNav");
      var list = sn && sn.getItem();
      if (!list) { return; }
      var found = null;
      list.getItems().forEach(function (it) {
        [it].concat(it.getItems ? it.getItems() : []).forEach(function (entry) {
          if (entry.getKey && entry.getKey() === key) { found = entry; }
        });
      });
      // The tile page (Overview) has no menu entry: clear the highlight there.
      if (found || key === "Overview") { sn.setSelectedItem(found); }
    }
  });
});
