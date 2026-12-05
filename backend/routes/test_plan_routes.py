import logging
import re
import time
from urllib.parse import parse_qs, urlparse
from uuid import UUID

import requests
from flask import Blueprint, after_this_request, jsonify, request

from services.ado_session import NOT_CONNECTED_MESSAGE, ado_session_generation, get_ado_client

test_plans_bp = Blueprint("test_plans", __name__, url_prefix="/api/test-plans")
_verified_testers = {}
_suite_mappings = {}
_logger = logging.getLogger(__name__)


def parse_test_plan_url(value: str) -> tuple[int, int]:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Invalid URL. Paste an Azure DevOps Test Plan URL.")
    try:
        parsed = urlparse(value.strip())
        normalized_path = parsed.path.rstrip("/")
        valid_view = any(normalized_path.endswith(f"/_testPlans/{view}") for view in ("define", "execute", "charts"))
        valid = (parsed.scheme in {"http", "https"} and parsed.hostname
                 and not parsed.username and not parsed.password and valid_view)
        parsed.port
        if not valid or any(char.isspace() for char in value.strip()):
            raise ValueError()
        query = parse_qs(parsed.query, keep_blank_values=True)
    except ValueError:
        raise ValueError(
            "Invalid URL. Paste an Azure DevOps Test Plan Define, Execute or Charts URL containing planId and suiteId."
        ) from None
    ids = []
    for name in ("planId", "suiteId"):
        values = query.get(name)
        if not values or values == [""]:
            raise ValueError(f"{name} is missing from the URL.")
        if (len(values) != 1 or not re.fullmatch(r"[0-9]{1,10}", values[0])
                or not 0 < int(values[0]) <= 2147483647):
            raise ValueError(f"{name} must be a single positive numeric ID (32-bit integer).")
        ids.append(int(values[0]))
    return tuple(ids)


@test_plans_bp.post("/read-suite")
def read_suite():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "Request must be a JSON object containing url."}), 400
    try:
        plan_id, suite_id = parse_test_plan_url(payload.get("url"))
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    generation = ado_session_generation()
    try:
        client = get_ado_client()
        points = client.read_test_points(plan_id, suite_id)
        suite_name = client.read_test_suite_name(plan_id, suite_id)
        plan_name = client.read_test_plan_name(plan_id)
    except RuntimeError:
        return jsonify({"error": NOT_CONNECTED_MESSAGE}), 400
    except requests.Timeout:
        return jsonify({"error": "Azure DevOps API timed out. Please try again."}), 504
    except requests.HTTPError as error:
        status = error.response.status_code if error.response is not None else None
        if status in (401, 403):
            message = "Azure DevOps authentication or access failed. Check the configured PAT and Test Management read permission."
        elif status == 404:
            message = "Test plan or suite not found in the configured ADO organization/project, or access is unavailable."
        else:
            message = "Azure DevOps REST API failed. Please try again."
        return jsonify({"error": message}), status if status in (401, 403, 404) else 502
    except Exception:
        return jsonify({"error": "Azure DevOps REST API failed or returned an invalid response. Please try again."}), 502
    if generation != ado_session_generation():
        return jsonify({"error": "ADO session changed. Reload the suite."}), 409
    for key in list(_suite_mappings):
        if key[0] != generation:
            del _suite_mappings[key]
    _suite_mappings[(generation, plan_id, suite_id)] = {
        point["testPointId"]: (point["testCaseId"], str(point.get("configurationId")))
        for point in points if point.get("testPointId") is not None
    }
    passed = sum(point["outcome"] == "Passed" for point in points)
    failed = sum(point["outcome"] == "Failed" for point in points)
    return jsonify({
        "planId": plan_id, "planName": plan_name, "suiteId": suite_id, "suiteName": suite_name,
        "sessionGeneration": generation,
        "summary": {"total": len(points), "passed": passed, "failed": failed,
                    "other": len(points) - passed - failed},
        "testPoints": points,
        "message": "Test suite loaded." if points else "This suite contains no test points.",
    })


@test_plans_bp.post("/verify-tester")
def verify_tester():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "Request must be a JSON object."}), 400
    email = payload.get("email")
    generation = ado_session_generation()
    try:
        client = get_ado_client()
        identity = client.verify_tester_identity(str(email or ""))
    except RuntimeError:
        return jsonify({"error": NOT_CONNECTED_MESSAGE}), 400
    except requests.Timeout:
        return jsonify({"error": "Azure DevOps identity lookup timed out. Please try again."}), 504
    except requests.ConnectionError:
        return jsonify({"error": "Unable to reach Azure DevOps. Check your network connection."}), 503
    except requests.HTTPError as error:
        status = error.response.status_code if error.response is not None else None
        if status in (401, 403):
            return jsonify({"error": "Azure DevOps authentication or access failed. Check the configured PAT and identity read permission."}), status
        return jsonify({"error": "Azure DevOps identity lookup failed. Please try again."}), 502
    except LookupError as error:
        return jsonify({"error": str(error)}), 404
    except ValueError:
        return jsonify({"error": "Enter a valid email address; Azure DevOps must return a valid tester identity GUID."}), 400
    except Exception:
        return jsonify({"error": "Azure DevOps identity lookup failed. Please try again."}), 502
    if generation != ado_session_generation():
        return jsonify({"error": "ADO session changed. Verify the tester again."}), 409
    normalized_email = str(email or "").strip().lower()
    for key in list(_verified_testers):
        if key[0] != generation:
            del _verified_testers[key]
    _verified_testers[(generation, normalized_email)] = identity
    return jsonify({"identity": identity, "sessionGeneration": generation})


