import csv
import io
import json
import sys
from pathlib import Path
from time import perf_counter
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
import requests
from openpyxl import load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app import create_app
from services.ado_session import clear_ado_session, set_ado_session
from services.regression_tracker import (TrackerReader, TrackerStore, RevisionConflict,
                                         PersistenceError, outcome, execution_outcome, validated_document)
from services.regression_tracker_export import make_export


def fake_client():
    return SimpleNamespace(base_url="https://dev.azure.com/org/project", headers={},
                           config=SimpleNamespace(ado_api_version="7.1", ado_project="project"))


def case(item_id):
    return {"id": item_id, "fields": {"System.Title": f"Case {item_id}", "System.WorkItemType": "Test Case",
                                    "System.TeamProject": "project", "Custom.AutomationScriptName": f"VSTS{item_id}"}}


def point(point_id, case_id=1, config_id=7):
    return {"id": point_id, "testCaseReference": {"id": case_id},
            "configuration": {"id": config_id, "name": f"Configuration {config_id}"}}


def result(result_id, point_id=None, config_id=None, case_id=1, value="Passed"):
    data = {"id": result_id, "testCase": {"id": case_id}, "outcome": value,
            "runBy": {"displayName": "Tester"}, "completedDate": "2026-12-01T00:00:00Z"}
    if point_id:
        data["testPoint"] = {"id": point_id}
    if config_id:
        data["configuration"] = {"id": config_id}
    return data


def reader_with(points, results=None, count=1):
    reader = TrackerReader(fake_client())
    calls = []

    def get(path, params=None):
        calls.append((path, params or {}))
        if path.endswith("/TestCase"):
            return {"value": [{"workItem": {"id": item_id}} for item_id in range(1, count + 1)]}, None
        if path.endswith("/TestPoint"):
            return {"value": points}, None
        if path == "wit/fields":
            return {"value": [{"referenceName": "Custom.AutomationScriptName"},
                              {"referenceName": "Microsoft.VSTS.TCM.AutomatedTestName"}]}, None
        if path == "wit/workitems":
            return {"value": [case(int(value)) for value in params["ids"].split(",")]}, None
        if path == "test/runs/10":
            return {"id": 10, "plan": {"id": "2"}}, None
        if path == "test/Runs/10/results":
            return {"value": results or []}, None
        raise AssertionError(path)
    reader.get = get
    return reader, calls


def test_case_mapping_batching_and_distinct_point_identities():
    reader, calls = reader_with([point(11), point(11), point(12, config_id=8)], count=501)
    rows, warnings = reader.cases(2, 3)
    assert len(rows) == 502  # Two real configurations plus cases with no points.
    assert [row["key"] for row in rows[:2]] == ["1:11:7", "1:12:8"]
    assert rows[0]["id"] == 1 and rows[0]["title"] == "Case 1" and rows[0]["script"] == "VSTS1"
    assert rows[2]["key"] == "2:0:0"
    batches = [params for path, params in calls if path == "wit/workitems"]
    assert [len(params["ids"].split(",")) for params in batches] == [200, 200, 101]
    assert all("$expand" not in params and "Custom.AutomationScriptName" in params["fields"] for params in batches)
    assert warnings and "separately" in warnings[0]


def test_automation_standard_field_and_missing_mapping():
    reader, _ = reader_with([point(11)])
    original = reader.get

    def get(path, params=None):
        if path == "wit/workitems":
            item = case(1)
            del item["fields"]["Custom.AutomationScriptName"]
            item["fields"]["Microsoft.VSTS.TCM.AutomatedTestName"] = "Automated.Name"
            return {"value": [item]}, None
        return original(path, params)
    reader.get = get
    assert reader.cases(2, 3)[0][0]["script"] == "Automated.Name"


def test_explicit_rounds_ambiguity_and_no_latest_round_guess():
    reader, calls = reader_with([point(11), point(12, config_id=8)], [
        result(100, 11), result(100, 11), result(101, config_id=8, value="Failed"),
        result(102), result(103, 11, config_id=8), result(104, 11, value="Blocked"),
    ])
    context = {"planId": 2, "suiteId": 3, "roundRuns": {"round2": 10, "manual": 10}}
    dataset = reader.dataset(context)
    rows = dataset["rows"]
    assert "round1" not in rows[0]["executions"]
    assert [item["resultId"] for item in rows[0]["executions"]["round2"]] == [100, 104]
    assert rows[1]["executions"]["round2"][0]["outcome"] == "Failed"
    assert len(rows) == 2 and dataset["warnings"]
    assert sum(path == "test/Runs/10/results" for path, _ in calls) == 1


