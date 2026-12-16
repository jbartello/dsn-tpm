# Dassian TPM — SAP Fiori elements / UI5

A UI5 port of the TPM prototype (`../dassian-tpm-springboard.html`), built as a **SAP Fiori elements** app on an **OData V4 mock** service. The list/object-page modules are generated from OData annotations (metadata-driven); the bespoke analytical screens (EVM charts, Gantt, 5×5 risk matrix, Monte Carlo, waterfall) are added as **custom pages/sections** inside the same Fiori elements app.

## Architecture

```
ui5/
  package.json            devDeps: @ui5/cli, @sap-ux/ui5-middleware-fe-mockserver
  ui5.yaml                UI5 tooling + fe-mockserver (serves OData V4 at /odata/mainService)
  webapp/
    index.html            UI5 CDN/tooling bootstrap, Horizon theme
    Component.js          extends sap.fe.core.AppComponent
    manifest.json         app descriptor: data source, models, FE routing (List Report + Object Page)
    view/App.view.xml     sap.m.App root (NavContainer routing)
    i18n/i18n.properties
    annotations/annotations.xml   UI annotations (LineItem, SelectionFields, HeaderInfo, Facets, DataPoints)
    localService/mainService/
      metadata.xml        OData V4 EDMX (Program, Project, ControlAccount)
      data/*.json         mock data generated from the real prototype data
```

- **Model:** JSON mock data served as OData V4 by the Fiori-tools mock server, so the same app runs unchanged against a real ABAP CDS/RAP service later (swap the data source).
- **Theme:** `sap_horizon` — the current Fiori look the HTML prototype hand-rolled.
- **R/Y/G bands:** carried as `*Criticality` fields (1=red, 2=amber, 3=green) and rendered via `UI.DataPoint` criticality — no custom CSS.

## Run it

Requires Node 18+.

```bash
cd ui5
npm install
npm start
```

`npm start` launches the UI5 dev server with the OData mock and opens the app.

### Hosted as static files (GitHub Pages)

The same `webapp/` folder also runs on any static web host, which is how it is published at
`https://jbartello.github.io/dsn-tpm/ui5/webapp/index.html`. `webapp/bootstrap.js` checks whether
the UI5 dev server is there; if not, it loads SAPUI5 from SAP's CDN (`ui5.sap.com`, the same 1.120
release line) and `webapp/localService/staticMock.js` answers the OData V4 requests in the browser
from the same `metadata.xml` and `data/*.json`. Edits made in the hosted app last until the page is
reloaded. Add `?static` to the URL to try that mode on the dev server.

Two entry points:
- **`index.html`** — the app standalone (opens on Project Values; the side menu leads to each module, and the tile page is at `#/Overview`).
- **`flp.html`** — the app inside the full **Fiori Launchpad shell** (`sap.ushell` sandbox): SAP shell bar, user menu, with the app embedded. Boots straight into the app via the `#tpm-display` intent.

