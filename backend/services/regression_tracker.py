"""Read-only suite data, regression snapshots, and local persistence."""
import json
import re
import sqlite3
import time
import uuid
from collections import defaultdict
from pathlib import Path
from urllib.parse import unquote

import requests

from services.ado_client import test_point_tester
from services.test_assignment_workbook import AUTOMATION_SCRIPT_ALIASES, _field_value, _normalize
from services.test_case_browser import positive_id, display_value

STAGES = ("round1", "round2", "round3", "single", "manual")
STAGE_LABELS = dict(zip(STAGES, ("Round 1", "Round 2", "Round 3", "Single Run", "Manual Run")))
OUTCOMES = ("Not Executed", "In Progress", "Passed", "Failed", "Blocked",
            "Aborted", "Inconclusive", "Timeout", "Error", "Warning", "Not Applicable",
            "Paused", "Unspecified")
ROOT = Path(__file__).resolve().parents[2]


def outcome(value):
    text = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", str(value or "")).replace("_", " ").strip()
    compact = re.sub(r"\s+", "", text).casefold()
    if compact in {"", "none", "notrun", "notexecuted"}:
        return "Not Executed"
    if compact in {"inprogress", "running"}:
        return "In Progress"
    return next((name for name in OUTCOMES if name.replace(" ", "").casefold() == compact), text)


def execution_outcome(result):
    value = outcome(result.get("outcome"))
    if value == "Not Executed" and str(result.get("state") or "").replace(" ", "").casefold() == "inprogress":
        return "In Progress"
    return value


def row_key(case_id, point_id=0, configuration_id=0):
    return f"{case_id}:{point_id}:{configuration_id}"