def test_case_only_result_requires_unique_configuration():
    reader, _ = reader_with([point(11)], [result(100)])
    dataset = reader.dataset({"planId": 2, "suiteId": 3, "roundRuns": {"single": 10}})
    assert dataset["rows"][0]["executions"]["single"][0]["resultId"] == 100
    assert outcome(None) == "Not Executed"
    assert outcome("notExecuted") == "Not Executed"
    assert outcome("inProgress") == "In Progress"
    assert outcome("CustomOutcome") == "Custom Outcome"
    assert execution_outcome({"outcome": "None", "state": "InProgress"}) == "In Progress"


def test_plan_runs_are_listed_with_metadata_and_wrong_plan_entries_are_excluded():
    reader = TrackerReader(fake_client())
    reader.pages = Mock(return_value=[
        {"id": 10, "plan": {"id": 2}, "name": "Regression", "state": "Completed",
         "startedDate": "2026-12-01T00:00:00Z", "totalTests": 4},
        {"id": 11, "plan": {"id": 9}, "name": "Other Plan"},
    ])
    assert reader.runs(2) == [{
        "id": 10, "name": "Regression", "state": "Completed",
        "startedDate": "2026-12-01T00:00:00Z", "completedDate": "", "totalTests": 4,
    }]
    reader.pages.assert_called_once_with("test/runs", {"planId": 2}, skip=True)


def test_initial_sync_uses_latest_completed_run_with_suite_results_and_loads_cases_once():
    reader, calls = reader_with([point(11)])
    reader.runs = Mock(return_value=[
        {"id": 20, "state": "Completed", "startedDate": "2026-12-01T00:00:00Z", "completedDate": ""},
        {"id": 21, "state": "InProgress", "startedDate": "2026-12-03T00:00:00Z", "completedDate": ""},
        {"id": 19, "state": "Completed", "startedDate": "2026-11-30T00:00:00Z", "completedDate": ""},
    ])
    original_get = reader.get

    def get(path, params=None):
        if path in {"test/runs/19", "test/runs/20"}:
            return {"id": int(path.rsplit("/", 1)[1]), "plan": {"id": "2"}}, None
        if path == "test/Runs/20/results":
            return {"value": [result(200, 99, case_id=2)]}, None
        if path == "test/Runs/19/results":
            return {"value": [result(190, 11, value="Timeout")]}, None
        return original_get(path, params)
    reader.get = get

    run_id, imported = reader.sync_initial_round1({"planId": 2, "suiteId": 3})

    assert run_id == 19
    assert imported["rows"][0]["executions"]["round1"][0]["outcome"] == "Timeout"
    assert len([path for path, _ in calls if path.endswith("/TestCase")]) == 1


def test_conflicting_identity_and_wrong_run_plan():
    reader, _ = reader_with([point(11), point(11, config_id=8)])
    with pytest.raises(ValueError, match="conflicting"):
        reader.cases(2, 3)
    reader = TrackerReader(fake_client())
    reader.get = Mock(return_value=({"plan": {"id": 9}}, None))
    with pytest.raises(ValueError, match="selected Test Plan"):
        reader.run(10, 2)


def test_continuation_and_skip_pagination_and_retry(monkeypatch):
    reader = TrackerReader(fake_client())
    reader.get = Mock(side_effect=[({"value": [{"id": 1}]}, "next"), ({"value": [{"id": 2}]}, None)])
    assert len(reader.pages("testplan/plans")) == 2
    assert reader.get.call_args_list[1].args[1]["continuationToken"] == "next"
    reader.get = Mock(side_effect=[({"value": [{"id": i} for i in range(1000)]}, None),
                                  ({"value": [{"id": 1000}]}, None)])
    assert len(reader.pages("test/Runs/1/results", skip=True)) == 1001
    assert reader.get.call_args_list[1].args[1]["$skip"] == 1000
    reader.get = Mock(side_effect=[({"value": [{"id": 1}]}, "next"),
                                  ({"value": [{"id": i} for i in range(2, 1002)]}, None)])
    assert len(reader.pages("test/Runs/1/results", skip=True)) == 1001
    assert reader.get.call_count == 2
    responses = []
    for code in (429, 503, 200):
        response = Mock(status_code=code, headers={"Retry-After": "0"})
        response.json.return_value = {"value": []}
        responses.append(response)
    get = Mock(side_effect=responses)
    monkeypatch.setattr(requests, "get", get)
    monkeypatch.setattr("services.regression_tracker.time.sleep", Mock())
    assert TrackerReader(fake_client()).get("wit/fields")[0] == {"value": []}
    assert get.call_count == 3
    assert all(not call.kwargs["allow_redirects"] for call in get.call_args_list)


