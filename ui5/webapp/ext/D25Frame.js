/*
 * Shows a D25 launchpad app inside a TPM page (Project Setup, Reporting
 * Hierarchies, Project EAC).
 *
 * It frames the D25 launchpad itself on the app's intent, so the app looks and
 * behaves as it does in D25 (top bar, user theme, variants). The address is
 * relative: locally it goes through the dev server's /sap proxy, because D25's
 * own address needs Microsoft SSO, which does not run inside a frame. Edits are
 * saved in D25 under the signed-in user (locally, the user in ui5/.env).
 */
sap.ui.define([], function () {
  "use strict";

  var HOST = "https://d25app.dassian.org:44300";

  function path(intent) {
    return "/sap/bc/ui2/flp?sap-client=100&sap-language=EN#" + intent + "&/";
  }

  return {
    active: function () { return !!window.__TPM_D25__; },

    // control: the view's sap.ui.core.HTML that holds the frame
    show: function (control, intent, title) {
      control.setContent('<iframe class="d25App" title="' + title + '" src="' + path(intent).replace(/&/g, "&amp;") + '"></iframe>');
    },

    openInNewTab: function (intent) { window.open(HOST + path(intent), "_blank", "noopener"); }
  };
});
