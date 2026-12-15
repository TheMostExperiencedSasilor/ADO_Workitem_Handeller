import json
from datetime import datetime, timezone

import requests
from flask import Blueprint, Response, jsonify, request

from routes.test_plan_routes import _positive_id
from services.ado_session import NOT_CONNECTED_MESSAGE, ado_session_generation, get_ado_client
from services.test_suite_execution import iter_execution_history, read_execution_history


test_suite_execution_bp = Blueprint(
    "test_suite_execution", __name__, url_prefix="/api/test-plans/execution-analytics"
)


@test_suite_execution_bp.get("/history")
def history():
    now = datetime.now(timezone.utc)
    try:
        plan_id = _positive_id(request.args.get("planId"))
        suite_id = _positive_id(request.args.get("suiteId"))
        start_value = request.args.get("start")
        start = datetime.fromisoformat(start_value) if start_value else datetime(1900, 1, 1, tzinfo=timezone.utc)
        if start.tzinfo is None or not 1900 <= start.year or not start < now:
            raise ValueError()
        start = start.astimezone(timezone.utc)
    except (TypeError, ValueError, OverflowError):
        return jsonify({"error": "A test plan, suite and valid history start date are required."}), 400

    generation = ado_session_generation()
    try:
        client = get_ado_client()
    except RuntimeError:
        return jsonify({"error": NOT_CONNECTED_MESSAGE}), 400
    if request.accept_mimetypes.best == "application/x-ndjson":
        def stream_history():
            try:
                for batch in iter_execution_history(client, plan_id, suite_id, start, now):
                    if generation != ado_session_generation():
                        yield json.dumps({"error": "The Azure DevOps connection changed. Reload Charts."}) + "\n"
                        return
                    yield json.dumps(batch) + "\n"
            except (requests.RequestException, ValueError):
                yield json.dumps({"error": "Azure DevOps history could not be retrieved. Try again."}) + "\n"

        return Response(stream_history(), mimetype="application/x-ndjson", headers={"X-Accel-Buffering": "no"})
    try:
        data = read_execution_history(client, plan_id, suite_id, start, now)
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
        return jsonify({"error": "The Azure DevOps connection changed. Reload Charts."}), 409
    return jsonify(data)
