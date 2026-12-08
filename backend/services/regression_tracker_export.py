"""Formatted workbook and BOM CSV generation from the already-loaded dataset."""
import csv
import re
from datetime import datetime
from io import BytesIO, StringIO

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from services.regression_tracker import STAGES
from services.test_case_browser import positive_id

COLUMNS = [("id", "ID"), ("title", "Title"), ("script", "Automation Script Name"),
           ("round1", "1st Round Result"), ("round2", "2nd Round Result"),
           ("round3", "3rd Round Result"), ("single", "Single Run"), ("manual", "Manual Run"),
           ("comments", "Comments"), ("solution", "Solution"), ("defects", "Defect")]
COLORS = {"Passed": "E2F0D9", "Failed": "FCE4D6", "Blocked": "FFF2CC",
          "Timeout": "FFF2CC", "Not Executed": "E7E6E6", "In Progress": "DDEBF7"}


def spreadsheet_safe(value):
    if isinstance(value, str) and (value.startswith(("\t", "\r", "\n"))
                                   or re.match(r"^[\s\uFEFF]*[=+\-@]", value)):
        return "'" + value
    return value


def export_rows(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("rows"), list) or not payload["rows"]:
        raise ValueError("There are no applicable results to export.")
    if len(payload["rows"]) > 20000 or type(payload.get("showRound3")) is not bool:
        raise ValueError("Invalid tracker export.")
    columns = [(key, label) for key, label in COLUMNS if key != "round3" or payload["showRound3"]]
    clean = []
    for row in payload["rows"]:
        if not isinstance(row, dict):
            raise ValueError("Invalid export row.")
        record = {"id": positive_id(row.get("id"))}
        defects = row.get("defects", [])
        if not isinstance(defects, list) or len(defects) > 50:
            raise ValueError("Invalid exported defects.")
        record["defects"] = list(dict.fromkeys(positive_id(value) for value in defects))
        for key, _ in columns:
            if key in {"id", "defects"}:
                continue
            value = row.get(key, "")
            if not isinstance(value, str) or len(value) > 30000:
                raise ValueError("Export cells must be plain text of at most 30,000 characters.")
            record[key] = value
        clean.append(record)
    return columns, clean


def filename(name, extension):
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", str(name)).strip(" .")[:100] or "Regression"
    return f"Result_Tracker_{name}_{datetime.now():%Y%m%d_%H%M%S}.{extension}"


def make_export(payload, base_url):
    columns, rows = export_rows(payload)
    fmt = payload.get("format")
    if fmt == "csv":
        output = StringIO(newline="")
        writer = csv.writer(output, lineterminator="\r\n")
        writer.writerow([label for _, label in columns])
        for row in rows:
            writer.writerow([spreadsheet_safe(", ".join(map(str, row[key])) if key == "defects" else row[key])
                             for key, _ in columns])
        return BytesIO(output.getvalue().encode("utf-8-sig")), "text/csv; charset=utf-8", filename(payload.get("name", ""), fmt)
    if fmt != "xlsx":
        raise ValueError("Choose Excel or CSV export.")
    if any(re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", value)
           for row in rows for value in row.values() if isinstance(value, str)):
        raise ValueError("Excel cannot represent some control characters in this data. Remove them or export CSV instead.")
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Result Tracker"
    sheet.freeze_panes = "C2"
    sheet.append([label for _, label in columns])
    sheet.row_dimensions[1].height = 30
    widths = {"id": 14, "title": 48, "script": 36, "comments": 50, "solution": 50, "defects": 24}
    for index, (key, _) in enumerate(columns, 1):
        cell = sheet.cell(1, index)
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="1768D1")
        cell.alignment = Alignment(vertical="center", wrap_text=True)
        sheet.column_dimensions[get_column_letter(index)].width = widths.get(key, 23)
    for row_number, row in enumerate(rows, 2):
        lines = max(len(row.get(key, "").splitlines()) for key in ("comments", "solution", "title"))
        sheet.row_dimensions[row_number].height = min(120, max(32, lines * 16))
        for index, (key, _) in enumerate(columns, 1):
            value = ", ".join(map(str, row[key])) if key == "defects" else row[key]
            cell = sheet.cell(row_number, index, spreadsheet_safe(value))
            cell.alignment = Alignment(vertical="top", wrap_text=True)
            if key == "id" or (key == "defects" and row[key]):
                item_id = row["id"] if key == "id" else row["defects"][0]
                cell.hyperlink = f"{base_url}/_workitems/edit/{item_id}"
                cell.font = Font(color="1768D1", underline="single")
            if key in STAGES:
                cell.fill = PatternFill("solid", fgColor=COLORS.get(value, "FFFFFF"))
    sheet.auto_filter.ref = sheet.dimensions
    output = BytesIO()
    workbook.save(output)
    output.seek(0)
    return output, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename(payload.get("name", ""), fmt)
