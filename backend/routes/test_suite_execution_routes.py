from datetime import datetime, timezone

import requests
from flask import Blueprint, jsonify, request

from routes.test_plan_routes import _positive_id
from services.ado_session import NOT_CONNECTED_MESSAGE, ado_session_generation, get_ado_client
from services.test_suite_execution import read_execution_history


test_suite_execution_bp = Blueprint(
    "test_suite_execution", __name__, url_prefix="/api/test-plans/execution-analytics"
)


def read_ado(operation):
    generation = ado_session_generation()
    try:
        client = get_ado_client()
    except RuntimeError:
        return jsonify({"error": NOT_CONNECTED_MESSAGE}), 400
    try:
        data = operation(client)
    except requests.Timeout:
        return jsonify({"error": "Azure DevOps history timed out. Try again."}), 504
    except requests.HTTPError as error:
        status = error.response.status_code if error.response is not None else None
        if status in (401, 403, 404):
            return jsonify({"error": "Azure DevOps could not access this test plan or suite."}), status
        return jsonify({"error": "Azure DevOps history could not be retrieved. Try again."}), 502
    except (requests.RequestException, ValueError):
        return jsonify({"error": "Azure DevOps history could not be retrieved. Try again."}), 502
    if generation != ado_session_generation():
        return jsonify({"error": "The Azure DevOps connection changed. Reload the selection."}), 409
    return jsonify(data)


def selections(client, path):
    return {"items": [
        {"id": item["id"], "name": item.get("name") or str(item["id"])}
        for item in client._read_test_plan_pages(path) if item.get("id")
    ]}


@test_suite_execution_bp.get("/plans")
def plans():
    return read_ado(lambda client: selections(client, "Plans"))


@test_suite_execution_bp.get("/plans/<int:plan_id>/suites")
def suites(plan_id):
    return read_ado(lambda client: selections(client, f"Plans/{plan_id}/Suites"))


@test_suite_execution_bp.get("/history")
def history():
    now = datetime.now(timezone.utc)
    try:
        plan_id = _positive_id(request.args.get("planId"))
        suite_id = _positive_id(request.args.get("suiteId"))
        start = datetime.fromisoformat(request.args.get("start", ""))
        if start.tzinfo is None or not 1900 <= start.year or not start < now:
            raise ValueError()
        start = start.astimezone(timezone.utc)
    except (TypeError, ValueError, OverflowError):
        return jsonify({"error": "Select a test plan, suite and valid history start date."}), 400
    return read_ado(lambda client: read_execution_history(client, plan_id, suite_id, start, now))
