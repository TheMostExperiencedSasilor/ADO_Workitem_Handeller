# Architecture

## Overview

The app has two clear layers:

- Frontend: plain HTML, CSS, and JavaScript.
- Backend: Python Flask API.

The frontend never talks directly to Azure DevOps or the AI provider. It only calls local backend endpoints.

## Request Flow

```text
Browser UI
  -> Flask API
    -> backend/.env for local setup values
    -> Azure DevOps REST API
    -> GitHub Copilot SDK runtime -> Copilot service
```

## Backend Modules

- `app.py`: Flask app factory, route registration, frontend hosting.
- `config.py`: environment variable loading and validation.
- `services/ado_client.py`: Azure DevOps REST API reads, test run updates, and connection checks.
- `services/ai_client.py`: isolated Copilot SDK runtimes for model discovery and chat.
- `services/ai_session.py`: process-memory Copilot connection and credential.
- `routes/setup_routes.py`: local setup status, `.env` writing, and ADO connection status endpoints.
- `routes/work_item_routes.py`: work item read endpoint used by Test Planner.
- `routes/chat_routes.py`: floating chatbox endpoint.
- `services/regression_tracker.py`: read-only ADO tracker retrieval, supported automation-field discovery, configuration-aware execution mapping, and transactional SQLite persistence.
- `services/regression_tracker_export.py`: formula-safe BOM CSV and styled/frozen/filterable Excel exports using the existing openpyxl dependency.
- `routes/regression_tracker_routes.py`: scoped tracker API; local writes never call ADO publishing APIs.
- `frontend/regression-tracker-model.js`: shared normalization → filtering → stable sorting → pagination pipeline; export branches before pagination.
- `frontend/regression-tracker.js` / `.css`: regression-cycle controls, header filters/sorts, investigation/execution dialogs, and scrollable frozen-column table.

### Result Logger compatibility and tracker identity

The existing staging/publishing workflow remains in `test-assignment-workbook.js` under **Result Logger**, with legacy `testResultsTrackerTab`/`testResultsTrackerPanel` identifiers and existing Test Plan API paths. The new **Result Tracker** uses separate `regressionTrackerTab`/`regressionTrackerPanel` identifiers and `/api/result-tracker` paths. Summary and Planner workflows are unchanged; Charts also distinguishes Timeout.

SQLite metadata lives in `.runtime/result-tracker.sqlite3` (gitignored). The scope is organization/project, then plan/suite/cycle UUID. Per-row keys contain case, point, and configuration IDs. The ADO dataset is not persisted and never contains locally entered overrides. Local records and unsaved dialog/run-association drafts remain distinct. Every update requires the current revision; a stale update returns 409 rather than overwriting another browser tab. Connections and cycle selections invalidate request generations and ADO cache. Refresh retains local records and view filters; changing cycles clears view filters.

The tracker loads its scope from a Test Plan URL using the shared URL parser, not plan/suite/cycle comboboxes. `/load-suite` validates the configured ADO suite before resolving saved cycles. A transaction creates one default local cycle only if none exists. Saved cycles are reused; multiple cycles require explicit button selection in the cycle-management dialog. Requests use the configured authenticated ADO host, never the pasted URL as a request destination.

Run associations are explicit. ADO imports require the selected plan and match exact point/case/configuration where recorded; fallback case/configuration matching must be unique. Distinct points are separate labeled rows. Multiple executions stay unresolved until explicitly selected. A local override takes precedence without removing imported executions or writing back to ADO.

The run picker lists plan runs newest first. Saving explicit stage associations validates each changed run ID once and updates the cycle with revision checking. Refresh reads one saved cycle snapshot and returns it with the ADO results mapped to that snapshot. Per-round Passed/Failed/Timeout counts and bars are derived from those normalized rows, including local overrides.

## API Endpoints

- `GET /api/health`
- `GET /api/setup/status`
- `GET /api/setup/ado-connection`
- `POST /api/setup`
- `POST /api/work-items/read`
- `GET /api/chat/status`
- `POST /api/chat/connect`
- `POST /api/chat/disconnect`
- `POST /api/chat`
- `GET /api/result-tracker/plans`
- `POST /api/result-tracker/load-suite` (Test Plan URL; resolved suite metadata and saved cycles)
- `GET /api/result-tracker/plans/<planId>/suites`
- `GET /api/result-tracker/contexts?planId=<id>&suiteId=<id>`
- `POST /api/result-tracker/contexts`
- `GET /api/result-tracker/contexts/<cycleId>`
- `PUT /api/result-tracker/contexts/<cycleId>` (local metadata, revision required)
- `GET /api/result-tracker/contexts/<cycleId>/data` (ADO rows and the cycle revision used to map them)
- `GET /api/result-tracker/contexts/<cycleId>/runs` (candidate ADO runs for explicit stage associations)
- `GET /api/result-tracker/contexts/<cycleId>/executions/<runId>/<resultId>`
- `POST /api/result-tracker/defects/validate` (ADO reads only)
- `POST /api/result-tracker/export` (loaded data only; no ADO requests)

## Work Item Types

The Work Items section currently contains informational page shells for several work item types. Test Planner continues to read test case titles by ID through the shared work-item read endpoint.
