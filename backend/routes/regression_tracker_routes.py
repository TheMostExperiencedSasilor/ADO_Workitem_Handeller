from functools import wraps
from urllib.parse import unquote, urlparse

import requests
from flask import Blueprint, current_app, g, jsonify, request, send_file

from routes.test_plan_routes import parse_test_plan_url
from services.ado_session import NOT_CONNECTED_MESSAGE, ado_session_generation, get_ado_client
from services.regression_tracker import (PersistenceError, RevisionConflict, TrackerReader,
                                         TrackerStore, project_scope, validated_document)
from services.regression_tracker_export import make_export
from services.regression_results import (apply_updates, check_revision, check_scope, parse_csv,
                                        point_records, validate_records)
from services.test_case_browser import positive_id

regression_tracker_bp = Blueprint("regression_tracker", __name__, url_prefix="/api/result-tracker")


def guarded(function):
    @wraps(function)
    def call(*args, **kwargs):
        try:
            g.tracker_ado_generation = ado_session_generation()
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
    url = payload().get("url")
    plan_id, suite_id = parse_test_plan_url(url)
    parsed = urlparse(url.strip())
    path = parsed.path.rstrip("/").split("/")[1:-2]
    organization = client.config.ado_organization.casefold()
    project = unquote(client.config.ado_project).casefold()
    path = [unquote(part).casefold() for part in path]
    if not ((parsed.hostname == "dev.azure.com" and path == [organization, project])
            or (parsed.hostname == f"{organization}.visualstudio.com" and path == [project])):
        raise ValueError("The Test Plan URL must belong to the organization and project connected on Setup.")
    data, _ = TrackerReader(client).get(f"testplan/Plans/{plan_id}/Suites/{suite_id}")
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("Azure DevOps returned an invalid Test Suite name.")
    if g.tracker_ado_generation != ado_session_generation():
        raise RevisionConflict("ADO connection changed. Reload the Test Suite.")
    plan = data.get("plan")
    plan_name = plan.get("name") if isinstance(plan, dict) else None
    return jsonify(planId=plan_id, planName=plan_name, suiteId=suite_id, suiteName=name.strip(),
                   sessionGeneration=g.tracker_ado_generation,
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
    revision = data.get("revision")
    if type(revision) is not int or revision < 1:
        raise ValueError("A saved tracker revision is required.")
    if revision != old["revision"]:
        raise RevisionConflict("This tracker changed in another tab. Refresh before saving; your draft has not been saved.")
    if document["roundRuns"] != old["roundRuns"]:
        raise ValueError("Historical run associations are deprecated and cannot be changed.")
    document.update(suiteKeys=old.get("suiteKeys"), legacyMigrated=old.get("legacyMigrated", False),
                    migrationWarnings=old.get("migrationWarnings", []))
    for key, record in old["records"].items():
        if record.get("snapshots"):
            document["records"].setdefault(key, {})["snapshots"] = record["snapshots"]
    return jsonify(store.save(scope, context_id, revision, document))


@regression_tracker_bp.get("/contexts/<context_id>/data")
@guarded
def tracker_data(client, store, scope, context_id):
    context = store.get(scope, context_id)
    reader = TrackerReader(client)
    data = reader.dataset(context)
    changed = not context.get("legacyMigrated") or context.get("suiteKeys") != [row["key"] for row in data["rows"]]
    if changed:
        reader.migrate(context, data["rows"], data["warnings"])
        context["suiteKeys"] = [row["key"] for row in data["rows"]]
        context = store.save(scope, context_id, context["revision"], context)
    data["warnings"] = list(dict.fromkeys(data["warnings"] + context.get("migrationWarnings", [])))
    if g.tracker_ado_generation != ado_session_generation():
        raise RevisionConflict("ADO connection changed. Reload the Test Suite.")
    return jsonify(context=context, sessionGeneration=g.tracker_ado_generation, **data)


@regression_tracker_bp.post("/contexts/<context_id>/sync")
@guarded
def sync_results(client, store, scope, context_id):
    context, data = store.get(scope, context_id), payload()
    destination = check_scope(context, data, sync=True)
    check_revision(context, data)
    points = TrackerReader(client).points(context["planId"], context["suiteId"])
    validation, updates = validate_records(point_records(points), context, destination, data["policy"], sync=True)
    saved = store.save(scope, context_id, context["revision"], apply_updates(context, updates, destination, "ADO"))
    warnings = [f"Test case {item['id']} ({item.get('key')}): {'; '.join(item['issues'])}"
                for item in validation["preview"] if item.get("issues")]
    return jsonify(context=saved, summary=validation["summary"], destination=destination, warnings=warnings)


@regression_tracker_bp.post("/contexts/<context_id>/csv/<action>")
@guarded
def csv_results(client, store, scope, context_id, action):
    if action not in {"preview", "log"}:
        raise ValueError("Choose CSV preview or log.")
    context, data = store.get(scope, context_id), payload()
    destination = check_scope(context, data)
    if action == "log":
        check_revision(context, data)
    filename = data.get("filename")
    if not isinstance(filename, str) or not filename.strip() or len(filename) > 255:
        raise ValueError("Provide the CSV filename (at most 255 characters).")
    validation, updates = validate_records(parse_csv(data.get("content")), context, destination, data["policy"])
    if action == "log":
        validation["context"] = store.save(
            scope, context_id, context["revision"], apply_updates(context, updates, destination, "CSV", filename))
    return jsonify(**validation, destination=destination)


@regression_tracker_bp.get("/contexts/<context_id>/executions/<int:run_id>/<int:result_id>")
@guarded
def execution_detail(client, store, scope, context_id, run_id, result_id):
    context = store.get(scope, context_id)
    if not any(item["runId"] == run_id and item["resultId"] == result_id
               for record in context["records"].values() for snapshot in record.get("snapshots", {}).values()
               for item in snapshot.get("executions", [])):
        raise ValueError("Execution is not part of a saved tracker snapshot.")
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