def test_defects_validate_type_project_and_inaccessibility():
    reader = TrackerReader(fake_client())
    reader.get = Mock(return_value=({"value": [
        {"id": 123, "fields": {"System.WorkItemType": "Bug", "System.TeamProject": "project"}},
        {"id": 456, "fields": {"System.WorkItemType": "Post Development Bug", "System.TeamProject": "project"}},
        {"id": 789, "fields": {"System.WorkItemType": "Test Case", "System.TeamProject": "project"}},
    ]}, None))
    values = reader.defects([123, 456, 789, 1000])
    assert [item["valid"] for item in values] == [True, True, False, False]
    assert not values[-1]["accessible"]
    reader.get = Mock(return_value=({}, None))
    with pytest.raises(ValueError, match="validation data"):
        reader.defects([123])


def test_storage_restart_cycle_scope_isolation_and_conflicts(tmp_path):
    path = tmp_path / "tracker.sqlite3"
    store = TrackerStore(path)
    first = store.create("org/project", 2, 3, "Cycle 1")
    second = store.create("org/project", 2, 3, "Cycle 2")
    first["records"]["1:11:7"] = {"comments": '环境,\n"quoted" <text>', "solution": "Fix & rerun",
                                 "defects": [123, 456], "overrides": {"round3": "Passed"},
                                 "selections": {"round1": {"runId": 10, "resultId": 100}}}
    saved = store.save("org/project", first["id"], 1, first)
    assert TrackerStore(path).get("org/project", first["id"]) == saved
    assert store.get("org/project", second["id"])["records"] == {}
    assert len(store.list("org/project", 2, 4)) == 0
    assert len(store.list("other/project", 2, 3)) == 0
    with pytest.raises(LookupError):
        store.get("other/project", first["id"])
    with pytest.raises(RevisionConflict):
        store.save("org/project", first["id"], 1, first)
    saved["showRound3"] = True
    saved = store.save("org/project", first["id"], saved["revision"], saved)
    saved["showRound3"] = False
    saved = store.save("org/project", first["id"], saved["revision"], saved)
    assert saved["records"]["1:11:7"]["overrides"]["round3"] == "Passed"
    assert "pat" not in path.read_bytes().decode("latin1").lower()


@pytest.mark.parametrize("record", [{"defects": ["abc"]}, {"overrides": {"round1": "nonsense"}},
                                     {"comments": 3}, {"selections": {"bad": {}}},
                                     {"scriptOverride": 123}, {"scriptOverride": "x" * 30001}])
def test_validation_rejects_invalid_local_values(record):
    with pytest.raises(ValueError):
        validated_document({"name": "Cycle", "records": {"1:11:7": record}})

@pytest.mark.parametrize("script", ["Renamed_脚本", "", None])
def test_script_edits_persist_across_restarts_and_remain_cycle_scoped(tmp_path, script):
    store = TrackerStore(tmp_path / "tracker.sqlite3")
    context = store.create("scope", 2, 3, "Cycle")
    other = store.create("scope", 2, 3, "Other cycle")
    context["records"]["1:11:7"] = {"scriptOverride": script}
    store.save("scope", context["id"], context["revision"], context)
    reopened = TrackerStore(store.path).get("scope", context["id"])
    assert reopened["records"]["1:11:7"]["scriptOverride"] == script
    assert store.get("scope", other["id"])["records"] == {}


def test_persistence_failure_is_explicit(tmp_path):
    file = tmp_path / "not-a-directory"
    file.write_text("test")
    with pytest.raises(PersistenceError, match="storage"):
        TrackerStore(file / "tracker.sqlite3").create("scope", 2, 3, "Cycle")


