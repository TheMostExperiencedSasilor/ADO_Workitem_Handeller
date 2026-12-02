import re
from urllib.parse import parse_qs, urlparse

import requests
from flask import Blueprint, jsonify, request

from services.ado_session import NOT_CONNECTED_MESSAGE, get_ado_client

test_plans_bp = Blueprint("test_plans", __name__, url_prefix="/api/test-plans")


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
    return jsonify({"identity": identity})


@test_plans_bp.post("/assign-tester")
def assign_tester():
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
            continue
        seen.add(point_id)
        normalized_targets.append({"testPointId": point_id, "testCaseId": case_id})

    email = payload.get("email")
    try:
        client = get_ado_client()
        identity = client.verify_tester_identity(str(email or ""))
        current_points = client.read_test_points(plan_id, suite_id)
        point_by_id = {
            int(point["testPointId"]): point
            for point in current_points
            if point.get("testPointId") is not None
        }
        for target in normalized_targets:
            point = point_by_id.get(target["testPointId"])
            if point is None:
                raise LookupError("A selected Test Point no longer belongs to the loaded Test Plan and Test Suite.")
            if int(point["testCaseId"]) != target["testCaseId"]:
                raise LookupError("The selected Test Point no longer matches its Test Case.")

        results = []
        failed = []
        for target in normalized_targets:
            try:
                client.assign_test_point_tester(
                    plan_id,
                    suite_id,
                    target["testPointId"],
                    identity["id"],
                )
                results.append({
                    "testPointId": target["testPointId"],
                    "testCaseId": target["testCaseId"],
                    "status": "assigned",
                })
            except Exception as error:
                failed.append({
                    "testPointId": target["testPointId"],
                    "testCaseId": target["testCaseId"],
                    "status": "failed",
                    "error": "Azure DevOps test-point update failed.",
                })
        status_code = 207 if failed and results else (500 if failed else 200)
        message = (
            f"Assigned {len(results)} of {len(normalized_targets)} Test Point(s)."
            if failed
            else f"Assigned tester to {len(results)} Test Point(s)."
        )
        return jsonify({
            "message": message,
            "identity": identity,
            "assigned": results,
            "failed": failed,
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