Every module is reachable from the side menu and from the tile page at `#/Overview` (9 tiles, matching the prototype's screens). Project Values / Project Setup / Baseline Change are Fiori elements List Reports + Object Pages; Risk Information, Project Analytics, Master Schedule + Monte Carlo, Variance Analysis, Project EAC and Artifacts & Reports are custom freestyle pages. A Demo / MFG program switch drives the custom pages. On Project Values the Program, Project and CAM filters take several values (none selected = all); the other pages work on one program, and follow the first one selected there.

## Connect to SAP D25 (client 100)

Run locally, the app can read live Earned Value data from D25: the OData V4
services behind the D25 launchpad space `/VNO/SP_EV` (page `/VNO/PG_EV`,
package `/VNO/EV_UI`).

1. Create `ui5/.env` (git-ignored; copy `.env.example`) with your own D25 user:
   `SAP_D25_USER=...` and `SAP_D25_PASSWORD=...`. D25 signs browsers in through
   Microsoft SSO, which cannot run on localhost, so the dev server signs in with
   basic auth instead.
2. `npm start`. The header shows **D25 · client 100** when connected and
   **Sample data** otherwise. Add `?mock` to the URL to use the sample data anyway.

How it works: `d25-proxy.js` (a UI5 server middleware) forwards `/sap/...` to
`https://d25app.dassian.org:44300` with `sap-client=100`.
`webapp/localService/d25Adapter.js` reads the EV services once at startup and
maps them onto the app's own entity sets, which `staticMock.js` then serves to
the screens:

| TPM | D25 source |
|---|---|
| Program | EV project (`/VNO/C_EV_PROJECT_SD_UI` › `Project`) |
| Project | linked PS project (`… › PSLink`) |
| Control account | `… › ControlAccount` + burdened BCWS/BCWP/ACWP/BAC/EAC for the project's default status period (`/VNO/C_EV_PERFORMANCE_SD_UI` › `Performance`, CA tree) |
| Baseline change | `/VNO/C_EV_BCR_SD_UI` › `BaselineChangeRequest` |
| Risks, schedule activities | none on the EV page: empty |
| Artifacts | sample catalog |

**Project Setup** shows the D25 launchpad on the app **Manage EV Projects**
(`EVProject-manage`) beside the TPM menu, framed through the proxy. It is the
D25 app unchanged, and **edits made there are real**: they are saved in D25 under
the user in `ui5/.env`. Reload the TPM app to see them on its other screens.
**Open in new tab** opens it at its D25 address with your own sign-in. The
sample-data mode keeps the prototype's setup screen.

**Project EAC** does the same with the D25 app **EAC Workbench** (`EVPlan-eac`),
and **Reporting Hierarchies**, under Project Setup in the menu, with
`EVHierarchy-manageProject`. Reporting Hierarchies has no sample-data version, so
it is in the menu only when D25 is connected. All three use
`webapp/ext/D25Frame.js`.

**Month End** on Project Values, Program Information and Variance Analysis, and
**Status period** on Project Analytics and Earned Value Status, list the periods
D25 has for the program as MM/YYYY (fiscal period and year; "(live)" marks the open
one). The first three open on the program's default period and read the control
account figures of another one when it is selected. With several programs on
Project Values the list holds every period any of them has, and programs without
the selected one are left out and named. Variance Analysis compares with the
period before the selected one. Artifacts & Reports keeps its sample months.

Project Analytics and Earned Value Status read the EV Performance service
(`/VNO/C_EV_PERFORMANCE_SD_UI`) directly, also through
`webapp/model/D25Performance.js`, when they are opened:

| Screen | D25 source |
|---|---|
| Project Analytics: S-curve, cumulative CV/SV | `SCurve` |
| Project Analytics: CPI/SPI trend, TCPI | `Trend` (a live period takes its CPI/SPI from `KPI`), `KPI` |
| Project Analytics: cost per period, current-period CV/SV | `ByPeriod` |
| Project Analytics: bullseye | `Performance`, control accounts of the CA tree |
| Project Analytics: EAC forecasting, IEAC | `KPI`, `IndependentEAC` |
| Earned Value Status | `Performance`, any hierarchy that `Scope` lists (opens on the CA/WP tree) |

Both open on the project's default status period and offer every period in
`Period`. Figures are burdened, as in the D25 EV Performance app. Closed periods
read data source `C`; the open period reads `L` (**Live (now)** in the D25 app,
which itself opens on **Live (nightly)** when a nightly load exists). Programs
without a status period in D25 show a note instead of figures.

To compare with D25, open its EV Performance app through the same proxy while
`npm start` runs: `/sap/bc/ui5_ui5/vno/evperf/index.html`.

Limits today: apart from the three D25 apps above the screens are read-only
(edits stay in the browser until reload, and Earned Value Status has no progress entry in D25
mode); D25 data is read once and kept
until reload. The GitHub Pages copy cannot reach D25 and always uses the sample
data.

### Hosted on D25

The app is also uploaded to D25 as the UI5 app `ZDSN_TPM` (package `$TMP`, so no
transport), where each user signs in as themselves:
`https://d25app.dassian.org:44300/sap/bc/ui5_ui5/sap/zdsn_tpm/index.html?sap-client=100`

It is a copy of `webapp/` without `flp.html`, `flpboot.js` and `appconfig/`, and
does not follow this repository: upload it again after a change (service
`/sap/opu/odata/UI5/ABAP_REPOSITORY_SRV`). Before every upload, set the 14-digit
`?v=` number in `index.html` to the current date and time, or browsers keep the
old files for up to a year.

The app does not probe for files when it runs on D25 (see `bootstrap.js`); keep it
that way, and check uploaded files with plain GET requests only.

## Module → page mapping

| Prototype screen | UI5 realization | Status |
|---|---|---|
| Project Values (Control Account summary) | FE **List Report + Object Page** on `ControlAccount` | ✅ |
| **Risk Information** | One screen: 5×5 probability/impact matrix + Risks/Opportunities register + detail dialog (Details / Scoring / Mitigation), program-aware. PMBOK fields on `Risk` (Risk ID, RBS category, response strategy, triggers) and cause/event/effect | ✅ |
| Project Analytics (EVM charts) | Custom freestyle page: `sap.viz` VizFrame (BAC vs EAC column, CPI/SPI scatter) | ✅ Phase 4 |
| Springboard launchpad | FLP sandbox (`sap.ushell`) — single entry linking both apps | ▢ Phase 4 |
| Project Setup | FE List Report + Object Page on `Project`: Project Header section + embedded Control Accounts table (navigation) | ✅ Phase 7 |
| Project Baseline / Change Request | FE List Report + Object Page on `BaselineChange` (9 BCR/FCR records) | ✅ Phase 8 |
| Project EAC | Custom freestyle page: BAC / Contract EAC / IEAC(CPI) / IEAC(CPI×SPI) / VAC per CA + program rollup | ✅ Phase 7 |
| Master Schedule + Monte Carlo | Custom freestyle page: activity table + Monte Carlo schedule-risk (triangular durations, P-values, completion-confidence S-curve via VizFrame, LOE toggle) | ✅ Phase 5 |
| Variance Analysis Report | Custom freestyle page: expandable Format-5 narrative per out-of-tolerance CA (EVM stat grid, AI-draft, reactive completeness, approve workflow) | ✅ Phase 6 |
| Artifacts & Reports | One screen: the 10-document catalog where opening a row shows that report — WBS Dictionary / RAM / CAP / Tripwire / Control Log open an embedded data grid; IMS / VAR navigate to their module | ✅ |
| Springboard launchpad (tile home) | In-app `GenericTile` launchpad routing to each app | ✅ Phase 3 |
| Object Pages (Control Account, Risk) | FE Object Page, all fields binding | ✅ Phase 3 (fixed) |

### Phase 3 notes
- **Object pages fixed.** The blank numeric fields were an `Edm.Decimal` representation bug: OData V4 carries decimals as JSON **strings**, but the mock emitted numbers, so UI5's Decimal type rendered them empty. Decimal mock fields are now strings; Control Account and Risk object pages fully populate.
- **Launchpad.** `index.html` opens on Project Values, with the tile springboard at `#/Overview`; `flp.html` runs the same app inside the full `sap.ushell` Fiori Launchpad shell. The standalone runtime logs a non-fatal `navigationService.storeInnerAppStateAsync` message; navigation still completes.

## Production path

Replace the mock with an **ABAP RAP** service: CDS views for the entities,
exposed as OData V4, with the UI annotations moved to CDS metadata extensions.
The Fiori elements front end stays essentially unchanged. See **[PRODUCTION.md](PRODUCTION.md)**
for the full entity→CDS mapping, service exposure, RAP behavior, and what changes
in `webapp/` — plus an example CDS view in [docs/C_TPMControlAccount.cds](docs/C_TPMControlAccount.cds).
