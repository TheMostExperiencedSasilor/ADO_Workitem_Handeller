"""CSV validation and identity-aware local snapshot updates (no ADO writes)."""
import csv
import io
import re
from collections import Counter, defaultdict
from copy import deepcopy
from datetime import datetime

from services.regression_tracker import OUTCOMES, STAGES, RevisionConflict, outcome, row_key
from services.test_case_browser import positive_id

MAX_CSV_BYTES = 10 * 1024 * 1024
MAX_RECORDS = 20000
HEADERS = {
    "id": {"testcaseid", "testid", "id"},
    "result": {"result", "outcome", "status"},
    "date": {"executiontimestamp", "executiontime", "timestamp", "date", "executed"},
}


def parse_csv(content):
    if not isinstance(content, str) or len(content.encode("utf-8")) > MAX_CSV_BYTES:
        raise ValueError("Provide a UTF-8 CSV file of at most 10 MiB.")
    records = []
    columns = None
    headerless = False
    try:
        reader = csv.reader(io.StringIO(content.lstrip("\ufeff"), newline=""), strict=True, skipinitialspace=True)
        for fields in reader:
            fields = [value.strip() for value in fields]
            if not fields or not any(fields):
                continue
            if columns is None:
                names = [re.sub(r"[^a-z0-9]", "", value.casefold()) for value in fields]
                recognized = {key: [i for i, name in enumerate(names) if name in aliases]
                              for key, aliases in HEADERS.items()}
                if recognized["id"] or recognized["result"]:
                    if len(recognized["id"]) != 1 or len(recognized["result"]) != 1 or len(recognized["date"]) > 1:
                        raise ValueError("CSV header must contain one Test Case ID and one Result column.")
                    columns = {key: positions[0] for key, positions in recognized.items() if positions}
                    continue
                columns = {"id": 0, "result": 1, "date": 2}
                headerless = True
            if len(records) >= MAX_RECORDS:
                raise ValueError("CSV files may contain at most 20,000 data records.")
            raw_id = fields[columns["id"]] if columns["id"] < len(fields) else ""
            raw_result = fields[columns["result"]] if columns["result"] < len(fields) else ""
            date_index = columns.get("date", len(fields))
            timestamp = fields[date_index] if date_index < len(fields) else ""
            record = {"line": reader.line_num, "rawId": raw_id, "id": None, "outcome": None,
                      "rawOutcome": raw_result, "date": timestamp, "issues": [], "timestampWarning": ""}
            identifier = re.sub(r"^vsts", "", raw_id, flags=re.I).strip()
            try:
                record["id"] = positive_id(identifier)
            except ValueError:
                record["issues"].append("Invalid numeric Test Case ID")
            normalized = outcome(raw_result)
            if not raw_result or normalized not in OUTCOMES:
                record["issues"].append("Unknown or missing outcome: " + (raw_result or "(empty)"))
            else:
                record["outcome"] = normalized
            if (len(fields) < 2 or (headerless and len(fields) > 3)
                    or len(raw_id) > 2000 or len(raw_result) > 2000):
                record["issues"].append("Malformed or oversized record")
            if timestamp:
                try:
                    if not re.match(r"^\d{4}-\d{2}-\d{2}(?:T|$)", timestamp):
                        raise ValueError("Ambiguous timestamp")
                    datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
                except ValueError:
                    record["timestampWarning"] = "Timestamp retained verbatim; format is ambiguous or invalid"
                if len(timestamp) > 2000:
                    record["timestampWarning"] = "Timestamp exceeds 2,000 characters; local metadata is truncated, original remains in this CSV"
            records.append(record)
    except csv.Error as error:
        raise ValueError(f"Malformed CSV near line {reader.line_num}: {error}") from error
    if not records:
        raise ValueError("CSV contains no data records.")
    return records


def check_scope(context, data, sync=False):
    if (positive_id(data.get("planId")) != context["planId"]
            or positive_id(data.get("suiteId")) != context["suiteId"]):
        raise ValueError("The selected Test Plan or Test Suite changed. Reload the tracker.")
    destination = data.get("destination")
    if destination not in (STAGES[:3] if sync else STAGES):
        raise ValueError("Select a supported destination result column.")
    if data.get("policy") not in {"empty", "overwrite"}:
        raise ValueError("Select only empty cells or overwrite existing results.")
    if context.get("suiteKeys") is None or not context.get("legacyMigrated"):
        raise ValueError("Load the regression cycle before acquiring results.")
    return destination


