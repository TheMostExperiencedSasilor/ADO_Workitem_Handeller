"""Read and normalize suite execution records without treating edits as executions."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import requests


NON_RESULTS = {"", "active", "unspecified", "none", "notexecuted", "notrun", "paused", "inprogress"}


def parse_timestamp(value):
    if not isinstance(value, str):
        return None
    try:
        # Azure DevOps documents these fields as UTC, including values with no suffix.
        timestamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if "T" not in value or timestamp.year < 1900:  # Ignore unset ADO sentinel values.
        return None
    return (timestamp if timestamp.tzinfo else timestamp.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


def reference_id(reference):
    value = reference.get("id") if isinstance(reference, dict) else None
    return str(value) if value else None


def normalize_result(result, run, plan_id, suite_id, points):
    outcome = str(result.get("outcome") or "")
    if outcome.casefold().replace(" ", "") in NON_RESULTS:
        return None, None

    explicit_plan = reference_id(result.get("testPlan"))
    explicit_suite = reference_id(result.get("testSuite"))
    point_id = reference_id(result.get("testPoint"))
    if (explicit_plan and explicit_plan != str(plan_id)) or (explicit_suite and explicit_suite != str(suite_id)):
        return None, None
    if not explicit_suite and point_id not in points:
        return None, "unverifiedMembership"

    # A finished result can be created as a placeholder before execution or
    # published after execution. The later timestamp approximates publication.
    # Last-update time can move on comment and metadata edits and is excluded.
    created = parse_timestamp(result.get("createdDate"))
    completed = parse_timestamp(result.get("completedDate"))
    timestamp = max(filter(None, (created, completed)), default=None)
    result_id = reference_id(result)
    if not result_id or not timestamp:
        return None, "missingRecordData"

    latest = result.get("lastUpdatedBy")
    if not isinstance(latest, dict):
        latest = {}
    identity_id = reference_id(latest)
    descriptor = latest.get("descriptor")
    logger_id = identity_id.casefold() if identity_id else f"descriptor:{descriptor}" if descriptor else None
    name = str(latest.get("displayName") or "").strip()
    logger_source = "unknown"
    if logger_id and name:
        created_with_identity = (
            str(result.get("revision")) == "1" and created == timestamp
            and created == parse_timestamp(result.get("lastUpdatedDate"))
        )
        logger_source = "creation" if created_with_identity else "lastUpdate"
    else:
        logger_id, name = None, "Unknown Logger"

    point = points.get(point_id, {})
    automated = run.get("isAutomated")
    return {
        "runId": reference_id(run), "resultId": result_id,
        "testCaseId": reference_id(result.get("testCase")) or reference_id(point.get("testCaseReference")),
        "testPointId": point_id, "planId": plan_id, "suiteId": suite_id,
        "configurationId": reference_id(result.get("configuration")) or reference_id(point.get("configuration")),
        "loggedAt": timestamp.isoformat(), "loggerId": logger_id,
        "loggerName": name, "loggerSource": logger_source, "outcome": outcome,
        "executionType": ("automated" if automated else "manual") if isinstance(automated, bool) else None,
    }, None


def read_execution_history(client, plan_id, suite_id, start, end):
    points = {
        reference_id(point): point
        for point in client._read_test_plan_pages(f"Plans/{plan_id}/Suites/{suite_id}/TestPoint")
        if reference_id(point)
    }
    runs = list(client.list_test_runs_for_plan(plan_id, start, end))

    def read_results(run):
        try:
            return client.list_test_results(int(run["id"]))
        except (requests.RequestException, ValueError):
            return None

    warnings = {"failedRuns": 0, "unverifiedMembership": 0, "missingRecordData": 0}
    records = {}
    start_iso, end_iso = start.isoformat(), end.isoformat()
    with ThreadPoolExecutor(max_workers=4) as pool:
        for run, results in zip(runs, pool.map(read_results, runs)):
            if results is None:
                warnings["failedRuns"] += 1
                continue
            for result in results:
                record, issue = normalize_result(result, run, plan_id, suite_id, points)
                if issue:
                    warnings[issue] += 1
                if record and start_iso <= record["loggedAt"] <= end_iso:
                    records[(record["runId"], record["resultId"])] = record
    return {
        "records": list(records.values()), "warnings": warnings, "observedAt": end_iso,
        "historicalActiveAvailable": False,
    }