@pytest.fixture
def api(tmp_path):
    set_ado_session("org", "project", "test-only-pat", "7.1")
    app = create_app()
    app.config["RESULT_TRACKER_DB"] = str(tmp_path / "tracker.sqlite3")
    yield app.test_client(), TrackerStore(app.config["RESULT_TRACKER_DB"])
    clear_ado_session()


def test_api_logger_compatibility_and_tracker_read_only(api, monkeypatch):
    client, store = api
    context = store.create(json.dumps(["org", "project"]), 2, 3, "Cycle")
    reader, _ = reader_with([point(11)], [result(100)])
    monkeypatch.setattr(TrackerReader, "cases", reader.cases)
    writes = Mock(side_effect=AssertionError("Tracker must not write ADO"))
    for method in ("post", "patch", "put", "delete"):
        monkeypatch.setattr(requests, method, writes)
    response = client.get(f"/api/result-tracker/contexts/{context['id']}/data")
    assert response.status_code == 200 and response.json["rows"][0]["id"] == 1
    context["records"] = {"1:11:7": {"comments": "Saved", "scriptOverride": "Local script"}}
    response = client.put(f"/api/result-tracker/contexts/{context['id']}", json=context)
    assert response.status_code == 200
    client.get(f"/api/result-tracker/contexts/{context['id']}/data")
    assert store.get(json.dumps(["org", "project"]), context["id"])["records"]["1:11:7"]["comments"] == "Saved"
    assert response.json["records"]["1:11:7"]["scriptOverride"] == "Local script"
    assert not writes.called
    html = client.get("/").text
    assert "Result Logger</button>" in html and "Result Tracker</button>" in html
    assert 'id="testResultsTrackerPanel"' in html and 'id="regressionTrackerPanel"' in html
    assert "Result Logger" in client.get("/test-assignment-workbook.js").text
    assert "/api/test-plans/publish-test-run" in {rule.rule for rule in client.application.url_map.iter_rules()}


def test_sync_round1_imports_only_into_an_empty_round(api, monkeypatch):
    client, store = api
    scope = json.dumps(["org", "project"])
    context = store.create(scope, 2, 3, "Cycle")
    dataset = {"rows": [{"executions": {"round1": [{"resultId": 100}]}}], "warnings": [], "baseUrl": "https://dev.azure.com/org/project"}
    monkeypatch.setattr(TrackerReader, "sync_initial_round1", Mock(return_value=(10, dataset)))
    response = client.post(f"/api/result-tracker/contexts/{context['id']}/sync-round1",
                           json={"revision": context["revision"]})
    assert response.status_code == 200
    assert response.json["context"]["roundRuns"]["round1"] == 10
    assert response.json["data"] == dataset
    assert response.json["runId"] == 10

    retry = client.post(f"/api/result-tracker/contexts/{context['id']}/sync-round1",
                        json={"revision": response.json["context"]["revision"]})
    assert retry.status_code == 400
    assert "Round 1 already contains results" in retry.json["error"]


def test_sync_round1_rejects_runs_without_suite_results(api, monkeypatch):
    client, store = api
    context = store.create(json.dumps(["org", "project"]), 2, 3, "Cycle")
    monkeypatch.setattr(TrackerReader, "sync_initial_round1",
                        Mock(side_effect=ValueError("No completed ADO run for this Test Plan has results mapped to this suite.")))
    response = client.post(f"/api/result-tracker/contexts/{context['id']}/sync-round1",
                           json={"revision": context["revision"]})
    assert response.status_code == 400
    assert "No completed ADO run" in response.json["error"]
    assert store.get(json.dumps(["org", "project"]), context["id"])["roundRuns"]["round1"] is None


def test_api_failures_are_redacted_and_conflicts_explicit(api, monkeypatch):
    client, store = api
    monkeypatch.setattr(TrackerReader, "plans", Mock(side_effect=requests.Timeout("test-only-pat")))
    response = client.get("/api/result-tracker/plans")
    assert response.status_code == 504 and "test-only-pat" not in response.text
    context = store.create(json.dumps(["org", "project"]), 2, 3, "Cycle")
    assert client.put(f"/api/result-tracker/contexts/{context['id']}", json=context).status_code == 200
    assert client.put(f"/api/result-tracker/contexts/{context['id']}", json=context).status_code == 409
    clear_ado_session()
    assert client.get("/api/result-tracker/plans").status_code == 400