class TrackerReader:
    """Bounded retries for idempotent reads; never follow ADO-supplied URLs."""

    def __init__(self, client):
        self.client = client

    def get(self, path, params=None):
        for attempt in range(3):
            try:
                response = requests.get(
                    f"{self.client.base_url}/_apis/{path}", headers=self.client.headers,
                    params={"api-version": self.client.config.ado_api_version, **(params or {})},
                    timeout=30, allow_redirects=False,
                )
            except (requests.Timeout, requests.ConnectionError):
                if attempt == 2:
                    raise
                time.sleep(2 ** attempt)
                continue
            if response.status_code in {429, 502, 503, 504} and attempt < 2:
                retry = response.headers.get("Retry-After", "")
                time.sleep(min(10, int(retry)) if retry.isdigit() else 2 ** attempt)
                continue
            response.raise_for_status()
            data = response.json()
            if response.status_code != 200 or not isinstance(data, dict):
                raise ValueError("Invalid Azure DevOps tracker response.")
            return data, response.headers.get("x-ms-continuationtoken")

    def pages(self, path, params=None, skip=False):
        values, seen, offset = [], set(), 0
        used_tokens = False
        options = dict(params or {})
        while True:
            if skip:
                options.update({"$skip": offset, "$top": 1000})
            data, token = self.get(path, options)
            page = data.get("value")
            if not isinstance(page, list) or any(not isinstance(item, dict) for item in page):
                raise ValueError("Invalid Azure DevOps tracker list.")
            values.extend(page)
            if token:
                used_tokens = True
                if token in seen:
                    raise ValueError("Azure DevOps pagination did not advance.")
                seen.add(token)
                options["continuationToken"] = token
            elif skip and not used_tokens and len(page) == 1000:
                marker = tuple(str(item.get("id")) for item in page)
                if marker in seen:
                    raise ValueError("Azure DevOps pagination did not advance.")
                seen.add(marker)
                options.pop("continuationToken", None)
                offset += len(page)
            else:
                return values

    def plans(self):
        return self.pages("testplan/plans")

    def suites(self, plan_id):
        return self.pages(f"testplan/Plans/{plan_id}/suites", {"isRecursive": "false"})

    def run(self, run_id, plan_id):
        data, _ = self.get(f"test/runs/{run_id}")
        if str((data.get("plan") or {}).get("id")) != str(plan_id):
            raise ValueError("Legacy run does not record the selected Test Plan. Migration stopped; the original tracker remains unchanged.")
        return data

    def points(self, plan_id, suite_id):
        return self.pages(f"testplan/Plans/{plan_id}/Suites/{suite_id}/TestPoint")

    def cases(self, plan_id, suite_id):
        path = f"testplan/Plans/{plan_id}/Suites/{suite_id}"
        memberships = self.pages(f"{path}/TestCase")
        points = self.pages(f"{path}/TestPoint")
        ids = sorted({positive_id((item.get("workItem") or {}).get("id")) for item in memberships}
                     | {positive_id((item.get("testCaseReference") or {}).get("id")) for item in points})
        if not ids:
            return [], []
        # Discover supported names before requesting custom fields. This matches
        # the logger's aliases, without inventing organization-specific fields.
        definitions = self.pages("wit/fields")
        aliases = {_normalize(value) for value in AUTOMATION_SCRIPT_ALIASES}
        script_fields = [item["referenceName"] for item in definitions
                         if _normalize(item["referenceName"].rsplit(".", 1)[-1]) in aliases]
        fields = ["System.Id", "System.Title", "System.WorkItemType", "System.TeamProject", *script_fields]
        items = {}
        for start in range(0, len(ids), 200):
            data, _ = self.get("wit/workitems", {"ids": ",".join(map(str, ids[start:start + 200])),
                                                "fields": ",".join(fields)})
            if not isinstance(data.get("value"), list):
                raise ValueError("Invalid Azure DevOps work items.")
            items.update({positive_id(item["id"]): item.get("fields") or {} for item in data["value"]})
        by_case = defaultdict(list)
        unique_points = {}
        for point in points:
            point_id = positive_id(point.get("id"))
            case_id = positive_id((point.get("testCaseReference") or {}).get("id"))
            configuration = point.get("configuration") or {}
            config_id = positive_id(configuration["id"]) if configuration.get("id") else 0
            identity = (case_id, config_id)
            if point_id in unique_points:
                if unique_points[point_id] != identity:
                    raise ValueError("Azure DevOps returned conflicting test point identities.")
                continue
            unique_points[point_id] = identity
            by_case[case_id].append({"testPointId": point_id, "configurationId": config_id,
                                   "configuration": str(configuration.get("name") or config_id or "Not recorded"),
                                   **test_point_tester(point)})
        rows, warnings = [], []
        for case_id in ids:
            item = items.get(case_id)
            if (not item or item.get("System.WorkItemType") != "Test Case"
                    or item.get("System.TeamProject", "").casefold() != unquote(self.client.config.ado_project).casefold()):
                raise ValueError("A suite test case is inaccessible or outside the connected project.")
            for point in sorted(by_case[case_id], key=lambda p: p["testPointId"]) or [
                    {"testPointId": 0, "configurationId": 0, "configuration": "No test point"}]:
                rows.append({"key": row_key(case_id, point["testPointId"], point["configurationId"]),
                             "id": case_id, "title": str(item.get("System.Title") or ""),
                             "script": _field_value(item, AUTOMATION_SCRIPT_ALIASES), **point, "executions": {}})
            if len(by_case[case_id]) > 1:
                warnings.append(f"Test case {case_id} has multiple test points; configurations are shown separately.")
        return rows, warnings

    @staticmethod
    def _execution_indexes(rows):
        by_case, by_point = defaultdict(list), {}
        for row in rows:
            by_case[row["id"]].append(row)
            if row["testPointId"]:
                by_point[row["testPointId"]] = row
        return by_case, by_point

    @staticmethod
    def _map_run_results(by_case, by_point, plan_id, suite_id, stage, run_id, results):
        seen_results = set()
        unmatched = 0
        for result in results:
            result_id = positive_id(result.get("id"))
            if result_id in seen_results:
                continue
            seen_results.add(result_id)
            case_id = (result.get("testCase") or {}).get("id")
            candidates = by_case.get(int(case_id), []) if str(case_id).isdigit() else []
            point_id = (result.get("testPoint") or {}).get("id")
            config_id = (result.get("configuration") or {}).get("id")
            result_plan = (result.get("testPlan") or {}).get("id")
            result_suite = (result.get("testSuite") or {}).get("id")
            if ((result_plan and str(result_plan) != str(plan_id))
                    or (result_suite and str(result_suite) != str(suite_id))):
                candidates = []
            elif point_id:
                row = by_point.get(int(point_id)) if str(point_id).isdigit() else None
                candidates = [row] if row and row in candidates else []
            if config_id:
                candidates = [row for row in candidates if str(row["configurationId"]) == str(config_id)]
            if len(candidates) != 1:
                unmatched += 1
                continue
            row = candidates[0]
            row["executions"].setdefault(stage, []).append({
                "runId": run_id, "resultId": result_id, "outcome": execution_outcome(result),
                "date": result.get("completedDate") or result.get("lastUpdatedDate") or "",
                "tester": display_value(result.get("runBy")), "configuration": row["configuration"],
            })
        return unmatched

    def _run_data(self, rows, warnings, context, run_ids):
        by_case, by_point = self._execution_indexes(rows)
        run_results = {}
        for stage, run_id in run_ids.items():
            if run_id is None:
                continue
            if run_id not in run_results:
                self.run(run_id, context["planId"])
                run_results[run_id] = self.pages(f"test/Runs/{run_id}/results", skip=True)
            unmatched = self._map_run_results(
                by_case, by_point, context["planId"], context["suiteId"],
                stage, run_id, run_results[run_id],
            )
            if not run_results[run_id]:
                warnings.append(f"{STAGE_LABELS[stage]} (run {run_id}): no execution results are available.")
            if unmatched:
                warnings.append(f"{STAGE_LABELS[stage]} (run {run_id}): {unmatched} execution(s) could not be mapped uniquely to this suite. They remain unassigned.")
        return {"rows": rows, "warnings": warnings}

    def dataset(self, context):
        rows, warnings = self.cases(context["planId"], context["suiteId"])
        return {"rows": rows, "warnings": warnings, "baseUrl": self.client.base_url}

    def migrate(self, context, rows, warnings):
        """Freeze legacy executions once; failure leaves the original document intact."""
        if context.get("legacyMigrated"):
            return
        self._run_data(rows, warnings, context, context["roundRuns"])
        for row in rows:
            if not row["executions"]:
                continue
            record = context["records"].setdefault(row["key"], {})
            snapshots = record.setdefault("snapshots", {})
            for stage, executions in row["executions"].items():
                snapshots.setdefault(stage, {"source": "Legacy ADO", "outcome": "",
                                              "date": "", "executions": executions})
        context["legacyMigrated"] = True
        context["migrationWarnings"] = list(warnings)

    def defects(self, ids):
        if not ids:
            return []
        data, _ = self.get("wit/workitems", {"ids": ",".join(map(str, ids)), "errorPolicy": "Omit",
                                            "fields": "System.Id,System.Title,System.WorkItemType,System.TeamProject"})
        values = data.get("value")
        if not isinstance(values, list):
            raise ValueError("Azure DevOps returned invalid defect validation data.")
        found = {positive_id(item["id"]): item["fields"] for item in values}
        project = unquote(self.client.config.ado_project).casefold()
        return [{"id": item_id, "accessible": item_id in found,
                 "valid": (found.get(item_id, {}).get("System.WorkItemType") in {"Bug", "Post Development Bug"}
                           and found.get(item_id, {}).get("System.TeamProject", "").casefold() == project),
                 "title": found.get(item_id, {}).get("System.Title", "")} for item_id in ids]

    def detail(self, run_id, result_id):
        data, _ = self.get(f"test/Runs/{run_id}/results/{result_id}")
        attachments = self.pages(f"test/Runs/{run_id}/results/{result_id}/attachments")
        return {"runId": run_id, "resultId": result_id, "outcome": execution_outcome(data),
                "date": data.get("completedDate") or data.get("lastUpdatedDate") or "",
                "tester": display_value(data.get("runBy")), "configuration": display_value(data.get("configuration")),
                "errorMessage": str(data.get("errorMessage") or ""), "stackTrace": str(data.get("stackTrace") or ""),
                "attachments": [{"id": item.get("id"), "name": item.get("fileName") or "Attachment"} for item in attachments],
                "url": f"{self.client.base_url}/_testManagement/runs?runId={run_id}&resultId={result_id}&_a=resultSummary"}


