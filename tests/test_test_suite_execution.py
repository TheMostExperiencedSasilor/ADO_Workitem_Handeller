import json
from unittest.mock import Mock

import pytest
import requests

from app import create_app
from services.ado_client import AdoClient
from services.ado_session import clear_ado_session, set_ado_session
from services.test_suite_execution import normalize_result


BASE = "/api/test-plans/execution-analytics"
POINT = {"id": 8, "testCaseReference": {"id": 100}, "configuration": {"id": 2}}
RUN = {"id": 5, "isAutomated": False}
TIMESTAMP = "2026-01-01T04:00:00Z"


@pytest.fixture
def client():
    set_ado_session("example-org", "example-project", "test-only-secret", "7.1")
    yield create_app().test_client()
    clear_ado_session()


def result(**extra):
    return {"id": 1, "testPoint": {"id": "8"}, "outcome": "Passed", "createdDate": TIMESTAMP,
            "runBy": {"id": "assigned-tester", "displayName": "Assigned Tester"}, **extra}


def normalize(row):
    return normalize_result(row, RUN, 2, 3, {"8": POINT})


def test_membership_prioritizes_suite_and_plan_and_allows_removed_points():
    assert normalize(result(testSuite={"id": "4"})) == (None, None)
    assert normalize(result(testPlan={"id": "9"})) == (None, None)
    shared_case = result(testPoint={}, testCase={"id": "100"})
    assert normalize(shared_case) == (None, "unverifiedMembership")
    record, issue = normalize({**shared_case, "testSuite": {"id": "3"}})
    assert issue is None
    assert record["testPointId"] is None


def test_edits_do_not_move_date_and_last_updater_is_explicit():
    record, issue = normalize(result(
        revision=5, completedDate="2026-01-02T04:00:00Z",
        lastUpdatedDate="2026-02-15T04:00:00Z",
        lastUpdatedBy={"id": "LOGGER", "displayName": "Logger"},
    ))
    assert issue is None
    assert record["loggedAt"] == "2026-01-02T04:00:00+00:00"
    assert (record["loggerId"], record["loggerSource"]) == ("logger", "lastUpdate")
    assert (record["testCaseId"], record["configurationId"], record["executionType"]) == ("100", "2", "manual")
    record, _ = normalize(result())
    assert (record["loggerId"], record["loggerName"], record["loggerSource"]) == (None, "Unknown Logger", "unknown")
    assert normalize(result(createdDate=None, lastUpdatedDate=TIMESTAMP)) == (None, "missingRecordData")


def test_creation_identity_and_precreated_unexecuted_result():
    record, _ = normalize(result(revision=1, lastUpdatedDate=TIMESTAMP,
                                 lastUpdatedBy={"id": "abc", "displayName": "CI Service"}))
    assert record["loggerSource"] == "creation"
    assert normalize(result(outcome="Not Executed")) == (None, None)


def test_history_deduplicates_by_run_and_result_and_flags_partial_reads(client, monkeypatch):
    monkeypatch.setattr(AdoClient, "_read_test_plan_pages", Mock(return_value=[POINT]))
    monkeypatch.setattr(AdoClient, "iter_test_run_pages", Mock(return_value=[[
        RUN, {"id": 6, "isAutomated": True}, {"id": 7},
    ]]))

    def read_results(self, run_id, *, session):
        if run_id == 7:
            raise requests.Timeout("test-only-secret")
        return [result(), result(), result(id=2, testPoint={"id": 9}, testSuite={"id": 3},
                                           configuration={"id": 4})]

    monkeypatch.setattr(AdoClient, "list_test_results", read_results)
    response = client.get(BASE + "/history", query_string={
        "planId": 2, "suiteId": 3, "start": "2025-12-20T00:00:00+00:00",
    })
    data = response.json
    assert response.status_code == 200
    assert len(data["records"]) == 4
    assert {row["executionType"] for row in data["records"]} == {"automated", "manual"}
    assert {row["configurationId"] for row in data["records"]} == {"2", "4"}
    assert data["warnings"]["failedRuns"] == 1
    assert data["historicalActiveAvailable"] is False
    assert "test-only-secret" not in response.get_data(as_text=True)


