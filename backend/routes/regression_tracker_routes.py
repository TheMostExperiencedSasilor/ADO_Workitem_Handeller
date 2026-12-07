from functools import wraps

import requests
from flask import Blueprint, current_app, jsonify, request, send_file

from routes.test_plan_routes import parse_test_plan_url
from services.ado_session import NOT_CONNECTED_MESSAGE, get_ado_client
from services.regression_tracker import (PersistenceError, RevisionConflict, TrackerReader,
                                         TrackerStore, project_scope, validated_document)
from services.regression_tracker_export import make_export
from services.test_case_browser import positive_id

regression_tracker_bp = Blueprint("regression_tracker", __name__, url_prefix="/api/result-tracker")


def guarded(function):
    @wraps(function)
    def call(*args, **kwargs):
        try:
            client = get_ado_client()
            store = TrackerStore(current_app.config.get("RESULT_TRACKER_DB"))
            return function(client, store, project_scope(client), *args, **kwargs)
        except PersistenceError as error:
            return jsonify(error=str(error)), 500
        except RevisionConflict as error:
            return jsonify(error=str(error)), 409
        except requests.Timeout:
            return jsonify(error="Azure DevOps retrieval timed out. Retry Refresh; saved investigation notes are unchanged."), 504
        except requests.HTTPError as error:
            status = error.response.status_code if error.response is not None else 502
            messages = {401: "ADO authentication failed. Reconnect with a valid PAT on Setup.",
                        403: "ADO access denied. Check Work Items and Test Management permissions.",
                        404: "ADO plan, suite, run, execution or work item is unavailable.",
                        429: "ADO throttled this request after bounded retries. Retry Refresh later."}
            return jsonify(error=messages.get(status, "Azure DevOps retrieval failed. Retry Refresh.")), status if status in messages else 502
        except (requests.RequestException, KeyError, TypeError, AttributeError):
            return jsonify(error="Azure DevOps returned an unavailable or invalid tracker response. Retry Refresh."), 502
        except LookupError as error:
            return jsonify(error=str(error)), 404
        except ValueError as error:
            return jsonify(error=str(error)), 400
        except RuntimeError:
            return jsonify(error=NOT_CONNECTED_MESSAGE), 400
    return call


def payload():
    value = request.get_json(silent=True)
    if not isinstance(value, dict):
        raise ValueError("Request must be a JSON object.")
    return value


@regression_tracker_bp.get("/plans")
@guarded
def plans(client, store, scope):
    return jsonify(plans=[{"id": positive_id(item["id"]), "name": str(item.get("name") or item["id"])}
                          for item in TrackerReader(client).plans()])


@regression_tracker_bp.get("/plans/<int:plan_id>/suites")
@guarded
def suites(client, store, scope, plan_id):
    return jsonify(suites=[{"id": positive_id(item["id"]), "name": str(item.get("name") or item["id"])}
                           for item in TrackerReader(client).suites(positive_id(plan_id))])


@regression_tracker_bp.get("/contexts")
@guarded
def contexts(client, store, scope):
    return jsonify(contexts=store.list(scope, positive_id(request.args.get("planId")),
                                      positive_id(request.args.get("suiteId"))))

@regression_tracker_bp.post("/load-suite")
@guarded
def load_suite(client, store, scope):
    plan_id, suite_id = parse_test_plan_url(payload().get("url"))
    data, _ = TrackerReader(client).get(f"testplan/Plans/{plan_id}/Suites/{suite_id}")
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("Azure DevOps returned an invalid Test Suite name.")
    return jsonify(planId=plan_id, suiteId=suite_id, suiteName=name.strip(),
                   contexts=store.ensure_contexts(scope, plan_id, suite_id))


@regression_tracker_bp.post("/contexts")
@guarded
def create_context(client, store, scope):
    data = payload()
    plan_id, suite_id = positive_id(data.get("planId")), positive_id(data.get("suiteId"))
    TrackerReader(client).get(f"testplan/Plans/{plan_id}/Suites/{suite_id}")
    return jsonify(store.create(scope, plan_id, suite_id, data.get("name"))), 201


@regression_tracker_bp.get("/contexts/<context_id>")
@guarded
def read_context(client, store, scope, context_id):
    return jsonify(store.get(scope, context_id))


@regression_tracker_bp.put("/contexts/<context_id>")
@guarded
def save_context(client, store, scope, context_id):
    data = payload()
    old = store.get(scope, context_id)
    document = validated_document(data)
    reader = TrackerReader(client)
    for stage, run_id in document["roundRuns"].items():
        if run_id is not None and run_id != old["roundRuns"].get(stage):
            reader.run(run_id, old["planId"])
    return jsonify(store.save(scope, context_id, data.get("revision"), document))


@regression_tracker_bp.get("/contexts/<context_id>/data")
@guarded
def tracker_data(client, store, scope, context_id):
    context = store.get(scope, context_id)
    return jsonify(TrackerReader(client).dataset(context))

@regression_tracker_bp.post("/contexts/<context_id>/sync-round1")
@guarded
def sync_round1(client, store, scope, context_id):
    data = payload()
    context = store.get(scope, context_id)
    if context["roundRuns"].get("round1") is not None or any(
        "round1" in (record.get("overrides") or {}) for record in context["records"].values()
    ):
        raise ValueError("Round 1 already contains results. Sync from ADO is only available when Round 1 is empty.")
    reader = TrackerReader(client)
    run_id, result = reader.sync_initial_round1(context)
    round_runs = {**context["roundRuns"], "round1": run_id}
    document = {"name": context["name"], "roundRuns": round_runs,
                "showRound3": context["showRound3"], "records": context["records"]}
    saved = store.save(scope, context_id, data.get("revision"), document)
    return jsonify(context=saved, data=result, runId=run_id)


@regression_tracker_bp.get("/contexts/<context_id>/executions/<int:run_id>/<int:result_id>")
@guarded
def execution_detail(client, store, scope, context_id, run_id, result_id):
    context = store.get(scope, context_id)
    if run_id not in context["roundRuns"].values():
        raise ValueError("Execution run is not associated with this tracker.")
    return jsonify(TrackerReader(client).detail(positive_id(run_id), positive_id(result_id)))


@regression_tracker_bp.post("/defects/validate")
@guarded
def validate_defects(client, store, scope):
    ids = payload().get("ids")
    if not isinstance(ids, list) or len(ids) > 50:
        raise ValueError("Provide at most 50 defect IDs.")
    return jsonify(defects=TrackerReader(client).defects(list(dict.fromkeys(positive_id(value) for value in ids))))


@regression_tracker_bp.post("/export")
@guarded
def export(client, store, scope):
    try:
        data = payload()
        if data.get("sourceBaseUrl") != client.base_url:
            raise ValueError("The ADO connection changed. Reload the tracker before exporting.")
        output, mimetype, name = make_export(data, client.base_url)
    except (OSError, OverflowError):
        return jsonify(error="Unable to generate the tracker export. No data was changed."), 500
    return send_file(output, as_attachment=True, mimetype=mimetype, download_name=name)