class PersistenceError(Exception):
    pass


class RevisionConflict(Exception):
    pass


def validated_document(payload):
    if not isinstance(payload, dict):
        raise ValueError("Tracker changes must be a JSON object.")
    name = payload.get("name")
    if not isinstance(name, str) or not name.strip() or len(name) > 120:
        raise ValueError("Regression cycle name must contain 1-120 characters.")
    runs = payload.get("roundRuns", {})
    if not isinstance(runs, dict) or set(runs) - set(STAGES):
        raise ValueError("Invalid execution round associations.")
    runs = {stage: positive_id(runs[stage]) if runs.get(stage) is not None else None for stage in STAGES}
    show = payload.get("showRound3", False)
    if type(show) is not bool:
        raise ValueError("Show Round 3 must be true or false.")
    records = payload.get("records", {})
    if not isinstance(records, dict) or len(records) > 20000:
        raise ValueError("Invalid tracker records.")
    clean = {}
    for key, record in records.items():
        if not valid_row_key(key) or not isinstance(record, dict):
            raise ValueError("Invalid test case/point/configuration identity.")
        texts = {}
        for field in ("comments", "solution"):
            value = record.get(field, "")
            if not isinstance(value, str) or len(value) > 30000:
                raise ValueError("Comments and Solution must be text of at most 30,000 characters.")
            texts[field] = value
        script_override = record.get("scriptOverride")
        if script_override is not None and (not isinstance(script_override, str) or len(script_override) > 30000):
            raise ValueError("Automation Script Name must be text of at most 30,000 characters.")
        defects = record.get("defects", [])
        if not isinstance(defects, list) or len(defects) > 50:
            raise ValueError("Provide at most 50 defect IDs.")
        defects = list(dict.fromkeys(positive_id(value) for value in defects))
        overrides = record.get("overrides", {})
        selections = record.get("selections", {})
        if (not isinstance(overrides, dict) or set(overrides) - set(STAGES)
                or any(value not in OUTCOMES for value in overrides.values())):
            raise ValueError("Invalid local execution outcome.")
        if not isinstance(selections, dict) or set(selections) - set(STAGES):
            raise ValueError("Invalid explicit execution selection.")
        clean_selections = {}
        for stage, value in selections.items():
            if not isinstance(value, dict):
                raise ValueError("Invalid execution selection.")
            clean_selections[stage] = {"runId": positive_id(value.get("runId")),
                                       "resultId": positive_id(value.get("resultId"))}
        clean[key] = {**texts, "scriptOverride": script_override, "defects": defects,
                      "overrides": overrides, "selections": clean_selections,
                      "snapshots": validated_snapshots(record.get("snapshots", {}))}
    suite_keys = payload.get("suiteKeys")
    if suite_keys is not None and (not isinstance(suite_keys, list) or len(suite_keys) > 20000
                                  or any(not valid_row_key(key) for key in suite_keys)):
        raise ValueError("Invalid loaded suite identities.")
    migrated = payload.get("legacyMigrated", False)
    warnings = payload.get("migrationWarnings", [])
    if type(migrated) is not bool or not isinstance(warnings, list) or any(
            not isinstance(value, str) or len(value) > 30000 for value in warnings):
        raise ValueError("Invalid legacy migration information.")
    return {"name": name.strip(), "roundRuns": runs, "showRound3": show, "records": clean,
            "suiteKeys": suite_keys, "legacyMigrated": migrated, "migrationWarnings": warnings}


