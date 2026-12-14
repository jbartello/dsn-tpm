/*
 * Picks where UI5 and the OData data come from, then writes the UI5 bootstrap tag.
 *
 *  - Under `ui5 serve` (npm start) the dev server provides /resources and the
 *    OData mock middleware, so the app runs exactly as before.
 *  - On a static host (GitHub Pages, or any plain web server) there is no
 *    /resources and no mock server: UI5 is loaded from SAP's CDN and
 *    localService/staticMock.js answers the OData requests in the browser.
 *
 * Add ?static to the URL to force the static mode on the dev server.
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

  var dev = hasDevServer();
  var root = dev ? "" : CDN;
  var html = "";
  if (!dev) {
    window.__TPM_STATIC__ = true;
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
