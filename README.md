# ADO Work Item AI Assistant

A lightweight Python + HTML/CSS/JavaScript assistant for Azure DevOps work items and Test Plans, with local AI-assisted workflows and browser-based test planning/result handling.

## Core Features

- Read Azure DevOps test case details through Test Planner using a Personal Access Token (PAT).
- Work Items / Test Case supports ID/title search, one selected case, and Details, Automation, and execution History tabs.
- Show page shells for Objective, Post Development Bug, User Story, Feature, and Task under Work Items.
- Chat through GitHub Copilot using a session-only GitHub PAT, native Auto routing, current page context, and optional ADO work-item attachments.
- Test Results workspace with Summary, Test Planner, Result Logger, Result Tracker, and Charts.
- Test Planner can select ADO test cases and generate Visual Studio UFT `.playlist` files directly in the web app.
- Test Planner can assign or reassign the actual Azure DevOps Test Point tester for one or multiple selected points.
- Result Logger preserves the existing CSV/TXT/paste ingestion, ADO synchronization, ready-to-log preview, guarded ADO Test Run publishing, and OTE workbook transfer.
- Result Tracker saves independent current-ADO and CSV result snapshots, local outcome overrides, investigation notes, and defects, with inline filters, sorting, pagination, and formatted Excel/CSV exports. It never publishes to ADO.
- Includes a floating AI chatbox in the frontend.
- Includes a local Setup page for Azure DevOps connection settings.
- Shows live ADO connection state and a glowing local app running/stopped indicator.
- Keeps the ADO PAT in backend process memory only for the current app session. AI tokens remain backend-only. No secret is exposed to frontend code.

## Project Structure

```text
ADO_Workitem_Handeller/
├── backend/
├── frontend/
├── launcher/
│   ├── ADOWorkItemLauncher.exe
│   ├── Start-Windows.ps1       # editable source, not the user entry point
│   ├── build_launcher.ps1
│   ├── Start-Unix.command
│   └── Start-Linux.sh
├── docs/
├── tests/
├── start_app.py
├── .gitignore
└── README.md
```

The former standalone `UFT_Playlist_Generator-main` PowerShell/WinForms utility has been removed. Playlist generation is now part of the Test Planner page, so there is no second implementation or separate executable/build path to maintain.

## One-click start — one launcher per platform

The Windows, macOS, and Linux start launchers use the same bootstrap:

```text
one click -> ensure Python environment -> start/reuse detached backend
          -> wait for /api/health -> open localhost -> launcher exits
```

The backend keeps running after the launcher exits. If it is already running with the current Python source, using the launcher again opens the existing localhost app. If its source has changed, the launcher restarts the exact app instance it previously recorded before opening the browser. The restart clears the session-only ADO PAT, so reconnect on Setup.

### Windows

Double-click:

```text
launcher/ADOWorkItemLauncher.exe
```

The EXE is built from `Start-Windows.ps1` with ps2exe `-noConsole`. It uses
`pythonw.exe` (or `pyw.exe` on first run), waits for `start_app.py` to finish
setup and open the browser, and then closes automatically. The Flask backend is
detached and keeps running; no launcher console needs to stay open. Startup
errors are shown in a dialog and recorded in `logs/launcher.log`.

To rebuild the EXE on Windows after editing the PowerShell source, install
ps2exe and run `launcher/build_launcher.ps1`. GitHub Actions also rebuilds the
EXE when the launcher source or build script changes.

### macOS / Unix

Double-click:

```text
launcher/Start-Unix.command
```

It starts the same `start_app.py` bootstrapper and returns after the detached backend is healthy and localhost has opened.

### Linux

Run:

```bash
./launcher/Start-Linux.sh
```

If executable permissions were removed while copying the repository, restore them once:

```bash
chmod +x launcher/Start-Unix.command launcher/Start-Linux.sh
```

### Clean restart after an update

On Windows, double-click **`launcher/Restart-Windows.cmd`**. From a macOS or Linux terminal, pass **`--restart`** to the normal launcher:

```bash
./launcher/Start-Unix.command --restart  # macOS
./launcher/Start-Linux.sh --restart      # Linux
```