def test_url_loading_reuses_saved_cycles_and_isolates_suite_scopes(api, monkeypatch):
    client, store = api
    get = Mock(return_value=({"name": "Selected Suite"}, None))
    monkeypatch.setattr(TrackerReader, "get", get)
    url = "https://dev.azure.com/copied-org/copied-project/_testPlans/execute?planId=2&suiteId=3"
    response = client.post("/api/result-tracker/load-suite", json={"url": url})
    assert response.status_code == 200
    assert (response.json["planId"], response.json["suiteId"], response.json["suiteName"]) == (2, 3, "Selected Suite")
    first = response.json["contexts"][0]
    assert first["name"] == "Regression" and not first["showRound3"]
    get.assert_called_once_with("testplan/Plans/2/Suites/3")
    scope = json.dumps(["org", "project"])
    first["records"]["1:11:7"] = {"comments": "Keep investigation"}
    store.save(scope, first["id"], first["revision"], first)
    second = client.post("/api/result-tracker/load-suite", json={"url": url.replace("/execute?", "/define?")})
    assert second.json["contexts"][0]["id"] == first["id"]
    assert second.json["contexts"][0]["records"]["1:11:7"]["comments"] == "Keep investigation"
    new_scope = client.post("/api/result-tracker/load-suite", json={"url": url.replace("suiteId=3", "suiteId=4")})
    assert new_scope.json["contexts"][0]["id"] != first["id"]
    assert new_scope.json["contexts"][0]["records"] == {}
    store.create(scope, 2, 3, "Another cycle")
    multiple = client.post("/api/result-tracker/load-suite", json={"url": url})
    assert len(multiple.json["contexts"]) == 2


@pytest.mark.parametrize("url", ["", "not a URL",
                                "https://dev.azure.com/org/project/_testPlans/execute?planId=2"])
def test_url_loading_validates_before_reading_or_creating_a_cycle(api, monkeypatch, url):
    client, store = api
    get = Mock(side_effect=AssertionError("Invalid URLs must not retrieve ADO data"))
    monkeypatch.setattr(TrackerReader, "get", get)
    response = client.post("/api/result-tracker/load-suite", json={"url": url})
    assert response.status_code == 400 and response.json["error"]
    assert not get.called
    assert store.list(json.dumps(["org", "project"]), 2, 3) == []


def test_unavailable_url_scope_does_not_create_local_records(api, monkeypatch):
    client, store = api
    upstream = requests.Response()
    upstream.status_code = 404
    monkeypatch.setattr(TrackerReader, "get", Mock(side_effect=requests.HTTPError(response=upstream)))
    url = "https://dev.azure.com/org/project/_testPlans/charts?planId=2&suiteId=3"
    response = client.post("/api/result-tracker/load-suite", json={"url": url})
    assert response.status_code == 404
    assert store.list(json.dumps(["org", "project"]), 2, 3) == []


def export_payload(count=2, show=True, fmt="xlsx"):
    return {"format": fmt, "name": 'Regression:/测试"Cycle', "showRound3": show,
            "sourceBaseUrl": fake_client().base_url,
            "rows": [{"id": i + 1, "title": f"Case {i}", "script": "Script", "round1": "Passed",
                      "round2": "Failed", "round3": "Blocked", "single": "In Progress",
                      "manual": "Not Executed", "comments": '环境, "quoted"\nnext line',
                      "solution": " \t=HYPERLINK(\"unsafe\")", "defects": [345, 123]} for i in range(count)]}


