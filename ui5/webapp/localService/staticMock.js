/*
 * In-browser OData V4 mock for the static (GitHub Pages) build of the app.
 *
 * Locally, `ui5 serve` runs @sap-ux/ui5-middleware-fe-mockserver, which serves
 * /odata/mainService from localService/mainService (metadata.xml + data/*.json).
 * A static host cannot run that middleware, so this script answers the same
 * requests inside the browser: it intercepts XMLHttpRequest calls to
 * /odata/mainService/ (including $batch) and serves them from the same JSON
 * files. Changes (PATCH/POST/DELETE) live in memory until the page reloads.
 *
 * Supported: $metadata, entity sets, keys, navigation properties, /$count,
 * $filter, $search, $orderby, $select, $expand (nested), $skip, $top, $count.
 * Loaded only by index.html / flp.html when the page is not on a local server.
 */
(function () {
  "use strict";

  var SERVICE = "/odata/mainService/";
  var base = document.currentScript.src.replace(/[^/]*$/, "") + "mainService/";
  var NS = "dassian.tpm.";

  var meta = { types: {}, sets: {}, setOfType: {} };
  var data = {};
  var metadataXml = "";
  var log = window.__odataMockLog = [];

  function get(url, asJson) {
    return fetch(url, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) { throw new Error(url + " " + r.status); }
      return asJson ? r.json() : r.text();
    });
  }

  // ---------------------------------------------------------------- metadata
  function parseMetadata(xml) {
    var doc = new DOMParser().parseFromString(xml, "application/xml");
    Array.prototype.forEach.call(doc.getElementsByTagName("EntityType"), function (et) {
      var t = { name: et.getAttribute("Name"), keys: [], props: {}, nav: {} };
      Array.prototype.forEach.call(et.getElementsByTagName("PropertyRef"), function (k) { t.keys.push(k.getAttribute("Name")); });
      Array.prototype.forEach.call(et.getElementsByTagName("Property"), function (p) { t.props[p.getAttribute("Name")] = p.getAttribute("Type"); });
      Array.prototype.forEach.call(et.getElementsByTagName("NavigationProperty"), function (n) {
        var type = n.getAttribute("Type"), coll = /^Collection\(/.test(type);
        var target = type.replace(/^Collection\(|\)$/g, "").replace(NS, "");
        var rc = n.getElementsByTagName("ReferentialConstraint")[0];
        t.nav[n.getAttribute("Name")] = {
          target: target, collection: coll, partner: n.getAttribute("Partner"),
          constraint: rc ? { prop: rc.getAttribute("Property"), ref: rc.getAttribute("ReferencedProperty") } : null
        };
      });
      meta.types[t.name] = t;
    });
    Array.prototype.forEach.call(doc.getElementsByTagName("EntitySet"), function (es) {
      var type = es.getAttribute("EntityType").replace(NS, "");
      meta.sets[es.getAttribute("Name")] = type;
      meta.setOfType[type] = es.getAttribute("Name");
    });
  }

  // A data provider (localService/d25Adapter.js) can supply some or all entity
  // sets; any set it leaves out comes from data/<Set>.json.
  var provider = window.__TPM_DATA_PROVIDER__;
  var metaReady = get(base + "metadata.xml").then(function (xml) {
    metadataXml = xml;
    parseMetadata(xml);
  });
  var ready = metaReady.then(function () {
    return provider ? provider() : {};
  }).then(function (provided) {
    return Promise.all(Object.keys(meta.sets).map(function (set) {
      if (provided[set]) { data[set] = provided[set]; return null; }
      return get(base + "data/" + set + ".json", true).then(function (rows) { data[set] = rows; }, function () { data[set] = []; });
    }));
  });

  // ------------------------------------------------------------- navigation
  function related(row, type, navName) {
    var nav = meta.types[type].nav[navName];
    if (!nav) { return undefined; }
    var targetRows = data[meta.setOfType[nav.target]] || [];
    if (nav.constraint) {                    // this side holds the foreign key
      var fk = row[nav.constraint.prop];
      var one = targetRows.filter(function (r) { return r[nav.constraint.ref] === fk; });
      return nav.collection ? one : (one[0] || null);
    }
    var partner = nav.partner && meta.types[nav.target].nav[nav.partner];
    if (partner && partner.constraint) {     // the other side holds the foreign key
      var key = row[partner.constraint.ref];
      var many = targetRows.filter(function (r) { return r[partner.constraint.prop] === key; });
      return nav.collection ? many : (many[0] || null);
    }
    return nav.collection ? [] : null;
  }

  // ----------------------------------------------------------------- $filter
  function tokenize(s) {
    var out = [], i = 0, m;
    while (i < s.length) {
      var c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === "'") {
        var str = ""; i++;
        while (i < s.length) {
          if (s[i] === "'" && s[i + 1] === "'") { str += "'"; i += 2; continue; }
          if (s[i] === "'") { break; }
          str += s[i++];
        }
        i++; out.push({ t: "str", v: str }); continue;
      }
      if (c === "(" || c === ")" || c === ",") { out.push({ t: c }); i++; continue; }
      m = /^-?\d+(\.\d+)?(e[+-]?\d+)?[mMdDfFlL]?/.exec(s.slice(i));
      if (m && (c !== "-" || /\d/.test(s[i + 1]))) { out.push({ t: "num", v: parseFloat(m[0]) }); i += m[0].length; continue; }
      m = /^[A-Za-z_$][\w$./]*/.exec(s.slice(i));
      if (m) { out.push({ t: "id", v: m[0] }); i += m[0].length; continue; }
      throw new Error("Unsupported $filter near: " + s.slice(i));
    }
    return out;
  }

  function parseFilter(s) {
    var toks = tokenize(s), pos = 0;
    function peek() { return toks[pos]; }
    function isWord(w) { var t = peek(); return t && t.t === "id" && t.v === w; }
    function expect(t) { if (!peek() || peek().t !== t) { throw new Error("Expected " + t + " in $filter " + s); } pos++; }
    function or() { var l = and(); while (isWord("or")) { pos++; l = { op: "or", a: l, b: and() }; } return l; }
    function and() { var l = not(); while (isWord("and")) { pos++; l = { op: "and", a: l, b: not() }; } return l; }
    function not() { if (isWord("not")) { pos++; return { op: "not", a: not() }; } return cmp(); }
    function cmp() {
      var l = primary(), t = peek();
      if (t && t.t === "id" && /^(eq|ne|gt|ge|lt|le)$/.test(t.v)) { pos++; return { op: t.v, a: l, b: primary() }; }
      if (isWord("in")) {
        pos++; expect("("); var list = [];
        while (peek() && peek().t !== ")") { list.push(primary()); if (peek() && peek().t === ",") { pos++; } }
        expect(")"); return { op: "in", a: l, list: list };
      }
      return l;
    }
    function primary() {
      var t = peek(); pos++;
      if (!t) { throw new Error("Unexpected end of $filter " + s); }
      if (t.t === "(") { var e = or(); expect(")"); return e; }
      if (t.t === "str" || t.t === "num") { return { lit: t.v }; }
      if (t.t === "id") {
        if (t.v === "true") { return { lit: true }; }
        if (t.v === "false") { return { lit: false }; }
        if (t.v === "null") { return { lit: null }; }
        if (peek() && peek().t === "(") {
          pos++; var args = [];
          while (peek() && peek().t !== ")") { args.push(or()); if (peek() && peek().t === ",") { pos++; } }
          expect(")"); return { fn: t.v, args: args };
        }
        return { path: t.v };
      }
      throw new Error("Unexpected token in $filter " + s);
    }
    var tree = or();
    if (pos < toks.length) { throw new Error("Unparsed $filter remainder: " + s); }
    return tree;
  }

  function evalPath(row, type, path) {
    var parts = path.split("/"), cur = row, t = type;
    for (var i = 0; i < parts.length; i++) {
      if (cur === null || cur === undefined) { return null; }
      if (meta.types[t] && meta.types[t].nav[parts[i]]) {
        var nav = meta.types[t].nav[parts[i]];
        cur = related(cur, t, parts[i]); t = nav.target;
      } else { cur = cur[parts[i]]; }
    }
    return cur === undefined ? null : cur;
  }

  function cmpVals(a, b) {
    if (a === null || b === null) { return a === b ? 0 : NaN; }
    var na = Number(a), nb = Number(b);
    if (typeof a !== "boolean" && typeof b !== "boolean" && a !== "" && b !== "" && !isNaN(na) && !isNaN(nb)) { return na - nb; }
    a = String(a); b = String(b);
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function evalExpr(e, row, type) {
    if ("lit" in e) { return e.lit; }
    if (e.path) { return evalPath(row, type, e.path); }
    if (e.fn) {
      var a = e.args.map(function (x) { return evalExpr(x, row, type); });
      var s0 = a[0] === null || a[0] === undefined ? "" : String(a[0]);
      switch (e.fn) {
        case "contains": return s0.indexOf(String(a[1])) >= 0;
        case "startswith": return s0.indexOf(String(a[1])) === 0;
        case "endswith": return s0.slice(-String(a[1]).length) === String(a[1]);
        case "tolower": return a[0] === null ? null : s0.toLowerCase();
        case "toupper": return a[0] === null ? null : s0.toUpperCase();
        case "trim": return a[0] === null ? null : s0.trim();
        case "length": return s0.length;
        case "indexof": return s0.indexOf(String(a[1]));
        case "substring": return a.length > 2 ? s0.substr(a[1], a[2]) : s0.substr(a[1]);
        case "concat": return s0 + String(a[1]);
        default: throw new Error("Unsupported $filter function " + e.fn);
      }
    }
    switch (e.op) {
      case "and": return !!evalExpr(e.a, row, type) && !!evalExpr(e.b, row, type);
      case "or": return !!evalExpr(e.a, row, type) || !!evalExpr(e.b, row, type);
      case "not": return !evalExpr(e.a, row, type);
      case "in":
        var v = evalExpr(e.a, row, type);
        return e.list.some(function (x) { return cmpVals(v, evalExpr(x, row, type)) === 0; });
    }
    var c = cmpVals(evalExpr(e.a, row, type), evalExpr(e.b, row, type));
    switch (e.op) {
      case "eq": return c === 0;
      case "ne": return c !== 0;
      case "gt": return c > 0;
      case "ge": return c >= 0;
      case "lt": return c < 0;
      case "le": return c <= 0;
    }
    throw new Error("Unsupported $filter operator " + e.op);
  }

  // ---------------------------------------------------------- query options
  function splitTop(s, sep) {          // split on sep outside parentheses / quotes
    var out = [], depth = 0, q = false, cur = "";
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (c === "'") { q = !q; }
      if (!q && c === "(") { depth++; }
      if (!q && c === ")") { depth--; }
      if (!q && depth === 0 && c === sep) { out.push(cur); cur = ""; continue; }
      cur += c;
    }
    if (cur) { out.push(cur); }
    return out;
  }

  function parseOptions(pairs) {       // pairs: ["$top=5", ...]
    var o = {};
    pairs.forEach(function (p) {
      var i = p.indexOf("=");
      if (i < 0) { return; }
      o[p.slice(0, i)] = p.slice(i + 1);
    });
    return o;
  }

  function parseExpand(s) {
    var out = {};
    splitTop(s, ",").forEach(function (item) {
      item = item.trim();
      var i = item.indexOf("(");
      var name = i < 0 ? item : item.slice(0, i);
      var inner = i < 0 ? "" : item.slice(i + 1, item.lastIndexOf(")"));
      out[name] = parseOptions(splitTop(inner, ";"));
    });
    return out;
  }

  function wireValue(v, edmType) {
    if (v === null || v === undefined) { return null; }
    if (edmType === "Edm.Decimal" || edmType === "Edm.Int64") { return String(v); }
    if (/^Edm\.(Int32|Int16|Byte|Double|Single)$/.test(edmType) && typeof v === "string" && v !== "") { return Number(v); }
    return v;
  }

  function shape(row, type, opts) {
    var t = meta.types[type], out = {};
    var sel = opts.$select ? opts.$select.split(",").map(function (x) { return x.trim(); }) : null;
    Object.keys(t.props).forEach(function (p) {
      if (!sel || sel.indexOf("*") >= 0 || sel.indexOf(p) >= 0 || t.keys.indexOf(p) >= 0) {
        out[p] = wireValue(row[p], t.props[p]);
      }
    });
    if (opts.$expand) {
      var ex = parseExpand(opts.$expand);
      Object.keys(ex).forEach(function (navName) {
        var nav = t.nav[navName];
        if (!nav) { return; }
        var rel = related(row, type, navName);
        out[navName] = nav.collection ? collection(rel, nav.target, ex[navName]).value
          : (rel ? shape(rel, nav.target, ex[navName]) : null);
      });
    }
    return out;
  }

  function searchMatch(row, type, term) {
    term = decodeURIComponent(term).replace(/^"|"$/g, "").toLowerCase();
    var t = meta.types[type];
    return Object.keys(t.props).some(function (p) {
      return t.props[p] === "Edm.String" && row[p] && String(row[p]).toLowerCase().indexOf(term) >= 0;
    });
  }

  function collection(rows, type, opts) {
    rows = rows.slice();
    if (opts.$filter) {
      var f = parseFilter(opts.$filter);
      rows = rows.filter(function (r) { return !!evalExpr(f, r, type); });
    }
    if (opts.$search) { rows = rows.filter(function (r) { return searchMatch(r, type, opts.$search); }); }
    if (opts.$apply) { throw new Error("$apply is not supported by the static mock: " + opts.$apply); }
    var count = rows.length;
    if (opts.$orderby) {
      var keys = opts.$orderby.split(",").map(function (k) {
        var p = k.trim().split(/\s+/); return { path: p[0], desc: p[1] === "desc" };
      });
      rows.sort(function (a, b) {
        for (var i = 0; i < keys.length; i++) {
          var c = cmpVals(evalPath(a, type, keys[i].path), evalPath(b, type, keys[i].path));
          if (c) { return keys[i].desc ? -c : c; }
        }
        return 0;
      });
    }
    var skip = parseInt(opts.$skip || "0", 10), top = opts.$top ? parseInt(opts.$top, 10) : rows.length;
    rows = rows.slice(skip, skip + top);
    var res = { value: rows.map(function (r) { return shape(r, type, opts); }) };
    res["@odata.count"] = count;        // fe-mockserver always sends it, so the app sees the same
    return res;
  }

  // ------------------------------------------------------------ dispatching
  function parseKey(type, s) {
    var t = meta.types[type], k = {};
    splitTop(s, ",").forEach(function (part) {
      var i = part.indexOf("=");
      var name = i < 0 ? t.keys[0] : part.slice(0, i).trim();
      var v = (i < 0 ? part : part.slice(i + 1)).trim();
      k[name] = /^'.*'$/.test(v) ? v.slice(1, -1).replace(/''/g, "'") : v;
    });
    return k;
  }

  function findByKey(set, type, key) {
    return (data[set] || []).filter(function (r) {
      return Object.keys(key).every(function (k) { return String(r[k]) === String(key[k]); });
    })[0];
  }

  function response(status, body, contentType) {
    return { status: status, body: body === undefined ? "" : body, contentType: contentType || "application/json;odata.metadata=minimal;IEEE754Compatible=true" };
  }
  function json(status, obj) { return response(status, JSON.stringify(obj)); }
  function error(status, msg) { return json(status, { error: { code: String(status), message: msg } }); }

  function handle(method, url, body) {
    var rel = url.indexOf(SERVICE) >= 0 ? url.slice(url.indexOf(SERVICE) + SERVICE.length) : url.replace(/^\//, "");
    var qi = rel.indexOf("?");
    var path = decodeURIComponent(qi < 0 ? rel : rel.slice(0, qi));
    var opts = parseOptions(qi < 0 ? [] : rel.slice(qi + 1).split("&").map(function (p) {
      var i = p.indexOf("=");
      return i < 0 ? p : p.slice(0, i) + "=" + decodeURIComponent(p.slice(i + 1).replace(/\+/g, " "));
    }));

    if (path === "$metadata") { return response(200, metadataXml, "application/xml"); }
    if (path === "") { return json(200, { value: Object.keys(meta.sets).map(function (s) { return { name: s, url: s }; }) }); }

    var segs = splitTop(path, "/");
    var m = /^([^(]+)(?:\((.*)\))?$/.exec(segs[0]);
    var set = m && m[1];
    if (!set || !meta.sets[set]) { return error(404, "Unknown resource " + path); }
    var type = meta.sets[set], rows = data[set], row = null, isColl = true;
    if (m[2] !== undefined) {
      row = findByKey(set, type, parseKey(type, m[2]));
      if (!row) { return error(404, "No " + set + " with key " + m[2]); }
      isColl = false;
    }
    for (var i = 1; i < segs.length; i++) {
      var seg = segs[i];
      if (seg === "$count") {
        return response(200, String(collection(rows, type, { $filter: opts.$filter, $search: opts.$search }).value.length), "text/plain");
      }
      var nm = /^([^(]+)(?:\((.*)\))?$/.exec(seg);
      var nav = meta.types[type].nav[nm[1]];
      if (isColl || !nav) {
        if (!isColl && meta.types[type].props[nm[1]]) {      // single property
          return json(200, { value: wireValue(row[nm[1]], meta.types[type].props[nm[1]]) });
        }
        return error(404, "Unsupported path " + path);
      }
      var relRows = related(row, type, nm[1]);
      type = nav.target; set = meta.setOfType[type];
      if (nav.collection) {
        rows = relRows; isColl = true; row = null;
        if (nm[2] !== undefined) {
          var key = parseKey(type, nm[2]);
          row = rows.filter(function (r) { return Object.keys(key).every(function (k) { return String(r[k]) === String(key[k]); }); })[0];
          if (!row) { return error(404, "Not found " + path); }
          isColl = false;
        }
      } else {
        row = relRows; isColl = false;
        if (!row) { return response(204); }
      }
    }

    var ctx = "$metadata#" + set;
    if (method === "GET") {
      if (isColl) {
        var res = collection(rows, type, opts), out = { "@odata.context": ctx };
        Object.keys(res).forEach(function (k) { out[k] = res[k]; });
        return json(200, out);
      }
      var one = shape(row, type, opts);
      return json(200, Object.assign({ "@odata.context": ctx + "/$entity" }, one));
    }
    var payload = body ? JSON.parse(body) : {};
    if (method === "PATCH" || method === "PUT" || method === "MERGE") {
      if (isColl) { return error(405, "Cannot " + method + " a collection"); }
      Object.keys(payload).forEach(function (k) { if (meta.types[type].props[k]) { row[k] = payload[k]; } });
      return json(200, Object.assign({ "@odata.context": ctx + "/$entity" }, shape(row, type, {})));
    }
    if (method === "POST") {
      if (!isColl) { return error(405, "POST to a single entity is not supported"); }
      var created = {};
      Object.keys(meta.types[type].props).forEach(function (p) { created[p] = p in payload ? payload[p] : null; });
      if (!created.ID) { created.ID = "NEW" + Date.now(); }
      data[set].push(created);
      return json(201, Object.assign({ "@odata.context": ctx + "/$entity" }, shape(created, type, {})));
    }
    if (method === "DELETE") {
      if (isColl) { return error(405, "Cannot delete a collection"); }
      data[set].splice(data[set].indexOf(row), 1);
      return response(204);
    }
    return error(405, "Method " + method + " not supported");
  }

  function safeHandle(method, url, body) {
    try {
      var r = handle(method, url, body);
      log.push({ method: method, url: url, status: r.status });
      return r;
    } catch (e) {
      log.push({ method: method, url: url, status: 500, error: e.message });
      console.error("[odata static mock] " + method + " " + url + ": " + e.message);
      return error(500, e.message);
    }
  }

  // ------------------------------------------------------------------ $batch
  var STATUS_TEXT = { 200: "OK", 201: "Created", 204: "No Content", 400: "Bad Request", 404: "Not Found", 405: "Method Not Allowed", 500: "Internal Server Error" };

  function boundaryOf(contentType) {
    var m = /boundary=("?)([^";]+)\1/i.exec(contentType || "");
    return m && m[2];
  }

  function parseParts(body, boundary) {
    var chunks = body.split("--" + boundary), parts = [];
    for (var i = 1; i < chunks.length; i++) {
      var c = chunks[i];
      if (/^--/.test(c)) { break; }
      parts.push(c.replace(/^\r?\n/, ""));
    }
    return parts;
  }

  function splitHead(text) {      // -> { headers: {lower: value}, body }
    var m = /\r?\n\r?\n/.exec(text);
    var head = m ? text.slice(0, m.index) : text, body = m ? text.slice(m.index + m[0].length) : "";
    var headers = {};
    head.split(/\r?\n/).forEach(function (l) {
      var i = l.indexOf(":");
      if (i > 0) { headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); }
    });
    return { headers: headers, body: body, head: head };
  }

  function httpPart(res, contentId) {
    var h = "Content-Type: application/http\r\nContent-Transfer-Encoding: binary\r\n" +
      (contentId ? "Content-ID: " + contentId + "\r\n" : "") + "\r\n" +
      "HTTP/1.1 " + res.status + " " + (STATUS_TEXT[res.status] || "") + "\r\n" +
      "OData-Version: 4.0\r\n";
    if (res.status !== 204) { h += "Content-Type: " + res.contentType + "\r\n"; }
    return h + "\r\n" + (res.status === 204 ? "" : res.body) + "\r\n";
  }

  function runRequestPart(text) {
    var outer = splitHead(text);                    // MIME headers of the part
    var inner = outer.body;
    var nl = inner.search(/\r?\n/);
    var requestLine = (nl < 0 ? inner : inner.slice(0, nl)).trim();
    var rest = splitHead(nl < 0 ? "" : inner.slice(nl).replace(/^\r?\n/, ""));
    var m = /^(\w+)\s+(\S+)/.exec(requestLine);
    var body = rest.body.replace(/\r?\n$/, "");
    return { res: safeHandle(m[1], m[2], body), contentId: outer.headers["content-id"] };
  }

  function runBatch(body, contentType) {
    var b = boundaryOf(contentType), rb = "batchresponse_" + Date.now(), out = "";
    parseParts(body, b).forEach(function (part) {
      var p = splitHead(part);
      var ct = p.headers["content-type"] || "";
      if (/multipart\/mixed/i.test(ct)) {           // change set
        var cb = "changesetresponse_" + Math.random().toString(36).slice(2), cs = "";
        parseParts(p.body, boundaryOf(ct)).forEach(function (sub) {
          var r = runRequestPart(sub);
          cs += "--" + cb + "\r\n" + httpPart(r.res, r.contentId);
        });
        cs += "--" + cb + "--\r\n";
        out += "--" + rb + "\r\nContent-Type: multipart/mixed; boundary=" + cb + "\r\n\r\n" + cs;
      } else {
        var r = runRequestPart(part);
        out += "--" + rb + "\r\n" + httpPart(r.res, r.contentId);
      }
    });
    out += "--" + rb + "--\r\n";
    return { status: 200, body: out, contentType: "multipart/mixed; boundary=" + rb };
  }

  // ------------------------------------------------------ XHR interception
  var proto = XMLHttpRequest.prototype;
  var origOpen = proto.open, origSend = proto.send, origSetHeader = proto.setRequestHeader;

  proto.open = function (method, url) {
    var abs = new URL(url, location.href);
    if (abs.pathname.indexOf(SERVICE) >= 0) {
      this.__mock = { method: String(method).toUpperCase(), url: abs.pathname + abs.search, headers: {} };
      Object.defineProperty(this, "readyState", { value: 1, configurable: true, writable: true });
      return undefined;
    }
    delete this.__mock;
    return origOpen.apply(this, arguments);
  };

  proto.setRequestHeader = function (name, value) {
    if (this.__mock) { this.__mock.headers[name.toLowerCase()] = value; return; }
    return origSetHeader.apply(this, arguments);
  };

  proto.send = function (body) {
    var xhr = this, req = this.__mock;
    if (!req) { return origSend.apply(this, arguments); }
    // $metadata only needs the schema, so the app can start drawing while a
    // data provider (D25) is still loading the rows.
    var isMeta = /\/\$metadata$/.test(req.url.split("?")[0]) && req.method === "GET";
    (isMeta ? metaReady : ready).then(function () {
      var res = /\$batch$/.test(req.url.split("?")[0]) && req.method === "POST"
        ? runBatch(String(body || ""), req.headers["content-type"])
        : safeHandle(req.method, req.url, body);
      var headers = {
        "content-type": res.contentType,
        "odata-version": "4.0",
        "x-csrf-token": "static-mock-token"
      };
      function def(k, v) { Object.defineProperty(xhr, k, { value: v, configurable: true, writable: true }); }
      def("status", res.status);
      def("statusText", STATUS_TEXT[res.status] || "");
      def("responseText", res.body);
      def("response", res.body);
      def("responseURL", new URL(req.url, location.href).href);
      def("readyState", 4);
      xhr.getResponseHeader = function (n) { var v = headers[String(n).toLowerCase()]; return v === undefined ? null : v; };
      xhr.getAllResponseHeaders = function () {
        return Object.keys(headers).map(function (k) { return k + ": " + headers[k]; }).join("\r\n") + "\r\n";
      };
      ["readystatechange", "load", "loadend"].forEach(function (ev) { xhr.dispatchEvent(new Event(ev)); });
    }, function (e) {
      console.error("[odata static mock] could not load mock data: " + e.message);
      Object.defineProperty(xhr, "status", { value: 0, configurable: true });
      Object.defineProperty(xhr, "readyState", { value: 4, configurable: true });
      ["readystatechange", "error", "loadend"].forEach(function (ev) { xhr.dispatchEvent(new Event(ev)); });
    });
  };

  proto.abort = (function (origAbort) {
    return function () { if (this.__mock) { return; } return origAbort.apply(this, arguments); };
  })(proto.abort);
})();