def test_history_requires_both_scope_ids_and_reads_only_the_requested_suite(client, monkeypatch):
    read = Mock(return_value=[])
    monkeypatch.setattr(AdoClient, "_read_test_plan_pages", read)
    monkeypatch.setattr(AdoClient, "iter_test_run_pages", Mock(return_value=[]))
    query = {"start": "2025-12-20T00:00:00Z", "planId": 2}
    assert client.get(BASE + "/history", query_string=query).status_code == 400
    read.assert_not_called()
    assert client.get(BASE + "/history", query_string={**query, "suiteId": 3}).status_code == 200
    read.assert_called_once_with("Plans/2/Suites/3/TestPoint")


def test_empty_history(client, monkeypatch):
    monkeypatch.setattr(AdoClient, "_read_test_plan_pages", Mock(return_value=[]))
    monkeypatch.setattr(AdoClient, "iter_test_run_pages", Mock(return_value=[]))
    response = client.get(BASE + "/history", query_string={
        "planId": 2, "suiteId": 3, "start": "2025-12-20T00:00:00Z",
    })
    assert response.status_code == 200
    assert response.json["records"] == []
    assert response.json["warnings"] == {"failedRuns": 0, "unverifiedMembership": 0, "missingRecordData": 0}


def response(payload, *, token=None, status=200):
    result = Mock(status_code=status)
    result.headers = {"x-ms-continuationtoken": token} if token else {}
    result.json.return_value = {"value": payload}
    return result


def test_stream_renders_known_suite_run_before_listing_older_runs(client, monkeypatch):
    monkeypatch.setattr(AdoClient, "_read_test_plan_pages", Mock(return_value=[
        {**POINT, "results": {"lastTestRunId": 6}},
    ]))
    runs = Mock(return_value=[[RUN, {"id": 6, "isAutomated": True}]])
    monkeypatch.setattr(AdoClient, "iter_test_run_pages", runs)
    reads = Mock(side_effect=lambda run_id, **_: [
        result(createdDate=TIMESTAMP if run_id == 6 else "2025-08-01T04:00:00Z"),
    ])
    monkeypatch.setattr(AdoClient, "list_test_results", reads)
    response = client.get(
        BASE + "/history", query_string={"planId": 2, "suiteId": 3},
        headers={"Accept": "application/x-ndjson"}, buffered=False,
    )
    stream = iter(response.response)
    initial = json.loads(next(stream))
    assert [row["runId"] for row in initial["records"]] == ["6"]
    runs.assert_not_called()
    older, final = [json.loads(line) for line in stream]
    assert older["records"][0]["loggedAt"] == "2025-08-01T04:00:00+00:00"
    assert final["complete"] is True
    assert [call.args[0] for call in reads.call_args_list] == [6, 5]


def test_plan_run_pages_and_result_pages(client, monkeypatch):
    get = Mock(side_effect=[
        response([{"id": 5}, {"id": 6}]),
        response([{"id": 6}, {"id": 7}]),
        response([]),
        response([{"id": index} for index in range(1, 1001)]),
        response([{"id": 1001}]),
    ])
    monkeypatch.setattr(requests, "get", get)
    from services.ado_session import get_ado_client
    ado = get_ado_client()
    assert [[run["id"] for run in page] for page in ado.iter_test_run_pages(2)] == [[5, 6], [7]]
    params = [call.kwargs["params"] for call in get.call_args_list]
    assert [query["$skip"] for query in params] == [0, 2, 4]
    assert all(query["planId"] == 2 and "minLastUpdatedDate" not in query for query in params)
    assert len(ado.list_test_results(5)) == 1001
    assert [call.kwargs["params"]["$skip"] for call in get.call_args_list[-2:]] == [0, 1000]


def test_read_only_retries_throttle(client, monkeypatch):
    from services.ado_session import get_ado_client
    throttled = response([], status=429)
    throttled.headers = {"Retry-After": "0"}
    mock_get = Mock(side_effect=[throttled, response([result()])])
    monkeypatch.setattr(requests, "get", mock_get)
    assert get_ado_client().list_test_results(5) == [result()]
    assert mock_get.call_count == 2
