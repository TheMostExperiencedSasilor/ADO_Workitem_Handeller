import re
import logging
import time
from urllib.parse import parse_qs, urlparse

import requests
from flask import Blueprint, jsonify, request

from services.ado_session import (
    NOT_CONNECTED_MESSAGE,
    ado_session_generation,
    get_ado_client,
)

test_plans_bp = Blueprint("test_plans", __name__, url_prefix="/api/test-plans")
_verified_testers = {}
_logger = logging.getLogger(__name__)


def parse_test_plan_url(value: str) -> tuple[int, int]:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Invalid URL. Paste an Azure DevOps Test Plan URL.")
    try:
        parsed = urlparse(value.strip())
        normalized_path = parsed.path.rstrip("/")
        valid_view = any(normalized_path.endswith(f"/_testPlans/{view}") for view in ("define", "execute", "charts"))
        valid = (parsed.scheme in {"http", "https"} and parsed.hostname
                 and not parsed.username and not parsed.password
                 and valid_view)
        parsed.port  # Validate malformed ports too.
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
    try:
        client = get_ado_client()
        points = client.read_test_points(plan_id, suite_id)
        suite_name = client.read_test_suite_name(plan_id, suite_id)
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
        # Never forward upstream bodies, URLs, headers or exception text to the browser.
        return jsonify({"error": "Azure DevOps REST API failed or returned an invalid response. Please try again."}), 502
    passed = sum(point["outcome"] == "Passed" for point in points)
    failed = sum(point["outcome"] == "Failed" for point in points)
    return jsonify({
        "planId": plan_id, "suiteId": suite_id, "suiteName": suite_name,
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
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception:
        return jsonify({"error": "Azure DevOps identity lookup failed. Please try again."}), 502
    normalized_email = str(email or "").strip().lower()
    _verified_testers[(ado_session_generation(), normalized_email)] = identity
    return jsonify({"identity": identity})


@test_plans_bp.post("/assign-tester")
def assign_tester():
    started = time.monotonic()
    diagnostics = {
        "patchRequests": 0,
        "verificationGetRequests": 0,
        "batches": 0,
        "retries": 0,
        "selectedCases": 0,
        "targetedPoints": 0,
        "duplicateIdsRemoved": 0,
        "alreadyAssignedSkipped": 0,
    }
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "Request must be a JSON object."}), 400
    try:
        plan_id = int(payload.get("planId"))
        suite_id = int(payload.get("suiteId"))
        if plan_id <= 0 or suite_id <= 0:
            raise ValueError()
    except (TypeError, ValueError, OverflowError):
        return jsonify({"error": "A valid Test Plan ID and Test Suite ID are required."}), 400

    targets = payload.get("targets")
    if not isinstance(targets, list) or not targets:
        return jsonify({"error": "At least one Test Point must be selected."}), 400
    normalized_targets = []
    seen = set()
    for target in targets:
        if not isinstance(target, dict):
            return jsonify({"error": "Invalid Test Point selection."}), 400
        try:
            point_id = int(target.get("testPointId"))
            case_id = int(target.get("testCaseId"))
        except (TypeError, ValueError, OverflowError):
            return jsonify({"error": "Each selected Test Point must include valid Test Point and Test Case IDs."}), 400
        if point_id <= 0 or case_id <= 0:
            return jsonify({"error": "Each selected Test Point must include valid Test Point and Test Case IDs."}), 400
        if point_id in seen:
            diagnostics["duplicateIdsRemoved"] += 1
            continue
        seen.add(point_id)
        normalized_targets.append({
            "testPointId": point_id,
            "testCaseId": case_id,
            "currentTesterId": target.get("currentTesterId"),
        })

    email = payload.get("email")
    identity_id = payload.get("identityId")
    diagnostics["targetedPoints"] = len(normalized_targets)
    diagnostics["selectedCases"] = len({target["testCaseId"] for target in normalized_targets})
    if not isinstance(email, str) or not isinstance(identity_id, str) or not identity_id.strip():
        return jsonify({"error": "A verified tester identity is required."}), 400
    verified = _verified_testers.get((ado_session_generation(), email.strip().lower()))
    if not verified or str(verified.get("id", "")).strip().lower() != identity_id.strip().lower():
        return jsonify({"error": "The tester identity changed or is no longer verified. Verify the tester again."}), 409

    try:
        client = get_ado_client()
        identity_id = str(verified["id"]).strip()
        identity_targets = []
        for target in normalized_targets:
            current = target.get("currentTesterId")
            if isinstance(current, str) and current.strip().lower() == identity_id.lower():
                diagnostics["alreadyAssignedSkipped"] += 1
            else:
                identity_targets.append(target)

        if not identity_targets:
            elapsed_ms = round((time.monotonic() - started) * 1000)
            _logger.info(
                "[AssignTester] Targeted points: %d; already assigned skipped: %d; "
                "PATCH requests: 0; verification GET requests: 0; elapsed: %dms",
                diagnostics["targetedPoints"], diagnostics["alreadyAssignedSkipped"], elapsed_ms,
            )
            return jsonify({
                "message": "All selected Test Points are already assigned to this tester.",
                "identity": verified,
                "assigned": [],
                "alreadyAssigned": [
                    {"testPointId": target["testPointId"], "testCaseId": target["testCaseId"], "status": "alreadyAssigned"}
                    for target in normalized_targets
                ],
                "failed": [],
                "unverified": [],
                "counts": {
                    "targeted": diagnostics["targetedPoints"],
                    "assigned": 0,
                    "alreadyAssigned": len(normalized_targets),
                    "failed": 0,
                    "unverified": 0,
                    "elapsedMs": elapsed_ms,
                },
                "diagnostics": {**diagnostics, "elapsedMs": elapsed_ms},
            })

        batch_limit = 500
        batches = [
            identity_targets[start:start + batch_limit]
            for start in range(0, len(identity_targets), batch_limit)
        ]
        diagnostics["batches"] = len(batches)
        assigned = {}
        failed = {}

        for batch in batches:
            point_ids = [target["testPointId"] for target in batch]
            diagnostics["patchRequests"] += 1
            try:
                result = client.assign_test_points_tester(
                    plan_id, suite_id, point_ids, identity_id,
                )
            except requests.HTTPError as error:
                status = error.response.status_code if error.response is not None else None
                for target in batch:
                    failed[target["testPointId"]] = {
                        "testPointId": target["testPointId"],
                        "testCaseId": target["testCaseId"],
                        "status": "failed",
                        "error": "Azure DevOps test-point update failed.",
                        "httpStatus": status,
                    }
                continue

            patch_points = result["value"]
            patch_by_id = {}
            for patch_point in patch_points:
                if isinstance(patch_point, dict) and patch_point.get("id") is not None:
                    patch_by_id[int(patch_point["id"])] = patch_point

            unresolved = []
            for target in batch:
                patch_point = patch_by_id.get(target["testPointId"])
                tester = patch_point.get("tester") if patch_point else None
                tester_id = tester.get("id") if isinstance(tester, dict) else None
                tester_descriptor = tester.get("descriptor") if isinstance(tester, dict) else None
                if (
                    patch_point is not None
                    and (
                        (isinstance(tester_id, str) and tester_id.strip().lower() == identity_id.lower())
                        or (isinstance(tester_descriptor, str) and tester_descriptor.strip().lower() == identity_id.lower())
                    )
                ):
                    assigned[target["testPointId"]] = {
                        "testPointId": target["testPointId"],
                        "testCaseId": target["testCaseId"],
                        "status": "assigned",
                    }
                else:
                    unresolved.append(target)

            if unresolved:
                diagnostics["verificationGetRequests"] += 1
                verification_points = client.verify_bulk_test_point_assignment(
                    plan_id,
                    suite_id,
                    [target["testPointId"] for target in unresolved],
                )
                verified_by_id = {
                    int(point["id"]): point
                    for point in verification_points
                    if point.get("id") is not None
                }
                for target in unresolved:
                    point = verified_by_id.get(target["testPointId"])
                    tester = point.get("tester") if point else None
                    tester_id = tester.get("id") if isinstance(tester, dict) else None
                    tester_descriptor = tester.get("descriptor") if isinstance(tester, dict) else None
                    if (
                        point is not None
                        and (
                            (isinstance(tester_id, str) and tester_id.strip().lower() == identity_id.lower())
                            or (isinstance(tester_descriptor, str) and tester_descriptor.strip().lower() == identity_id.lower())
                        )
                    ):
                        assigned[target["testPointId"]] = {
                            "testPointId": target["testPointId"],
                            "testCaseId": target["testCaseId"],
                            "status": "assigned",
                        }
                    else:
                        failed[target["testPointId"]] = {
                            "testPointId": target["testPointId"],
                            "testCaseId": target["testCaseId"],
                            "status": "failed",
                            "error": "Azure DevOps assignment could not be verified.",
                        }

        assigned_list = [assigned[key] for key in sorted(assigned)]
        already_list = [
            {"testPointId": target["testPointId"], "testCaseId": target["testCaseId"], "status": "alreadyAssigned"}
            for target in normalized_targets
            if isinstance(target.get("currentTesterId"), str)
            and target["currentTesterId"].strip().lower() == identity_id.lower()
        ]
        failed_list = [failed[key] for key in sorted(failed)]
        unverified = [item for item in failed_list if item["status"] == "failed"]
        elapsed_ms = round((time.monotonic() - started) * 1000)
        result_counts = {
            "targeted": diagnostics["targetedPoints"],
            "assigned": len(assigned_list),
            "alreadyAssigned": len(already_list),
            "failed": len(failed_list),
            "unverified": len(unverified),
            "elapsedMs": elapsed_ms,
        }
        status_code = 200 if not failed_list else (207 if assigned_list or already_list else 500)
        message = "Assignment completed successfully." if not failed_list else "Assignment completed with failures."

        _logger.info(
            "[AssignTester] Targeted points: %d; assigned: %d; already assigned: %d; "
            "failed: %d; duplicate IDs removed: %d; PATCH requests: %d; "
            "verification GET requests: %d; batches: %d; elapsed: %dms",
            result_counts["targeted"], result_counts["assigned"], result_counts["alreadyAssigned"],
            result_counts["failed"], diagnostics["duplicateIdsRemoved"],
            diagnostics["patchRequests"], diagnostics["verificationGetRequests"],
            diagnostics["batches"], elapsed_ms,
        )
        return jsonify({
            "message": message,
            "identity": verified,
            "assigned": assigned_list,
            "alreadyAssigned": already_list,
            "failed": failed_list,
            "unverified": unverified,
            "counts": result_counts,
            "diagnostics": {**diagnostics, "elapsedMs": elapsed_ms},
        }), status_code
    except RuntimeError:
        return jsonify({"error": NOT_CONNECTED_MESSAGE}), 400
    except requests.Timeout:
        return jsonify({"error": "Azure DevOps assignment timed out. Please try again."}), 504
    except requests.ConnectionError:
        return jsonify({"error": "Unable to reach Azure DevOps. Check your network connection."}), 503
    except requests.HTTPError as error:
        status = error.response.status_code if error.response is not None else None
        if status in (401, 403):
            return jsonify({"error": "Azure DevOps authentication or access failed. Check the configured PAT and Test Management permissions."}), status
        return jsonify({"error": "Azure DevOps assignment failed. Please try again."}), 502
    except LookupError as error:
        return jsonify({"error": str(error)}), 404
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception:
        return jsonify({"error": "Azure DevOps assignment failed. Please try again."}), 502