This stops the backend recorded by this checkout, clears app Python bytecode, starts a fresh backend, and opens the app with a request to clear its HTTP cache in the browser. Saved Result Tracker data, browser storage, settings, logs, and the Python environment are preserved. Reconnect to ADO or Copilot on Setup after restarting.

The configured host/port is respected; the default is `http://127.0.0.1:5000`. Runtime state is stored under `.runtime/` and logs are written to:

```text
logs/backend.log
logs/launcher.log
```

For troubleshooting or an explicit manual stop, the shared bootstrapper is available directly:

```text
python start_app.py --stop
```

## Manual / Debug Start

The launchers are the normal way to use the app. For backend debugging, you can still run it manually.

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py
```

Then open:

```text
http://localhost:5000
```

## Setup

Use the Setup page to configure the Azure DevOps connection:

```text
ADO organization   (defaults to aspentechnology)
ADO project        (defaults to AspenTech SAFe)
ADO PAT
```

The PAT field is blank by default and the PAT is never returned to the frontend. `Connect to ADO` stays disabled until organization, project, and PAT are all filled. Clicking it persists only the non-secret organization/project settings, tests the connection, and keeps the PAT only in backend process memory for the current app session. While ADO is being checked, the header shows an animated `Connecting to ADO…` indicator; the connection request times out after 30 seconds. On success the header shows `ADO connected`, the PAT field is cleared, and the button becomes disabled again. After the backend process terminates, the PAT is gone; the next launch starts as `ADO not connected` and requires the PAT again. Legacy `ADO_PAT` entries are removed from `backend/.env` at backend startup.

### Activate the AI Assistant

Python **3.11+** is required. Relaunch after pulling the changes; the launcher installs the pinned `github-copilot-sdk` dependency automatically. If an existing `backend/.venv` uses Python 3.10, recreate it with Python 3.11+ before relaunching.

1. In **Setup → AI Assistant · GitHub Copilot**, enter a fine-grained GitHub PAT with **Copilot Requests** permission. The account needs Copilot access; classic PATs are not supported. This is separate from the ADO PAT.
2. Click **Connect to Copilot**. The first connection automatically downloads the SDK's pinned runtime; allow network access to GitHub releases. A progress indicator stays visible while connecting. No separate Copilot CLI or Node.js installation is needed for this SDK runtime.
3. Open the floating **AI** button. Copilot Auto routes each request. The context indicator shows the page currently available to the assistant.
4. Ask about the current page or the work item you have open. You can also enter up to 20 comma/space-separated work-item IDs to attach their ADO fields. Manual attachments require an active ADO connection.
5. Continue with follow-up questions. Up to 20 messages are retained in browser memory for follow-ups on the same page and dataset. **New chat** clears the conversation and attachments. A browser refresh clears the conversation. **Disconnect AI** removes the backend's PAT; terminating the backend also removes it.

The assistant analyzes and drafts content for review. It has no shell, file, or ADO write tools. Copilot requests use your account's Auto access and usage allowance. The retired GitHub Models inference endpoint and old `AI_*` / `GITHUB_TOKEN` settings are no longer used by the assistant; remove legacy credentials from `.env` if present.

The Test Planner and Result Tracker counters update as you filter. **Showing 65 of 100 test cases** counts the distinct matching cases across the loaded suite, including cases on later pages. A separate test-point count appears when configurations create multiple rows per case. Planner selection controls still operate on test points.

[Copilot SDK authentication](https://github.com/github/copilot-sdk/blob/main/docs/auth/authenticate.md).

Non-secret ADO settings may still be configured in `backend/.env`:

```env
ADO_ORGANIZATION=your-org
ADO_PROJECT=your-project
```

## Security Rule

Never put credentials in frontend source, browser storage, JSON exports, or logs. Both the ADO PAT and the Copilot PAT entered on Setup are kept in backend process memory only. Status endpoints never return them; password fields clear after successful connection. This app is intended for a local, single-user machine.

## Result Logger

The Test Results URL is shared between Summary, Test Planner, Result Logger, and Charts. Enter or change it on any sub-page; even sub-pages initialized later use the same URL. Use that page's load/update action to read its data. A shared header displays the Test Plan and Test Suite names after a successful read on any sub-page, and clears when the URL or ADO connection changes.

### Test Suite Execution Analytics

Open **Test Results → Charts**, paste an Azure DevOps URL containing the plan and suite, and click **Load Charts**. **Test Suite Execution Analytics** loads automatically for that suite. The chart stacks results by contributor and keeps days with zero activity between results on the timeline. Hover or focus a segment for its date, contributor, count and share of that day's results. Click an active column or activate its date button to enlarge that day and see its total and contributor counts. Use **Back to timeline** or press Escape to return. Select a **Testing Round** to see its duration, status and totals above the bars. The round boundary markers also show round details. **Refresh** fetches current history for the loaded suite. Date and contributor filters, round selection, day focus and inactivity settings use the history already in memory.

The From date starts at the earliest result found for the suite and moves back if older results are found. Use either calendar button or type a date to filter the chart. Clear From to restore automatic detection. **Hide trailing idle days** is on by default and clips the chart after the last result in the displayed date range. Idle days between results and round durations are preserved. The first observed result starts a round. After five full calendar days without another result, the round closes on the last activity date. The duration counts both endpoints, including weekends and holidays. A round waiting for its fifth quiet day stays In Progress. The inactivity control accepts 1–10 days. Dates use the browser's time zone and appear as YYYY/MM/DD.

The chart first reads recent runs referenced by the suite's test points, then pages through runs linked to the plan. It uses bounded parallel requests and reuses HTTP connections. The histogram displays results as they arrive, with a provisional summary until the scan finishes. Results are deduplicated by run ID and result ID. Suite membership requires a matching result reference or a matching suite point ID. Either manual or automated runs can qualify, including runs created by the Result Logger. Standalone pipeline runs without a Test Plan link can fall outside this history, as can older results whose suite point was removed and whose result has no suite reference. A result's activity date uses the later of creation or execution completion when available. The tooltip identifies when attribution comes from the last updater, and results with no usable identity appear under **Unknown Logger**. Editing a comment or other metadata does not move the activity date.

Azure DevOps Test Point reads expose current state and the last reset per point. Historical membership and a complete reset timeline are required to establish when a past round reached zero Active points. Until that evidence is available, historical closure uses inactivity and the completion percentage and cumulative curve are unavailable. A run retrieval failure can make result counts and boundaries provisional.

CSV imports accept named Test ID/Result columns or headerless `VSTS24155,Passed,timestamp` rows. The timestamp is optional and is not published.

After **Sync with ADO**, unexecuted outcomes such as `Unspecified`, `Not Executed`, and `Not Run` are shown as **Active**. Passed imports for these points are eligible to log. Completed ADO outcomes remain skipped unless **Allow duplicated logging** is enabled; non-passing imports remain **Need Analysis**. Publishing rechecks the current ADO status.

## Test Planner tester assignment

The planner supports searchable multi-select filters for Product Family, Product Area, and Current Tester, plus multi-select filters for Status and Automation Test Tool. Product Family comes from the ADO Test Case and shows **Unspecified** when empty. Selections combine with OR within a column and AND across columns.

In **Test Results → Test Planner**, load a Test Plan URL and select one or more test-point rows. **Assign Tester** verifies the entered email against the connected Azure DevOps organization and requires successful, unambiguous identity resolution before assignment. The Confirm action updates the native Azure DevOps Test Point tester through the Test Plan/Suite/Test Point APIs; it does not change `System.AssignedTo` on the Test Case work item.

Selections are keyed by Test Point ID, so the same Test Case in multiple suites or configurations remains distinct. The assignment modal reports the selected Test Case count and targeted Test Point count, shows assignment progress, and retains recently verified testers only for the current browser session. Switching organizations or reconnecting a new ADO session invalidates that cache.

Assignment uses the [documented bulk Test Point PATCH](https://learn.microsoft.com/en-us/rest/api/azure/devops/testplan/test-point/update?view=azure-devops-rest-7.1) with an array of `{ "id": testPointId, "tester": { "id": adoIdentityGuid } }`. The Graph descriptor is resolved to an Azure DevOps storage-key GUID during verification; provider `originId`, email, display name and Graph descriptor are not used as the tester ID. PAT permissions are **Graph Read**, **Identity Read**, and **Test Management Read & Write**; Full Access is not required.

Every assignment, including a HTTP 200 PATCH response, requires an independent fresh Test Point GET using the same pagination and tester mapping as Summary. Only actual `tester.id` values establish assignment. Summary, Planner and loaded Charts reconcile those server records collectively; missing tester information is **Unknown / unverified**, not Unassigned. Test Case ownership and execution identities are not Current Tester fallbacks.

Selections of 204, 411 or 798 points start as one bulk PATCH without an arbitrary batch cap. Only an explicit HTTP 413 payload rejection splits the batch. Verification uses an ID filter when the encoded URL fits common proxy limits; larger selections use paginated suite retrieval without a separate reload. Normal assignment requires one PATCH plus one verification GET (additional GETs for pagination). Stale planner values never cause a point to be skipped. Outcomes, configuration and execution history are omitted from the write payload.

The modal reports mutually exclusive Assigned / Already assigned / Failed / Unverified totals and actual elapsed time. It uses indeterminate progress while assigning and verifying, and **Retry unresolved** resubmits only unresolved targets after user action. Ambiguous writes are reconciled, not blindly repeated; rate limiting has bounded retries respecting `Retry-After` (waits over 10 seconds require a later manual retry).

For live validation, record the original tester GUID and outcome for one test point in a test suite. Assign a tester and confirm the new GUID in a fresh ADO read and in Summary, Planner, and Charts. Check that the outcome and configuration are preserved, then reload the suite. Automated tests mock ADO, so they do not establish live persistence or timings.

## Regression Result Tracker

Open **Test Results → Result Tracker**, paste an **Azure DevOps Test Plan URL**, and click **Load Test Suite**, just as in Test Planner. Use a Define, Execute, or Charts URL containing `planId` and `suiteId` from the organization and project connected on Setup. No plan, suite, or cycle combobox is required. The loaded plan/suite and current cycle are shown as read-only metadata. A new suite starts with a locally saved **Regression** cycle; subsequent loads reopen saved information. **Manage cycles** offers buttons for existing cycles and a name field for creating a separate cycle. When several cycles exist and none is already selected, choose explicitly instead of silently merging them. The existing publishing page is now **Result Logger**; its legacy DOM identifiers and API endpoints remain unchanged. Summary, Test Planner, and Charts are retained.

- **Sync from ADO** reads the current test point outcomes for the loaded plan/suite through the Test Plan TestPoint GET API. Choose Round 1, Round 2, or Round 3; Single Run and Manual Run are not sync destinations. **Only populate empty cells** is the default; overwrite must be selected explicitly. Unexecuted, unspecified, and in-progress points are skipped, and unknown outcomes are reported. Successful sync saves an independent local snapshot; subsequent ADO changes and Refresh do not alter it. Syncing Round 3 reveals its column.
- **Import CSV Results** stages multiple files via Browse Files or drag/drop. Each file keeps its own destination and overwrite policy. All five result columns are available; obvious First/Second/Third Round filenames suggest a destination, otherwise Round 1 is the default. Upload and preview do not log. **Log Results** revalidates and saves only the selected file, retains all other files, and keeps the dialog open. Successfully logged files cannot be submitted again; remove and add the file again for an explicit re-import.
- CSV accepts recognized Test Case ID/Result headers (including reversed column order and optional timestamp), or headerless two/three-column records. Numeric and case-insensitive `VSTS` IDs, UTF-8/BOM, quoted fields, blank lines, and Windows/Unix line endings are supported; the first headerless record is retained. Timeout stays distinct. File limits are 10 MiB and 20,000 records. Optional timestamps are retained verbatim without inventing a timezone; ambiguous/invalid formats are reported without rejecting valid outcomes. Timestamp metadata exceeding 2,000 characters is truncated locally with a warning; the original remains available in the staged CSV.
- Preview reports valid, matched, unmatched, invalid, duplicate, conflicting duplicate, configuration-ambiguous, existing-conflict, and eligible counts. Identical records are deduplicated. Conflicting duplicates (including differing timestamp metadata) are excluded; correct and re-import them to resolve. Unknown outcomes and unmatched IDs are excluded, not converted into successes or new suite rows. A CSV ID with multiple test points is ambiguous and never applied to an arbitrary configuration or all configurations.
- A case with several points/configurations has separate, labeled rows, never a merged outcome. ADO synchronization matches exact case/point/configuration keys. CSV uses a unique numeric case ID match against the most recently loaded suite identities, with no per-row ADO requests.
- Choose a status in a result cell to save a local outcome for that test point and stage, including explicit **Not Executed**, **Passed**, **Failed**, **Blocked**, and **Timeout**. Click **Clear local override** to restore the saved snapshot or empty state. Cells without a snapshot/override display **Not Executed** but are genuinely empty; explicitly recorded Not Executed is protected from default overwrites. **Details** remains available only for preserved legacy executions, including local execution selection and read-only attachment/detail retrieval.
- **ID and Title are read-only; Assigned Tester is a toolbar filter, not a table column.** Click Automation Script Name, Comments, Solution, or **Edit** in Defect to edit the row locally. Script-name edits (including an explicit blank) persist across refreshes and are used for filtering, sorting, and exports; **Use ADO script name** restores the imported value after saving. Comments and Solution support multiline text. Defect IDs are validated read-only as Bug/Post Development Bug items in the connected project. Inaccessible IDs are retained with an explicit warning; accessible non-defect items are rejected. None of these edits modify ADO.
- **Show Round 3** is off for new cycles. Its preference is saved locally. Hiding the column suspends its filter and sorting until it is shown again, and preserves its snapshots, overrides, and legacy selections.
- Each header has a sort button and an inline filter. Type directly into text filters or open a result heading dropdown and check one or more statuses. Status choices combine with OR and different columns combine with AND. Selecting all or clearing a selection removes the restriction for that column. **Other outcomes** appears when the column contains legacy statuses. **Clear Filters** resets the table. Sorting cycles ascending → descending → original order and applies before pagination.
- Use the searchable **Assigned Tester** dropdown above the round summary to filter the table and filtered exports by each test point’s current ADO tester. Explicitly unassigned points and points with unavailable tester data appear separately. The dropdown uses the loaded suite data.
- **Outcome counts and the round chart** summarize Passed, Failed, and Timeout for each visible round across all test points/configurations, independent of filters and pagination. The Charts tab also displays Timeout as a distinct outcome.
- Outcome order is **Not Executed, In Progress, Passed, Failed, Blocked, Aborted, Inconclusive, Timeout, Error, Warning, Not Applicable, Paused, Unspecified**, then additional outcomes alphabetically (including unresolved multiple-execution values). Text comparisons are case-insensitive, IDs/defects numeric, and ties retain original order. Empty values come first ascending and last descending.
- Page sizes are 10/20/30/50/100/**All**. Filters survive page changes, size changes, and Refresh. Refresh reloads suite metadata but does not overwrite saved results or investigation information. Cycle changes clear view filters and staged files and invalidate obsolete requests; reconnecting invalidates the ADO cache. Suite/cycle changes and repeated submissions are blocked during persistence.
- **Export** supports Excel/CSV, all rows or all filtered/sorted rows, independent of pagination. All-results exports use original deterministic case/point order. Titles include a separate configuration/point annotation so exported configurations remain distinguishable without adding columns. Hidden Round 3 is excluded. Excel freezes the header and first two columns, enables AutoFilter, wraps text, styles outcomes, and links case IDs and the first defect in each cell (all defect IDs remain textual). CSV includes a UTF-8 BOM, quoted multiline/Unicode text, and all defect IDs. Formula-like text is prefixed with an apostrophe in both formats. Unsupported Excel/XML control characters produce an explicit error with CSV offered as an alternative.

Tracker metadata is stored in **`.runtime/result-tracker.sqlite3`**, not ADO fields or browser storage. It is isolated by organization/project, plan, suite, cycle UUID, and case/point/configuration key. Records contain script-name overrides, comments, solutions, defects, outcome overrides, independent snapshots with source/filename/raw timestamp metadata, legacy execution selections, and visibility. The loaded suite's identity keys are retained for local CSV matching; no credentials or cached ADO work-item content are stored. Back up this database to retain investigation history. SQLite transactions and revision checks prevent two tabs silently overwriting each other. Log and sync revalidate against persisted results and perform one atomic revision-checked save; failures are not reported as success and CSV files remain retryable. This is local single-user persistence, not a shared/team tracker service.

**Legacy compatibility:** Associate ADO Runs and its run-list endpoint are removed. On the first load of an existing cycle, previously associated executions are read once and frozen locally, retaining explicit selections, ambiguous candidates, unknown legacy outcomes, and local overrides/notes. Deprecated run metadata is retained for compatibility but cannot be reassigned. An unavailable run or failed local save aborts migration with an explicit error and leaves the original document intact; reconnect/retry or restore ADO access rather than resetting the database. Later loads do not retrieve historical runs. Existing snapshots for points no longer in the suite remain saved.

The tracker reuses the authenticated ADO client, logger automation-field aliases, Python's standard CSV parser, existing openpyxl dependency, Test Case progress/status styles, and pagination conventions. Supported automation fields are discovered from ADO metadata before batch retrieval, using known alias tails (`AutomationScriptName`, `AutomationScript`, `AutomatedTestName`), including the standard `Microsoft.VSTS.TCM.AutomatedTestName`. No custom fields are assumed or created. Work items are read in batches of at most 200. Normal dataset loading uses TestCase membership, TestPoint, field metadata, and work-item batches; explicit sync needs only paginated TestPoint GETs. CSV preview/log, filters, sorting, and pagination do not fetch ADO data. Continuation tokens and legacy result offsets are followed; read-only transient failures have three bounded attempts. Legacy execution details are retrieved only on demand. Result Logger and shared ADO read/write utilities are unchanged.

Focused checks:

```powershell
.\backend\.venv\Scripts\python.exe -m pytest -q tests\test_regression_tracker.py
node --test tests\test_regression_tracker_frontend.cjs tests\test_result_tracker_workflow.cjs tests\test_result_tracker_grid.cjs
```

Tests use mocked ADO responses, exercise 100/500/1,000/5,000-case datasets, and print measured loading, request counts, local table timings, and export timings. Sanitized generated CSVs cover the 205/207/57-record reference shapes; original automation datasets are not committed. Tests do not establish live ADO latency or permissions. Validate current TestPoint outcomes and read permissions against your organization before relying on live synchronization; no production ADO writes are needed for tracker validation.

Screenshots below use sanitized, mocked ADO data (not production results):

![Result Tracker toolbar and inline filters](docs/images/result-tracker/toolbar.png)
![Sync from ADO dialog](docs/images/result-tracker/sync.png)
![Multi-file CSV import dialog](docs/images/result-tracker/csv-import.png)

## Test Case browser

Connect to ADO on Setup, then open **Work Items → Test Case**. Search is scoped to the connected project and `Test Case` work item type.

- **Exact match**: full ID or full title (ADO title matching is case-insensitive).
- **Flexible match by ID**: starting digits, ignoring spaces. `12 34` finds `1234`, `12345`, `123456`, etc.
- **Flexible match by title**: phrase at the start first, phrase elsewhere second, then words appearing separately in the same order. `HYSYS MCP` ranks `HYSYS MCP cooler`, `Review HYSYS MCP cooler`, then `HYSYS cooler MCP validation`. Results are ranked before display pagination; IDs break ties.

Select one radio button to load a case. Details shows description, preconditions, action/expected steps, planning fields, and classification. Automation shows the fields recorded in the organization's process, with ADO field display names. Accessible shared steps from the connected project appear in place, with numbers such as `2.1`. Unavailable references are identified by ID and can be reviewed through the case's **Open in ADO** link.

Hover over a step or Tab to its copy icon to copy that row as Markdown. **Copy All Steps** opens an editable Markdown table containing the full procedure. **Copy** uses the active draft, including your edits. **Reset** restores the generated text for that version after confirmation.

With Copilot connected in Setup, **AI-modification** uses Copilot Auto. It rewrites the source steps for automation preparation and flags missing acceptance criteria. The original and AI-modified drafts are independently editable. Review the draft against the source before using it. If ADO could not load part of the procedure, the available Markdown can still be copied and AI-modification is disabled. Closing a dialog during a rewrite discards the eventual response. This workflow reads Azure DevOps and keeps drafts in the open dialog.

**History** loads execution results on demand using the Azure DevOps Test Results query API (`7.1-preview.2`), without an application date cutoff. It continues fetching older results in 50-row batches in the background. The table stays usable while results arrive, and the counts identify partial loading. Failed-result filters therefore reach older executions rather than stopping at the first batch. An interrupted load keeps existing rows and offers **Retry loading**; **Refresh history** starts again.

Columns are Test Suite, Test Plan, Result, Logged Date and time, and Tester. Plan/suite names are looked up from their recorded IDs. When the result omits its suite, the browser first tries the full result, then matches its exact execution point to ADO point metadata. It does not guess a historical suite from other current memberships. Where metadata was renamed, the current ADO name is shown. Deleted/unresolvable associations display **Not recorded**; known IDs with inaccessible names display **Name unavailable (ID)** and a warning. Tester is the result's actual `runBy` identity. Logged time uses completion time, then last-updated time, then creation time, displayed in the browser's local timezone. ADO retention and PAT permissions determine which results remain accessible.

All History controls are beneath the table: suite/plan name-or-ID filters, Result (including **Failed**), tester, inclusive local From/To dates, Clear filters, Refresh, and page navigation. Choose **10, 20, or 30** rows per page (default 20), use First/Previous/Next/Last, or enter a page number. Filters combine and apply before display pagination; changing them resets to page one. Matching/loaded counts remain visible during background loading. Animated indeterminate progress bars cover search, detail loading, and History, with a static indicator for reduced-motion preferences.

Click **Logged Date and time** in the History header to open the mini-calendar. The first date click sets the start, the second sets the inclusive end, and a third starts a new range. Earlier second dates are ordered chronologically. Selected endpoints and dates between them are highlighted. Month/year navigation, arrow/Page Up/Page Down keys, Escape, and Clear dates are supported; the calendar stays synchronized with the footer From/To filters.

Search/details need Work Items read access. History also needs Test Management access; the documented preview query endpoint lists the `vso.test_write` scope. A denied or unavailable history endpoint displays an error with retry; it is not presented as an empty history. No ADO work items or results are changed.

Focused checks: `python -m pytest -q tests/test_test_case_browser.py` and `node --test tests/test_test_case_browser_frontend.cjs`. For the browser copy workflow, install Playwright and its Chromium browser, then run `RUN_BROWSER_TESTS=1 node --test tests/test_test_step_copy_frontend.cjs`. API tests use mocked ADO responses; validate the preview history endpoint with a connected organization before relying on its production history.

### Recovering from a Test Case search 405 after an update

An older backend can keep running after a Git update while serving the new frontend files from disk. Its old route table does not include the Test Case search API. This causes `405 Method Not Allowed` (wrapped as a 500 by older backend versions). A browser refresh does not reload Python code.

For the first upgrade from that older launcher, stop the detached backend from the app folder:

```powershell
.\backend\.venv\Scripts\python.exe .\start_app.py --stop
```

Then double-click `launcher/ADOWorkItemLauncher.exe` and reconnect to ADO on Setup. On macOS/Linux, use `backend/.venv/bin/python start_app.py --stop`, then launch normally.

Subsequent launches compare the running backend's startup source fingerprint with the local Python source. A changed, launcher-owned instance is restarted automatically. A legacy instance or one whose PID/instance marker does not match is left running and the launcher logs manual restart instructions. Application responses are not cached, and Test Case request method errors explain the required restart.

### Healthy backend followed by a launcher timeout on Windows

If `backend.log` says `Backend ready` and shows successful health checks, but the launcher times out, the server may be running as a child of the Windows virtual-environment Python redirector. Those processes have different PIDs. Startup therefore matches the source revision and fresh launch marker, then records the actual serving PID reported by health. It does not require that PID to equal the redirector PID. Stop/restart uses the recorded serving PID.

The launcher logs both PIDs and logs revision/launch-marker match results when a healthy server is rejected, so a startup identity failure can be distinguished from a backend that never started.
