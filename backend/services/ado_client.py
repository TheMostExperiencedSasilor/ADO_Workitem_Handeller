import base64
import re
import time
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import quote, unquote
from uuid import UUID

import requests

from config import AppConfig


def test_point_tester(point: dict[str, Any]) -> dict[str, Any]:
    """Read the current tester on a Test Point, independently of its executions."""
    raw_tester = point.get("tester")
    tester_known = "tester" in point and (
        raw_tester is None
        or (isinstance(raw_tester, dict) and (not raw_tester or "id" in raw_tester))
    )
    tester = raw_tester or {}
    tester_name = (
        tester.get("displayName") or tester.get("uniqueName") or tester.get("id") or ""
        if isinstance(tester, dict) else str(tester)
    )
    if tester_name == "00000000-0000-0000-0000-000000000000":
        tester_name = ""
    identity = tester if isinstance(tester, dict) else {}
    email = identity.get("uniqueName") or ""
    return {"tester": tester_name, "testerId": identity.get("id"),
            "testerKnown": tester_known, "testerEmail": email if isinstance(email, str) and "@" in email else ""}


class AdoClient:
    def __init__(self, config: AppConfig) -> None:
        self.config = config
        self.assignment_session: requests.Session | None = None
        self.config.require_ado()
        token = f":{self.config.ado_pat}".encode("utf-8")
        encoded_token = base64.b64encode(token).decode("utf-8")
        self.headers = {
            "Authorization": f"Basic {encoded_token}",
            "Accept": "application/json",
        }
        self.json_headers = {
            **self.headers,
            "Content-Type": "application/json",
        }
        # Accept a plain name or a project path copied from an ADO URL.
        # Decode once, then encode as one path segment; never turn + into a space.
        self.project_path = quote(unquote(self.config.ado_project), safe="")
        self.base_url = (
            f"https://dev.azure.com/{self.config.ado_organization}/"
            f"{self.project_path}"
        )

    def test_connection(self) -> dict[str, Any]:
        url = (
            f"https://dev.azure.com/{self.config.ado_organization}/"
            f"_apis/projects/{self.project_path}"
        )
        response = requests.get(
            url,
            headers=self.headers,
            params={"api-version": self.config.ado_api_version},
            timeout=30,
        )
        response.raise_for_status()
        # Some gateways and failed sign-ins return HTML/text with HTTP 200.
        # Never surface the resulting JSON parser exception to users.
        if "application/json" not in response.headers.get("Content-Type", "").lower():
            raise ValueError("Unexpected Azure DevOps response format.")
        data = response.json()
        if not isinstance(data, dict) or not data.get("id") or not data.get("name"):
            raise ValueError("Unexpected Azure DevOps project response.")
        return {
            "id": data.get("id"),
            "name": data.get("name"),
            "state": data.get("state"),
        }

    def read_work_items(self, ids: list[int]) -> list[dict[str, Any]]:
        if not ids:
            return []

        id_text = ",".join(str(item_id) for item_id in ids)
        url = f"{self.base_url}/_apis/wit/workitems"
        response = requests.get(
            url,
            headers=self.headers,
            params={
                "ids": id_text,
                "$expand": "all",
                "api-version": self.config.ado_api_version,
            },
            timeout=30,
        )
        response.raise_for_status()
        return response.json().get("value", [])

    def _read_test_plan_pages(
        self, path: str, diagnostics: dict | None = None, test_point_ids: list[int] | None = None,
    ) -> list[dict[str, Any]]:
        """Follow ADO continuation headers without following payload URLs."""
        params = {"api-version": self.config.ado_api_version}
        if path.rsplit("/", 1)[-1].casefold() in {"testpoint", "testcase"}:
            params.update(isRecursive="false", returnIdentityRef="true")
        if test_point_ids:
            filtered = {**params, "testPointIds": ",".join(map(str, test_point_ids))}
            prepared = requests.Request(
                "GET", f"{self.base_url}/_apis/testplan/{path}", params=filtered,
            ).prepare()
            # Stay below common proxy URL limits; otherwise read the suite with pagination.
            if prepared.url is not None and len(prepared.url) <= 1800:
                params = filtered
        items = []
        seen_tokens = set()
        while True:
            if diagnostics is not None:
                diagnostics["verificationGetRequests"] += 1
            http = self.assignment_session or requests
            response = http.get(
                f"{self.base_url}/_apis/testplan/{path}",
                headers={**self.headers, "Cache-Control": "no-cache"} if diagnostics is not None else self.headers,
                params=dict(params), timeout=30,
                allow_redirects=False,
            )
            response.raise_for_status()
            if response.status_code != 200:
                raise ValueError("Unexpected Azure DevOps response.")
            data = response.json()
            if not isinstance(data, dict) or not isinstance(data.get("value"), list):
                raise ValueError("Invalid Azure DevOps response.")
            items.extend(data["value"])
            if diagnostics is not None:
                diagnostics.setdefault("_partialPoints", []).extend(data["value"])
            token = response.headers.get("x-ms-continuationtoken")
            if not token:
                return items
            if token in seen_tokens:
                raise ValueError("Repeated Azure DevOps continuation token.")
            seen_tokens.add(token)
            params["continuationToken"] = token

    def read_test_plan_name(self, plan_id: int) -> str:
        response = requests.get(
            f"{self.base_url}/_apis/testplan/Plans/{plan_id}",
            headers=self.headers,
            params={"api-version": self.config.ado_api_version},
            timeout=30,
            allow_redirects=False,
        )
        response.raise_for_status()
        if response.status_code != 200:
            raise ValueError("Unexpected Azure DevOps response.")
        data = response.json()
        name = data.get("name") if isinstance(data, dict) else None
        if not isinstance(name, str) or not name.strip():
            raise ValueError("Invalid Azure DevOps test plan response.")
        return name.strip()

    def read_test_suite_name(self, plan_id: int, suite_id: int) -> str:
        response = requests.get(
            f"{self.base_url}/_apis/testplan/Plans/{plan_id}/Suites/{suite_id}",
            headers=self.headers,
            params={"api-version": self.config.ado_api_version},
            timeout=30,
            allow_redirects=False,
        )
        response.raise_for_status()
        if response.status_code != 200:
            raise ValueError("Unexpected Azure DevOps response.")
        data = response.json()
        name = data.get("name") if isinstance(data, dict) else None
        if not isinstance(name, str) or not name.strip():
            raise ValueError("Invalid Azure DevOps test suite response.")
        return name.strip()

    def verify_tester_identity(self, email: str) -> dict[str, Any]:
        normalized = email.strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", normalized):
            raise ValueError("Enter a valid tester email address.")

        response = requests.get(
            f"https://vssps.dev.azure.com/{self.config.ado_organization}/"
            f"_apis/graph/users",
            headers=self.headers,
            params={"api-version": "7.1-preview.1", "search": normalized},
            timeout=30,
            allow_redirects=False,
        )
        response.raise_for_status()
        data = response.json()
        values = data.get("value", []) if isinstance(data, dict) else []
        if not isinstance(values, list):
            raise ValueError("Invalid Azure DevOps identity response.")

        matches = []
        for item in values:
            if not isinstance(item, dict):
                continue
            candidates = (
                item.get("mailAddress"),
                item.get("principalName"),
                item.get("uniqueName"),
            )
            if any(
                isinstance(candidate, str) and candidate.strip().lower() == normalized
                for candidate in candidates
            ):
                matches.append(item)

        if not matches:
            raise LookupError("No Azure DevOps identity found for this email address.")
        if len(matches) > 1:
            raise LookupError("Multiple Azure DevOps identities match this email address.")

        identity = matches[0]
        subject_kind = str(identity.get("subjectKind") or "").lower()
        descriptor = str(identity.get("descriptor") or "").lower()
        if subject_kind in {"group", "aadgroup", "vssgp"} or descriptor.startswith(("aadgp.", "vssgp.")):
            raise LookupError("The matching identity is a group, not an individual tester.")
        if identity.get("isDeleted") is True or identity.get("disabled") is True:
            raise LookupError("The matching Azure DevOps identity is inactive.")

        # Graph originId is the provider (e.g. Entra) ID, not an ADO IdentityRef ID.
        subject_descriptor = identity.get("descriptor")
        if not isinstance(subject_descriptor, str) or not subject_descriptor.strip():
            raise ValueError("Azure DevOps returned an identity without a usable descriptor.")
        storage_response = requests.get(
            f"https://vssps.dev.azure.com/{self.config.ado_organization}/"
            f"_apis/graph/storagekeys/{quote(subject_descriptor, safe='')}",
            headers=self.headers, params={"api-version": "7.1"}, timeout=30,
            allow_redirects=False,
        )
        storage_response.raise_for_status()
        storage_data = storage_response.json()
        try:
            identity_id = str(UUID(storage_data["value"]))
        except (KeyError, TypeError, ValueError, AttributeError):
            raise ValueError("Azure DevOps returned an invalid tester identity GUID.") from None
        display_name = identity.get("displayName") or identity.get("principalName") or normalized
        email_address = identity.get("mailAddress") or identity.get("principalName") or normalized
        return {
            "id": identity_id.strip(),
            "displayName": str(display_name).strip(),
            "email": str(email_address).strip(),
            "descriptor": identity.get("descriptor"),
        }

    def assign_test_points_tester(
        self,
        plan_id: int,
        suite_id: int,
        point_ids: list[int],
        identity_id: str,
    ) -> dict[str, Any]:
        if not point_ids or any(
            not isinstance(point_id, int) or isinstance(point_id, bool) or not 0 < point_id <= 2147483647
            for point_id in point_ids
        ):
            raise ValueError("Valid positive Test Point IDs are required.")
        unique_ids = list(dict.fromkeys(point_ids))
        try:
            identity_id = str(UUID(identity_id))
        except (ValueError, TypeError, AttributeError):
            raise ValueError("A verified Azure DevOps tester identity GUID is required.") from None

        http = self.assignment_session or requests
        response = http.patch(
            f"{self.base_url}/_apis/testplan/Plans/{int(plan_id)}/Suites/{int(suite_id)}"
            "/TestPoint",
            headers=self.json_headers,
            params={
                "api-version": self.config.ado_api_version,
                "includePointDetails": "false",
                "returnIdentityRef": "true",
            },
            json=[
                {"id": point_id, "tester": {"id": identity_id.strip()}}
                for point_id in unique_ids
            ],
            timeout=30,
            allow_redirects=False,
        )
        response.raise_for_status()
        if response.status_code != 200:
            raise ValueError("Unexpected Azure DevOps bulk test-point status.")
        data = response.json()
        if isinstance(data, dict) and isinstance(data.get("value"), list):
            data = data["value"]
        if not isinstance(data, list):
            raise ValueError("Unexpected Azure DevOps bulk test-point response.")
        return {"value": data, "requestedIds": unique_ids, "httpStatus": response.status_code}

    def verify_bulk_test_point_assignment(
        self,
        plan_id: int,
        suite_id: int,
        point_ids: list[int],
        diagnostics: dict | None = None,
    ) -> list[dict[str, Any]]:
        requested = set(int(point_id) for point_id in point_ids)
        points = self._read_test_plan_pages(
            f"Plans/{int(plan_id)}/Suites/{int(suite_id)}/TestPoint",
            diagnostics=diagnostics,
            test_point_ids=list(requested),
        )
        return [
            point for point in self._format_test_points(points, {}, resolve_titles=False)
            if point["testPointId"] in requested
        ]

    def read_test_points(self, plan_id: int, suite_id: int) -> list[dict[str, Any]]:
        """Return one row per point (including multiple configurations per case)."""
        path = f"Plans/{plan_id}/Suites/{suite_id}"
        points = self._read_test_plan_pages(f"{path}/TestPoint")
        if not points:
            return []

        # Order belongs to suite membership, not the point ID or work item ID.
        cases = self._read_test_plan_pages(f"{path}/TestCase")
        orders = {}
        for case in cases:
            case_id = int(case["workItem"]["id"])
            order = case.get("order")
            if isinstance(order, int) and not isinstance(order, bool):
                orders[case_id] = order

        return self._format_test_points(points, orders)

    def _format_test_points(
        self, points: list[dict[str, Any]], orders: dict[int, int], resolve_titles: bool = True,
    ) -> list[dict[str, Any]]:
        rows = []
        for point in points:
            reference = point["testCaseReference"]
            case_id = int(reference["id"])
            point_id = point.get("id")
            raw_outcome = (point.get("results") or {}).get("outcome") or "unspecified"
            outcome = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", raw_outcome).replace("_", " ").title()
            if outcome in {"None", "Not Executed", "Not Run"}:
                outcome = "Not Run"
            configuration = point.get("configuration") or {}
            configuration_id = configuration.get("id") if isinstance(configuration, dict) else None
            configuration_name = (
                configuration.get("name") or configuration.get("id") or ""
                if isinstance(configuration, dict)
                else str(configuration)
            )
            rows.append({
                "testCaseId": case_id,
                "testPointId": int(point_id) if point_id is not None else None,
                "title": reference.get("name") or "",
                "outcome": outcome,
                "outcomeKnown": isinstance(point.get("results"), dict) and "outcome" in point["results"],
                **test_point_tester(point),
                "configurationId": configuration_id,
                "configuration": str(configuration_name),
                "configurationKnown": "configuration" in point,
                "order": orders.get(case_id),
            })

        missing_ids = list(dict.fromkeys(
            row["testCaseId"] for row in rows if resolve_titles and not row["title"]
        ))
        titles = {}
        # The work-item list API accepts at most 200 IDs per request.
        for start in range(0, len(missing_ids), 200):
            for item in self.read_work_items(missing_ids[start:start + 200]):
                titles[int(item["id"])] = item.get("fields", {}).get("System.Title", "")
        for row in rows:
            if not row["title"]:
                row["title"] = titles.get(row["testCaseId"]) or "Title unavailable"

        # Sort known orders in place; rows without Order retain their API positions.
        ordered = iter(sorted(
            (row for row in rows if row["order"] is not None),
            key=lambda row: row["order"],
        ))
        return [next(ordered) if row["order"] is not None else row for row in rows]

    def read_test_point_mappings(self, plan_id: int, suite_id: int) -> list[dict[str, Any]]:
        """Return stable point identity needed when publishing ADO Test Runs."""
        points = self._read_test_plan_pages(f"Plans/{plan_id}/Suites/{suite_id}/TestPoint")
        mappings: list[dict[str, Any]] = []
        for point in points:
            reference = point.get("testCaseReference") or {}
            point_id = point.get("id")
            case_id = reference.get("id")
            if point_id is None or case_id is None:
                continue
            tester = point.get("tester") or {}
            tester_name = (
                tester.get("displayName") or tester.get("uniqueName") or ""
                if isinstance(tester, dict)
                else str(tester)
            )
            configuration = point.get("configuration") or {}
            configuration_name = (
                configuration.get("name") or configuration.get("id") or ""
                if isinstance(configuration, dict)
                else str(configuration)
            )
            mappings.append({
                "testPointId": int(point_id),
                "testCaseId": int(case_id),
                "tester": str(tester_name),
                "configuration": str(configuration_name),
            })
        return mappings

    def create_test_run(
        self,
        plan_id: int,
        name: str,
        point_ids: list[int],
        automated: bool = True,
    ) -> dict[str, Any]:
        unique_point_ids = list(dict.fromkeys(int(point_id) for point_id in point_ids if int(point_id) > 0))
        if not unique_point_ids:
            raise ValueError("At least one test point is required to create a test run.")
        response = requests.post(
            f"{self.base_url}/_apis/test/runs",
            headers=self.json_headers,
            params={"api-version": self.config.ado_api_version},
            json={
                "name": name,
                "plan": {"id": str(plan_id)},
                "pointIds": unique_point_ids,
                "automated": bool(automated),
                "state": "InProgress",
            },
            timeout=30,
        )
        response.raise_for_status()
        return response.json()

    def _get_test_history_page(self, path, params):
        """Read one page, retrying short throttles and transient upstream failures."""
        for attempt in range(3):
            try:
                response = requests.get(
                    f"{self.base_url}/_apis/test/{path}", headers=self.headers,
                    params={"api-version": self.config.ado_api_version, **params},
                    timeout=30, allow_redirects=False,
                )
            except (requests.ConnectionError, requests.Timeout):
                if attempt == 2:
                    raise
                time.sleep(2 ** attempt)
                continue
            if attempt < 2 and response.status_code in {429, 500, 502, 503, 504}:
                delay = response.headers.get("Retry-After")
                try:
                    seconds = int(delay) if delay else 2 ** attempt
                except ValueError:
                    try:
                        seconds = (parsedate_to_datetime(delay) - datetime.now(timezone.utc)).total_seconds()
                    except (TypeError, ValueError):
                        seconds = 2 ** attempt
                if seconds <= 10:
                    time.sleep(max(0, seconds))
                    continue
            response.raise_for_status()
            if response.status_code != 200:
                raise ValueError("Unexpected Azure DevOps test history response.")
            data = response.json()
            values = data.get("value") if isinstance(data, dict) else None
            if not isinstance(values, list) or any(not isinstance(item, dict) for item in values):
                raise ValueError("Invalid Azure DevOps test history response.")
            return values, response.headers.get("x-ms-continuationtoken")

    def list_test_runs_for_plan(self, plan_id: int, start: datetime, end: datetime):
        """Query by run modification time and use ADO's opaque continuation tokens."""
        runs = {}
        while start < end:
            stop = min(start + timedelta(days=7), end)
            params = {"planIds": plan_id, "$top": 100,
                      "minLastUpdatedDate": start.isoformat(), "maxLastUpdatedDate": stop.isoformat()}
            tokens = set()
            while True:
                page, token = self._get_test_history_page("runs", params)
                for run in page:
                    run_id = int(run.get("id") or 0)
                    if run_id <= 0:
                        raise ValueError("Azure DevOps returned an invalid test run ID.")
                    runs[run_id] = run
                if not token:
                    break
                if token in tokens:
                    raise ValueError("Repeated Azure DevOps continuation token.")
                tokens.add(token)
                params["continuationToken"] = token
            start = stop
        return runs.values()

    def list_test_results(self, run_id: int) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        skip = 0
        pages = set()
        while True:
            values, _ = self._get_test_history_page(f"Runs/{int(run_id)}/results", {"$skip": skip, "$top": 1000})
            items.extend(values)
            if len(values) < 1000:
                return items
            page_ids = tuple(str(result.get("id")) for result in values)
            if page_ids in pages:
                raise ValueError("Repeated Azure DevOps test results page.")
            pages.add(page_ids)
            skip += len(values)

    def update_test_results(
        self,
        run_id: int,
        updates: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        updated: list[dict[str, Any]] = []
        for start in range(0, len(updates), 200):
            batch = updates[start:start + 200]
            response = requests.patch(
                f"{self.base_url}/_apis/test/Runs/{int(run_id)}/results",
                headers=self.json_headers,
                params={"api-version": self.config.ado_api_version},
                json=batch,
                timeout=30,
            )
            response.raise_for_status()
            data = response.json()
            values = data.get("value", []) if isinstance(data, dict) else []
            if isinstance(values, list):
                updated.extend(values)
        return updated

    def update_test_run(self, run_id: int, fields: dict[str, Any]) -> dict[str, Any]:
        response = requests.patch(
            f"{self.base_url}/_apis/test/runs/{int(run_id)}",
            headers=self.json_headers,
            params={"api-version": self.config.ado_api_version},
            json=fields,
            timeout=30,
        )
        response.raise_for_status()
        return response.json()
