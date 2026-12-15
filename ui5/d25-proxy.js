/*
 * d25-proxy — UI5 tooling server middleware that forwards /sap/... requests
 * from the local dev server to the D25 SAP system (client 100).
 *
 * D25 signs browsers in through Microsoft SSO, which cannot run against
 * localhost, so the proxy signs in with basic auth instead. Credentials are
 * read from ui5/.env (git-ignored) or from the environment:
 *
 *   SAP_D25_USER=<your SAP user>
 *   SAP_D25_PASSWORD=<your SAP password>
 *
 * Without credentials the proxy answers /sap/... with 503 and the app keeps
 * running on mock data.
 */
"use strict";

const https = require("https");
const fs = require("fs");
const path = require("path");

function readEnvFile(file) {
	const out = {};
	if (!fs.existsSync(file)) {
		return out;
	}
	for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
		const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
		if (m && !line.trim().startsWith("#")) {
			out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
		}
	}
	return out;
}

// Make SAP's cookies usable on http://localhost: drop Domain, Secure,
// SameSite=None and Partitioned, and keep the path.
function localCookie(c) {
	return c
		.split(";")
		.map((p) => p.trim())
		.filter((p) => p && !/^(domain|secure|samesite|partitioned)\b/i.test(p))
		.join("; ");
}

module.exports = function ({ log, options }) {
	const cfg = (options && options.configuration) || {};
	const target = new URL(cfg.url || "https://d25app.dassian.org:44300");
	const client = String(cfg.client || "100");
	const env = Object.assign(readEnvFile(path.join(__dirname, ".env")), process.env);
	const user = env.SAP_D25_USER;
	const password = env.SAP_D25_PASSWORD;
	const auth = user && password ? "Basic " + Buffer.from(user + ":" + password).toString("base64") : null;
	const agent = new https.Agent({ keepAlive: true, rejectUnauthorized: cfg.strictSSL !== false });

	log.info(
		auth
			? `D25 proxy: /sap -> ${target.origin} client ${client} as ${user}`
			: "D25 proxy: no SAP_D25_USER / SAP_D25_PASSWORD in ui5/.env, /sap requests answer 503"
	);

	return function d25Proxy(req, res, next) {
		if (!req.url.startsWith("/sap/")) {
			return next();
		}
		if (!auth) {
			res.statusCode = 503;
			res.setHeader("Content-Type", "text/plain");
			return res.end("D25 proxy has no credentials: set SAP_D25_USER and SAP_D25_PASSWORD in ui5/.env");
		}
		const url = new URL(req.url, target.origin);
		if (!url.searchParams.has("sap-client")) {
			url.searchParams.set("sap-client", client);
		}
		const headers = Object.assign({}, req.headers, { host: target.host, authorization: auth });
		delete headers.origin;
		delete headers.referer;
		const upstream = https.request(
			url,
			{ method: req.method, headers, agent },
			(up) => {
				const out = Object.assign({}, up.headers);
				if (out["set-cookie"]) {
					out["set-cookie"] = out["set-cookie"].map(localCookie);
				}
				delete out["www-authenticate"]; // never show the browser's own login box
				res.writeHead(up.statusCode, out);
				up.pipe(res);
			}
		);
		upstream.on("error", (e) => {
			log.error("D25 proxy: " + e.message);
			if (!res.headersSent) {
				res.statusCode = 502;
				res.setHeader("Content-Type", "text/plain");
			}
			res.end("D25 proxy error: " + e.message);
		});
		req.pipe(upstream);
	};
};