def valid_row_key(key):
    return (isinstance(key, str) and bool(re.fullmatch(r"[1-9][0-9]{0,9}:[0-9]{1,10}:[0-9]{1,10}", key))
            and all(int(part) <= 2147483647 for part in key.split(":")))


def validated_snapshots(value):
    if not isinstance(value, dict) or set(value) - set(STAGES):
        raise ValueError("Invalid regression snapshots.")
    clean = {}
    for stage, snapshot in value.items():
        if not isinstance(snapshot, dict) or snapshot.get("source") not in {"ADO", "CSV", "Legacy ADO"}:
            raise ValueError("Invalid snapshot source.")
        texts = {}
        for field in ("outcome", "date", "file"):
            text = snapshot.get(field, "")
            if not isinstance(text, str) or len(text) > 2000:
                raise ValueError("Invalid snapshot metadata.")
            texts[field] = text
        if texts["outcome"] and texts["outcome"] not in OUTCOMES:
            raise ValueError("Invalid snapshot outcome.")
        executions = snapshot.get("executions", [])
        if not isinstance(executions, list) or len(executions) > 20000:
            raise ValueError("Invalid legacy executions.")
        clean_executions = []
        for execution in executions:
            if not isinstance(execution, dict):
                raise ValueError("Invalid legacy execution.")
            item = {field: positive_id(execution.get(field)) for field in ("runId", "resultId")}
            for field in ("outcome", "date", "tester", "configuration"):
                text = execution.get(field, "")
                if not isinstance(text, str) or len(text) > 2000:
                    raise ValueError("Invalid legacy execution metadata.")
                item[field] = text
            clean_executions.append(item)
        clean[stage] = {"source": snapshot["source"], **texts, "executions": clean_executions}
    return clean


