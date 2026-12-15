"""Read and normalize suite execution records without treating edits as executions."""
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import ExitStack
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


def iter_execution_history(client, plan_id, suite_id, start, end, *, preview=True):
    points = {
        reference_id(point): point
        for point in client._read_test_plan_pages(f"Plans/{plan_id}/Suites/{suite_id}/TestPoint")
        if reference_id(point)
    }
    latest_runs = set()
    for point in points.values():
        run_id = (point.get("results") or {}).get("lastTestRunId")
        if str(run_id).isdigit() and int(run_id) > 0:
            latest_runs.add(int(run_id))

    warnings = {"failedRuns": 0, "unverifiedMembership": 0, "missingRecordData": 0}
    observed_at = end.isoformat()
    preview_results = {}
    emitted = set()
    workers = 6

    def read_results(run, session):
        run_id = int(run["id"])
        if run_id in preview_results:
            return preview_results.pop(run_id)
        try:
            return client.list_test_results(run_id, session=session)
        except (requests.RequestException, ValueError):
            return None

    def scan(runs, pool, *, preview=False):
        candidates = [
            run for run in runs
            if reference_id(run.get("plan")) in (None, str(plan_id))
        ]
        for index in range(0, len(candidates), workers):
            pending = {
                pool.submit(read_results, run, session): run
                for run, session in zip(candidates[index:index + workers], sessions)
            }
            for future in as_completed(pending):
                run = pending[future]
                results = future.result()
                if results is None:
                    # Runs hinted by points get another chance when the plan lists them.
                    if not preview:
                        warnings["failedRuns"] += 1
                    continue
                if preview:
                    preview_results[int(run["id"])] = results
                records = {}
                for result in results:
                    if (preview and reference_id(result.get("testPoint")) not in points
                            and reference_id(result.get("testPlan")) != str(plan_id)):
                        continue
                    record, issue = normalize_result(result, run, plan_id, suite_id, points)
                    if issue and not preview:
                        warnings[issue] += 1
                    if record and start <= parse_timestamp(record["loggedAt"]) <= end:
                        key = (record["runId"], record["resultId"])
                        if key not in emitted:
                            emitted.add(key)
                            records[key] = record
                if records:
                    yield {"records": list(records.values()), "observedAt": observed_at}

    with ExitStack() as stack:
        sessions = [stack.enter_context(requests.Session()) for _ in range(workers)]
        listing_session = stack.enter_context(requests.Session())
        pool = stack.enter_context(ThreadPoolExecutor(max_workers=workers))
        # Seed the histogram with runs already known to contain points of this suite.
        if preview:
            recent = sorted(latest_runs, reverse=True)[:workers]
            yield from scan([{"id": run_id} for run_id in recent], pool, preview=True)
        for runs in client.iter_test_run_pages(plan_id, session=listing_session):
            yield from scan(runs, pool)
    yield {"records": [], "warnings": warnings, "observedAt": observed_at,
           "historicalActiveAvailable": False, "complete": True}


def read_execution_history(client, plan_id, suite_id, start, end):
    records = []
    for batch in iter_execution_history(client, plan_id, suite_id, start, end, preview=False):
        records.extend(batch["records"])
    return {**batch, "records": records}