def check_revision(context, data):
    if type(data.get("revision")) is not int or data["revision"] != context["revision"]:
        raise RevisionConflict("This tracker changed. Refresh and review conflicts before retrying.")


def saved_outcome(record, stage):
    if stage in record.get("overrides", {}):
        return record["overrides"][stage]
    snapshot = record.get("snapshots", {}).get(stage, {})
    if snapshot.get("outcome"):
        return snapshot["outcome"]
    executions = snapshot.get("executions", [])
    selection = record.get("selections", {}).get(stage)
    chosen = next((item for item in executions if selection and
                   item["runId"] == selection["runId"] and item["resultId"] == selection["resultId"]), None)
    if chosen or len(executions) == 1:
        return (chosen or executions[0])["outcome"]
    return "Unassigned (multiple results)" if executions else None


def validate_records(records, context, destination, policy, sync=False):
    by_case = defaultdict(list)
    suite_keys = set(context["suiteKeys"])
    for key in suite_keys:
        by_case[int(key.split(":")[0])].append(key)
    groups = defaultdict(list)
    for index, record in enumerate(records):
        identity = record.get("key") if sync else record.get("id")
        if identity is not None:
            groups[identity].append(index)
    duplicates, conflicts = set(), set()
    for indexes in groups.values():
        if len(indexes) < 2:
            continue
        signatures = {(records[i].get("outcome"), records[i].get("date", ""),
                       tuple(records[i].get("issues", []))) for i in indexes}
        duplicates.update(indexes)
        if len(signatures) > 1:
            conflicts.update(indexes)
    preview, counts, updates = [], Counter(), []
    counts["records"] = len(records)
    for index, record in enumerate(records):
        item = {**record, "status": "", "key": record.get("key")}
        invalid = bool(record.get("issues"))
        counts["invalid"] += invalid
        counts["valid"] += not invalid
        counts["duplicates"] += index in duplicates
        counts["conflictingDuplicates"] += index in conflicts
        counts["timestampWarnings"] += bool(record.get("timestampWarning"))
        if invalid:
            item["status"] = "Invalid"
        elif index in conflicts:
            item["status"] = "Conflicting duplicate"
        elif sync and record["outcome"] in {"Not Executed", "Unspecified", "In Progress"}:
            item["status"] = "Unexecuted"
            counts["unexecuted"] += 1
        else:
            candidates = ([record["key"]] if record.get("key") in suite_keys else []) if sync else by_case[record["id"]]
            if not candidates:
                item["status"] = "Unmatched"
                counts["unmatched"] += 1
            elif len(candidates) != 1:
                item["status"] = "Ambiguous configuration"
                counts["ambiguous"] += 1
            else:
                item["key"] = candidates[0]
                counts["matched"] += 1
                current = saved_outcome(context["records"].get(item["key"], {}), destination)
                if current is not None:
                    counts["existingConflicts"] += 1
                if index in duplicates and index != groups[record.get("key") if sync else record["id"]][0]:
                    item["status"] = "Duplicate"
                elif current is not None and policy == "empty":
                    item["status"] = "Existing result conflict"
                    counts["preserved"] += 1
                else:
                    item["status"] = "Matched"
                    updates.append(item)
        preview.append(item)
    counts["eligible"] = len(updates)
    counts["unknown"] = sum(any("outcome" in issue for issue in item.get("issues", [])) for item in records)
    return {"preview": preview, "summary": dict(counts)}, updates


def point_records(points):
    records = []
    for point in points:
        case_id = positive_id((point.get("testCaseReference") or {}).get("id"))
        point_id = positive_id(point.get("id"))
        configuration = point.get("configuration") or {}
        config_id = positive_id(configuration["id"]) if configuration.get("id") else 0
        value = outcome((point.get("results") or {}).get("outcome"))
        records.append({"id": case_id, "key": row_key(case_id, point_id, config_id),
                        "outcome": value, "date": "", "issues": [] if value in OUTCOMES else
                        ["Unknown outcome: " + value]})
    return records


def apply_updates(context, updates, destination, source, filename=""):
    document = deepcopy(context)
    for update in updates:
        record = document["records"].setdefault(update["key"], {})
        record.setdefault("overrides", {}).pop(destination, None)
        record.setdefault("selections", {}).pop(destination, None)
        record.setdefault("snapshots", {})[destination] = {
            "source": source, "outcome": update["outcome"], "date": update.get("date", "")[:2000], "file": filename,
        }
    if destination == "round3" and updates:
        document["showRound3"] = True
    return document