class TrackerStore:
    """SQLite transactions and revisions prevent lost updates across browser tabs."""

    def __init__(self, path=None):
        self.path = Path(path) if path else ROOT / ".runtime" / "result-tracker.sqlite3"

    def connection(self):
        db = None
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            db = sqlite3.connect(self.path, timeout=10)
            db.row_factory = sqlite3.Row
            db.execute("""CREATE TABLE IF NOT EXISTS contexts (
                id TEXT PRIMARY KEY, scope TEXT NOT NULL, plan INTEGER NOT NULL,
                suite INTEGER NOT NULL, revision INTEGER NOT NULL, document TEXT NOT NULL)""")
            return db
        except (OSError, sqlite3.Error) as error:
            if db is not None:
                db.close()
            raise PersistenceError("Local tracker storage is unavailable. No tracker changes were saved.") from error

    def execute(self, callback):
        db = self.connection()
        try:
            with db:
                return callback(db)
        except sqlite3.Error as error:
            raise PersistenceError("Local tracker persistence failed. No tracker changes were saved.") from error
        finally:
            db.close()

    @staticmethod
    def decode(row):
        if row is None:
            raise LookupError("Regression context not found in the connected project.")
        try:
            return {"id": row["id"], "planId": row["plan"], "suiteId": row["suite"],
                    "revision": row["revision"], **json.loads(row["document"])}
        except (json.JSONDecodeError, TypeError) as error:
            raise PersistenceError("Saved tracker data is invalid; restore the local tracker database from backup.") from error

    def list(self, scope, plan_id, suite_id):
        return self.execute(lambda db: [self.decode(row) for row in db.execute(
            "SELECT * FROM contexts WHERE scope=? AND plan=? AND suite=? ORDER BY rowid",
            (scope, plan_id, suite_id))])

    def ensure_contexts(self, scope, plan_id, suite_id):
        def resolve(db):
            db.execute("BEGIN IMMEDIATE")
            rows = db.execute("SELECT * FROM contexts WHERE scope=? AND plan=? AND suite=? ORDER BY rowid",
                              (scope, plan_id, suite_id)).fetchall()
            if rows:
                return [self.decode(row) for row in rows]
            context_id = uuid.uuid4().hex
            document = validated_document({"name": "Regression"})
            db.execute("INSERT INTO contexts VALUES (?,?,?,?,?,?)",
                       (context_id, scope, plan_id, suite_id, 1, json.dumps(document)))
            return [self.decode(db.execute("SELECT * FROM contexts WHERE id=?", (context_id,)).fetchone())]
        return self.execute(resolve)

    def get(self, scope, context_id):
        return self.execute(lambda db: self.decode(db.execute(
            "SELECT * FROM contexts WHERE scope=? AND id=?", (scope, context_id)).fetchone()))

    def create(self, scope, plan_id, suite_id, name):
        document = validated_document({"name": name})
        context_id = uuid.uuid4().hex
        self.execute(lambda db: db.execute("INSERT INTO contexts VALUES (?,?,?,?,?,?)",
                     (context_id, scope, plan_id, suite_id, 1, json.dumps(document, ensure_ascii=False))))
        return self.get(scope, context_id)

    def save(self, scope, context_id, revision, document):
        if type(revision) is not int or revision < 1:
            raise ValueError("A saved tracker revision is required.")
        document = validated_document(document)

        def update(db):
            cursor = db.execute("UPDATE contexts SET document=?, revision=revision+1 WHERE scope=? AND id=? AND revision=?",
                                (json.dumps(document, ensure_ascii=False), scope, context_id, revision))
            if cursor.rowcount != 1:
                raise RevisionConflict("This tracker changed in another tab. Reload the cycle before saving; your draft has not been saved.")
            return self.decode(db.execute("SELECT * FROM contexts WHERE scope=? AND id=?",
                                         (scope, context_id)).fetchone())
        return self.execute(update)


def project_scope(client):
    return json.dumps([client.config.ado_organization.casefold(), unquote(client.config.ado_project).casefold()])