def _assignment_error(error: Exception) -> str:
    if isinstance(error, requests.HTTPError):
        status = error.response.status_code if error.response is not None else None
        return {
            400: "Invalid tester GUID, Test Point IDs, or assignment payload.",
            401: "ADO authentication failed. Reconnect with a valid PAT.",
            403: "Access denied. Test Management Read & Write permission is required.",
            404: "Test Plan, suite, or Test Point not found in the connected project.",
            413: "Azure DevOps rejected the assignment payload size.",
            429: "Azure DevOps rate limit reached. Retry after the server-specified delay.",
        }.get(status, "Azure DevOps server failure; assignments require verification.")
    if isinstance(error, requests.Timeout):
        return "Assignment timed out; the server may have applied some updates."
    if isinstance(error, requests.ConnectionError):
        return "Network failure; the server-side assignment outcome is uncertain."
    return "Azure DevOps returned invalid assignment data."


def _positive_id(value) -> int:
    if isinstance(value, bool) or not re.fullmatch(r"[0-9]{1,10}", str(value)):
        raise ValueError("IDs must be positive 32-bit integers.")
    result = int(value)
    if not 0 < result <= 2147483647:
        raise ValueError("IDs must be positive 32-bit integers.")
    return result


@test_plans_bp.post("/assign-tester")
def assign_tester():
    started = time.monotonic()
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "Request must be a JSON object."}), 400
    try:
        plan_id = _positive_id(payload.get("planId"))
        suite_id = _positive_id(payload.get("suiteId"))
        raw_targets = payload.get("targets")
        if not isinstance(raw_targets, list) or not raw_targets:
            raise ValueError("At least one Test Point must be selected.")
        targets = {}
        for target in raw_targets:
            if not isinstance(target, dict):
                raise ValueError("Invalid Test Point selection.")
            normalized = {
                "testPointId": _positive_id(target.get("testPointId")),
                "testCaseId": _positive_id(target.get("testCaseId")),
                "configurationId": target.get("configurationId"),
            }
            point_id = normalized["testPointId"]
            if point_id in targets and targets[point_id] != normalized:
                raise ValueError("Conflicting mappings for the same Test Point.")
            targets[point_id] = normalized
        email = payload.get("email")
        identity_id = str(UUID(payload.get("identityId")))
        if not isinstance(email, str):
            raise ValueError("A verified tester email is required.")
    except (ValueError, TypeError, AttributeError) as error:
        return jsonify({"error": str(error) if isinstance(error, ValueError) else "Invalid assignment request."}), 400
    generation = ado_session_generation()
    verified = _verified_testers.get((generation, email.strip().lower()))
    if (not verified or str(verified.get("id", "")).lower() != identity_id
            or payload.get("sessionGeneration") != generation):
        return jsonify({"error": "ADO context or verified identity changed. Reload the suite and verify again."}), 409
    mappings = _suite_mappings.get((generation, plan_id, suite_id), {})
    for point_id, target in targets.items():
        if mappings.get(point_id) != (target["testCaseId"], str(target["configurationId"])):
            return jsonify({"error": "Selected Test Point mapping is missing or changed. Reload the suite."}), 409
    try:
        client = get_ado_client()
    except RuntimeError:
        return jsonify({"error": NOT_CONNECTED_MESSAGE}), 400
    if generation != ado_session_generation():
        return jsonify({"error": "ADO session changed. Reload the suite and verify again."}), 409
    assignment_session = requests.Session()
    client.assignment_session = assignment_session

    @after_this_request
    def close_assignment_session(response):
        assignment_session.close()
        return response

    diagnostics = {
        "patchRequests": 0, "verificationGetRequests": 0, "batches": 0, "retries": 0,
        "duplicateIdsRemoved": len(raw_targets) - len(targets),
        "selectedCases": len({target["testCaseId"] for target in targets.values()}),
        "patchMs": 0, "verificationMs": 0,
        "targetedPoints": len(targets), "alreadyAssignedSkipped": 0,
    }
    errors = {}

    def update_batch(point_ids, retry=0):
        diagnostics["patchRequests"] += 1
        patch_started = time.monotonic()
        try:
            response = client.assign_test_points_tester(plan_id, suite_id, point_ids, identity_id)
            diagnostics["patchMs"] += round((time.monotonic() - patch_started) * 1000)
            _logger.info("[AssignTester] Bulk PATCH status=%s points=%d",
                         response.get("httpStatus", 200), len(point_ids))
        except (requests.RequestException, ValueError) as error:
            diagnostics["patchMs"] += round((time.monotonic() - patch_started) * 1000)
            status = error.response.status_code if isinstance(error, requests.HTTPError) and error.response is not None else None
            _logger.warning("[AssignTester] Bulk PATCH status=%s points=%d error=%s",
                            status, len(point_ids), _assignment_error(error))
            # Only an explicit payload-size rejection warrants splitting.
            if status == 413 and len(point_ids) > 1:
                middle = len(point_ids) // 2
                update_batch(point_ids[:middle])
                update_batch(point_ids[middle:])
                return
            if status == 429 and retry < 2:
                delay = _retry_delay(error.response, retry)
                if delay is not None:
                    time.sleep(delay)
                    diagnostics["retries"] += 1
                    update_batch(point_ids, retry + 1)
                    return
            for point_id in point_ids:
                errors[point_id] = _assignment_error(error)
            # Ambiguous timeouts/5xx are never blindly resent.
        diagnostics["batches"] += 1

    update_batch(list(targets))
    fresh = []
    verification_error = None
    verification_started = time.monotonic()
    for attempt in range(2):
        try:
            fresh = client.verify_bulk_test_point_assignment(
                plan_id, suite_id, list(targets), diagnostics=diagnostics,
            )
            break
        except (requests.RequestException, ValueError, KeyError, TypeError) as error:
            verification_error = "Fresh Azure DevOps verification failed; assignment is unverified."
            if isinstance(error, requests.HTTPError) and error.response is not None:
                status = error.response.status_code
                if status not in (429, 502, 503, 504):
                    verification_error = _assignment_error(error)
                    break
                delay = _retry_delay(error.response, attempt)
            elif isinstance(error, (requests.Timeout, requests.ConnectionError)):
                delay = 1
            else:
                break
            if attempt == 0 and delay is not None:
                diagnostics["retries"] += 1
                time.sleep(delay)
            else:
                break
    diagnostics["verificationMs"] = round((time.monotonic() - verification_started) * 1000)
    partial_points = diagnostics.pop("_partialPoints", [])
    if not fresh and partial_points:
        try:
            fresh = client._format_test_points(partial_points, {}, resolve_titles=False)
        except (ValueError, KeyError, TypeError):
            _logger.warning("[AssignTester] Partial verification data contains invalid Test Point records.")
    fresh_by_id = {
        point["testPointId"]: point for point in fresh if point["testPointId"] in targets
    }
    fresh = list(fresh_by_id.values())
    categories = {"assigned": [], "alreadyAssigned": [], "failed": [], "unverified": []}
    for point_id, target in targets.items():
        point = fresh_by_id.get(point_id)
        result = {**target}
        if point is None or point.get("testerKnown") is not True:
            category = "unverified"
            result["error"] = verification_error or "Test Point tester information is missing from fresh ADO data."
        elif target["configurationId"] is not None and point.get("configurationKnown") is False:
            category = "unverified"
            result["error"] = "Test Point configuration is missing from fresh ADO data."
        elif (point["testCaseId"] != target["testCaseId"]
              or (target["configurationId"] is not None
                  and str(point["configurationId"]) != str(target["configurationId"]))):
            category = "failed"
            result["error"] = "Fresh Test Point mapping does not match the selected case/configuration."
        elif str(point.get("testerId") or "").lower() == identity_id:
            category = "assigned"
        else:
            category = "failed"
            result["error"] = errors.get(point_id, "Azure DevOps did not persist the expected tester assignment.")
            _logger.warning("[AssignTester] Tester mismatch point=%d case=%d", point_id, target["testCaseId"])
        result["status"] = category
        categories[category].append(result)
    counts = {name: len(items) for name, items in categories.items()}
    counts.update(targeted=len(targets), elapsedMs=round((time.monotonic() - started) * 1000))
    complete = not counts["failed"] and not counts["unverified"]
    message = "Assignment completed successfully." if complete else "Assignment verification incomplete or failed."
    _logger.info(
        "[AssignTester] plan=%d suite=%d targeted=%d counts=%s diagnostics=%s",
        plan_id, suite_id, len(targets), counts, diagnostics,
    )
    return jsonify({
        "message": message, "identity": verified, **categories, "counts": counts,
        "diagnostics": diagnostics, "testPoints": fresh,
        "planId": plan_id, "suiteId": suite_id, "sessionGeneration": generation,
    }), 200 if complete else 207


def _retry_delay(response, attempt):
    """Bound automatic waits; long Retry-After instructions require a later manual retry."""
    from email.utils import parsedate_to_datetime
    from datetime import datetime, timezone

    value = response.headers.get("Retry-After")
    if value:
        try:
            delay = float(value)
        except ValueError:
            try:
                delay = (parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds()
            except (ValueError, TypeError):
                return None
        return max(0, delay) if delay <= 10 else None
    return 2 ** attempt