def test_xlsx_workbook_styles_links_frozen_panes_and_injection():
    stream, mime, name = make_export(export_payload(), fake_client().base_url)
    book = load_workbook(stream)
    sheet = book["Result Tracker"]
    assert sheet.freeze_panes == "C2" and sheet.auto_filter.ref == "A1:K3"
    assert sheet.cell(1, 1).font.bold and sheet.row_dimensions[1].height == 30
    assert sheet.column_dimensions["I"].width == 50
    assert sheet.cell(2, 9).alignment.wrap_text and sheet.cell(2, 9).value == '环境, "quoted"\nnext line'
    assert sheet.cell(2, 10).value.startswith("'") and sheet.cell(2, 10).data_type == "s"
    assert sheet.cell(2, 1).hyperlink.target.endswith("/_workitems/edit/1")
    assert sheet.cell(2, 11).hyperlink.target.endswith("/_workitems/edit/345")
    assert sheet.cell(2, 4).fill.fgColor.rgb.endswith("E2F0D9")
    assert sheet.cell(2, 5).fill.fgColor.rgb.endswith("FCE4D6")
    assert sheet.cell(2, 6).fill.fgColor.rgb.endswith("FFF2CC")
    assert sheet.cell(2, 7).fill.fgColor.rgb.endswith("DDEBF7")
    assert sheet.cell(2, 8).fill.fgColor.rgb.endswith("E7E6E6")
    assert not any(char in name for char in '/\\:"?*<>|')
    assert mime.endswith("sheet") and name.endswith(".xlsx")
    assert [cell.value for cell in sheet[1]] == [
        "ID", "Title", "Automation Script Name", "1st Round Result", "2nd Round Result",
        "3rd Round Result", "Single Run", "Manual Run", "Comments", "Solution", "Defect"]
    hidden, _, _ = make_export(export_payload(show=False), fake_client().base_url)
    assert load_workbook(hidden).active.max_column == 10


@pytest.mark.parametrize("formula", ["=1+1", "+SUM(A1)", "-1+1", "@command", "\t=1", "\r=1", "\n=1", "   =1", "\ufeff =1"])
def test_formula_protection_in_both_formats(formula):
    data = export_payload()
    data["rows"][0]["title"] = formula
    for fmt in ("xlsx", "csv"):
        data["format"] = fmt
        stream, _, _ = make_export(data, fake_client().base_url)
        if fmt == "xlsx":
            value = load_workbook(stream).active.cell(2, 2).value
            # XML normalizes a standalone CR to LF on workbook parsing.
            expected = "'" + formula.replace("\r", "\n")
        else:
            value = list(csv.reader(io.StringIO(stream.getvalue().decode("utf-8-sig"))))[1][1]
            expected = "'" + formula
        assert value == expected


def test_csv_bom_multiline_unicode_column_shape_and_all_rows(api, monkeypatch):
    data = export_payload(count=57, show=False, fmt="csv")
    client, _ = api
    get = Mock(side_effect=AssertionError("Export must not retrieve ADO"))
    monkeypatch.setattr(requests, "get", get)
    response = client.post("/api/result-tracker/export", json=data)
    assert response.status_code == 200 and response.data.startswith(b"\xef\xbb\xbf")
    rows = list(csv.reader(io.StringIO(response.data.decode("utf-8-sig"))))
    assert len(rows) == 58 and len(rows[0]) == 10 and "3rd Round Result" not in rows[0]
    assert rows[1][7] == '环境, "quoted"\nnext line' and rows[1][9] == "345, 123"
    assert not get.called
    data["rows"] = [data["rows"][7], data["rows"][3]]
    response = client.post("/api/result-tracker/export", json=data)
    rows = list(csv.reader(io.StringIO(response.data.decode("utf-8-sig"))))
    assert [row[0] for row in rows[1:]] == ["8", "4"]
    data["rows"] = []
    assert client.post("/api/result-tracker/export", json=data).status_code == 400
    data = export_payload()
    data["sourceBaseUrl"] = "https://dev.azure.com/other/project"
    assert client.post("/api/result-tracker/export", json=data).status_code == 400


@pytest.mark.parametrize("count", [100, 500, 1000, 5000])
def test_representative_loading_and_export_performance(count, capsys):
    reader, calls = reader_with([point(i, case_id=i) for i in range(1, count + 1)], count=count)
    started = perf_counter()
    dataset = reader.dataset({"planId": 2, "suiteId": 3, "roundRuns": {}})
    load_ms = (perf_counter() - started) * 1000
    assert len(dataset["rows"]) == count and len(calls) == 3 + (count + 199) // 200
    times = []
    for fmt in ("xlsx", "csv"):
        started = perf_counter()
        stream, _, _ = make_export(export_payload(count, fmt=fmt), fake_client().base_url)
        times.append((perf_counter() - started) * 1000)
        assert len(stream.getvalue()) > 0
    with capsys.disabled():
        print(f"\nTracker benchmark {count}: mocked load={load_ms:.1f}ms requests={len(calls)} "
              f"xlsx={times[0]:.1f}ms csv={times[1]:.1f}ms")
