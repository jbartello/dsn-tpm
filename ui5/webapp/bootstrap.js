/*
 * Picks where UI5 and the OData data come from, then writes the UI5 bootstrap tag.
 *
 *  - Under `ui5 serve` (npm start) the dev server provides /resources and the
 *    OData mock middleware, so the app runs exactly as before.
 *  - On a static host (GitHub Pages, or any plain web server) there is no
 *    /resources and no mock server: UI5 is loaded from SAP's CDN and
 *    localService/staticMock.js answers the OData requests in the browser.
 *
 *  - Under `ui5 serve` with D25 credentials in ui5/.env, the dev server's /sap
 *    proxy reaches SAP D25 client 100: localService/d25Adapter.js loads the
 *    Earned Value data from D25 and staticMock.js serves it to the app.
 *
 * Add ?static to the URL to force the static mode on the dev server, or ?mock
 * to use the sample data even when D25 is reachable.
 * Usage: <script src="bootstrap.js" data-ui5-attrs='{...bootstrap data-* attributes...}'></script>
 */
(function () {
  "use strict";
  var CDN = "https://ui5.sap.com/1.120.53/";
  var me = document.currentScript;
  var attrs = JSON.parse(me.getAttribute("data-ui5-attrs") || "{}");
  var withUshell = me.getAttribute("data-ushell") === "true";

  function hasDevServer() {
    if (/[?&]static\b/.test(location.search)) { return false; }
    try {
      var x = new XMLHttpRequest();
      x.open("HEAD", "resources/sap-ui-version.json", false);
      x.send();
      return x.status === 200;
    } catch (e) { return false; }
  }

  function hasD25() {
    if (/[?&]mock\b/.test(location.search)) { return false; }
    try {
      var x = new XMLHttpRequest();
      x.open("HEAD", "/sap/public/ping", false);
      x.send();
      return x.status === 200;
    } catch (e) { return false; }
  }

  var dev = hasDevServer();
  var d25 = dev && hasD25();
  var root = dev ? "" : CDN;
  var html = "";
  if (!dev) {
    window.__TPM_STATIC__ = true;
  }
  if (d25) {
    html += '<script src="localService/d25Adapter.js"><\/script>';
  }
  if (!dev || d25) {
    html += '<script src="localService/staticMock.js"><\/script>';
  }
  if (withUshell) {
    html += '<script id="sap-ushell-bootstrap" src="' + root + 'resources/sap/ushell/bootstrap/sandbox2.js"><\/script>';
  }
  html += '<script id="sap-ui-bootstrap" src="' + root + 'resources/sap-ui-core.js"';
  Object.keys(attrs).forEach(function (k) {
    html += " " + k + "='" + String(attrs[k]).replace(/'/g, "&#39;") + "'";
  });
  html += "><\/script>";
  document.write(html);
})();
