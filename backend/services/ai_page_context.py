"""Project browser snapshots onto the fields allowed in a Copilot prompt."""

from datetime import datetime, timezone

SCHEMA_VERSION = 1
MAX_SELECTED_IDS = 25
MAX_FILTER_VALUES = 12
MAX_STEPS = 20
DATA_STATES = {"unloaded", "loading", "loaded", "error", "awaitingCycle"}
STATISTICS = (
    "totalTestCases", "filteredTestCases", "selectedTestCases", "visibleTestCases",
    "totalTestPoints", "filteredTestPoints", "selectedTestPoints", "visibleTestPoints",
    "selectedMatchingTestCases", "selectedMatchingTestPoints", "passed", "active", "failed",
)
FILTERS = (
    "id", "title", "status", "productFamily", "productArea", "tester", "automationTestTool",
    "script", "round1", "round2", "round3", "single", "manual", "comments", "solution", "defects",
)
STAGES = ("round1", "round2", "round3", "single", "manual")


def _object(value):
    return value if isinstance(value, dict) else {}


def _project(value, *, texts=(), counts=(), text_limit=160):
    source = _object(value)
    result = {key: source[key][:text_limit] for key in texts if isinstance(source.get(key), str)}
    result.update({key: source[key] for key in counts if type(source.get(key)) is int
                   and 0 <= source[key] <= 9_007_199_254_740_991})
    return result


def _limited_list(source, field, limit, include):
    values = source.get(field, [])
    if not isinstance(values, list):
        return {}
    included = [entry for value in values[:limit] if (entry := include(value)) is not None]
    count = source.get(field + "Total")
    if type(count) is not int or not len(values) <= count <= 9_007_199_254_740_991:
        count = len(values)
    return {field: included, field + "Included": len(included),
            field + "Total": count, field + "Truncated": count > len(included)}


def _filter(value):
    source = _object(value)
    result = _project(source, texts=("text", "mode"), text_limit=120)
    if "values" in source:
        result.update(_limited_list(source, "values", MAX_FILTER_VALUES,
                                    lambda item: item[:120] if isinstance(item, str) else None))
    return result


def read_page_context(value, session_generation):
    if value is None:
        return None
    if not isinstance(value, dict) or type(value.get("schemaVersion")) is not int or value["schemaVersion"] != SCHEMA_VERSION:
        raise ValueError("The application context format is unsupported. Reload the page and try again.")
    page = _project(value.get("currentPage"), texts=("section", "tab", "view"))
    snapshot = {
        "schemaVersion": SCHEMA_VERSION,
        "currentPage": page,
        "contextTimestamp": datetime.now(timezone.utc).isoformat(),
    }
    state = value.get("dataState")
    scoped_data = value.get("adoSessionGeneration")
    if scoped_data is not None and (type(scoped_data) is not int or scoped_data != session_generation):
        snapshot["dataState"] = "unloaded"
        return snapshot
    if isinstance(state, str) and state in DATA_STATES:
        snapshot["dataState"] = state
        if state in {"unloaded", "loading", "error"}:
            return snapshot

    for key in ("testPlan", "testSuite", "regressionCycle"):
        detail = _project(value.get(key), texts=("name",), counts=("id",))
        if detail:
            snapshot[key] = detail
    for key, options in (
        ("statistics", {"counts": STATISTICS, "texts": ("outcomeScope", "selectionUnit")}),
        ("pagination", {"counts": ("currentPage", "pageSize", "totalPages")}),
        ("sorting", {"texts": ("key", "direction")}),
        ("playlist", {"texts": ("framework", "status")}),
    ):
        detail = _project(value.get(key), **options)
        if detail:
            snapshot[key] = detail

    source_filters = _object(value.get("filters"))
    if "filters" in value:
        snapshot["filters"] = {key: detail for key in FILTERS
                               if (detail := _filter(source_filters.get(key)))}
    if "selection" in value:
        snapshot["selection"] = _limited_list(
            _object(value["selection"]), "testCaseIds", MAX_SELECTED_IDS,
            lambda item: item if type(item) is int and 0 < item <= 2_147_483_647 else None,
        )
    outcomes = _object(value.get("roundOutcomes"))
    if outcomes:
        snapshot["roundOutcomes"] = {key: _project(outcomes[key], counts=("Passed", "Failed", "Timeout"))
                                     for key in STAGES if key in outcomes}

    item = _object(value.get("workItem"))
    if item:
        work_item = _project(item, texts=("type", "title", "state", "areaPath", "iterationPath",
                                          "tags", "automationScriptName"), counts=("id",))
        work_item.update(_project(item, texts=("description", "preconditions", "reproSteps", "resolution"),
                                  text_limit=1600))
        if "steps" in item:
            work_item.update(_limited_list(
                item, "steps", MAX_STEPS,
                lambda step: _project(step, texts=("step", "action", "expected"), text_limit=280) or None,
            ))
        snapshot["workItem"] = work_item
    return snapshot
