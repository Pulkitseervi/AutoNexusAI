"""Private, retryable financial document processor for AutoNexus AI.

This service uses only server-side Supabase credentials. It never returns raw
document text or restricted extraction values to an Employee-facing endpoint.
"""

from __future__ import annotations

import hashlib
import io
import json
import math
import mimetypes
import os
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[2] / ".env.worker", override=False)

MAX_BYTES = 50 * 1024 * 1024
MAX_PDF_PAGES = 200
MAX_SHEETS = 80
MAX_ROWS = 100_000
MAX_CELLS = 500_000
MAX_TEXT_CHARS = 300_000
POLL_SECONDS = 3
REVENUE_TYPES = {"job_card", "daily_workshop_report", "sales_invoice", "sales_report"}
RESTRICTED_TYPES = {"supplier_invoice", "expense_bill", "credit_note", "return_document"}
DOC_TYPES = REVENUE_TYPES | RESTRICTED_TYPES | {"other", "unknown"}
LINE_CATEGORIES = {"parts", "engine_oil", "accessories", "labour", "other"}
GST_COMPONENTS = {"CGST", "SGST", "UTGST", "IGST"}


class ProcessingError(Exception):
    def __init__(self, code: str, *, retryable: bool = False):
        super().__init__(code)
        self.code = code
        self.retryable = retryable


def env_required(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"Missing required environment setting: {name}")
    return value


SUPABASE_URL = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
SERVICE_ROLE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
AI_BASE_URL = os.environ.get("AI_BASE_URL", "").strip().rstrip("/")
AI_API_KEY = os.environ.get("AI_API_KEY", "").strip()
AI_MODEL = os.environ.get("AI_MODEL", "").strip()
WORKER_ID = os.environ.get("DOCUMENT_WORKER_ID", f"worker-{socket.gethostname()}-{os.getpid()}")[:120]
MIN_CLASSIFICATION_CONFIDENCE = float(os.environ.get("MIN_CLASSIFICATION_CONFIDENCE", "0.90"))


def supabase_request(method: str, path: str, body: Any = None, *, accept: str = "application/json") -> Any:
    if not SUPABASE_URL or not SERVICE_ROLE_KEY:
        raise RuntimeError("Set server-side SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for the document worker.")
    url = f"{SUPABASE_URL}{path}"
    payload = None if body is None else json.dumps(body, separators=(",", ":")).encode("utf-8")
    request = urllib.request.Request(url, data=payload, method=method)
    request.add_header("apikey", SERVICE_ROLE_KEY)
    request.add_header("Authorization", f"Bearer {SERVICE_ROLE_KEY}")
    request.add_header("Accept", accept)
    if payload is not None:
        request.add_header("Content-Type", "application/json")
    request.add_header("Prefer", "return=representation")
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            data = response.read()
            if not data:
                return None
            content_type = response.headers.get("Content-Type", "")
            return json.loads(data) if "json" in content_type else data
    except urllib.error.HTTPError as exc:
        # Never write provider or database error bodies to worker logs.
        if exc.code in (408, 425, 429, 500, 502, 503, 504):
            raise ProcessingError(f"supabase_http_{exc.code}", retryable=True) from None
        raise ProcessingError(f"supabase_http_{exc.code}") from None
    except (urllib.error.URLError, TimeoutError, socket.timeout):
        raise ProcessingError("supabase_connection_error", retryable=True) from None


def rest_path(table: str, query: str = "") -> str:
    suffix = f"?{query}" if query else ""
    return f"/rest/v1/{table}{suffix}"


def call_rpc(name: str, body: dict[str, Any]) -> Any:
    return supabase_request("POST", f"/rest/v1/rpc/{name}", body)


def get_document(document_id: str) -> dict[str, Any]:
    rows = supabase_request("GET", rest_path("financial_documents", urllib.parse.urlencode({
        "document_id": f"eq.{document_id}",
        "select": "document_id,uploaded_by,original_filename,storage_object_path,mime_type,file_extension,byte_size,sha256_checksum,document_classification",
    })))
    if not rows:
        raise ProcessingError("document_metadata_missing")
    return rows[0]


def download_document(document: dict[str, Any]) -> bytes:
    path = urllib.parse.quote(document["storage_object_path"], safe="/")
    route = f"/storage/v1/object/authenticated/{document['storage_bucket'] if 'storage_bucket' in document else 'financial-documents'}/{path}"
    url = f"{SUPABASE_URL}{route}"
    request = urllib.request.Request(url, method="GET")
    request.add_header("apikey", SERVICE_ROLE_KEY)
    request.add_header("Authorization", f"Bearer {SERVICE_ROLE_KEY}")
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            data = response.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as exc:
        if exc.code in (408, 425, 429, 500, 502, 503, 504):
            raise ProcessingError(f"storage_http_{exc.code}", retryable=True) from None
        raise ProcessingError(f"storage_http_{exc.code}") from None
    except (urllib.error.URLError, TimeoutError, socket.timeout):
        raise ProcessingError("storage_connection_error", retryable=True) from None
    if len(data) > MAX_BYTES:
        raise ProcessingError("file_too_large")
    return data


def safe_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            return ""
        return str(value)
    return str(value).replace("\x00", " ").strip()


def check_xlsx_archive(data: bytes) -> None:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            items = archive.infolist()
            total_uncompressed = sum(item.file_size for item in items)
            if total_uncompressed > 200 * 1024 * 1024:
                raise ProcessingError("workbook_expansion_limit")
            for item in items:
                if item.file_size > 10_000_000 and item.compress_size == 0:
                    raise ProcessingError("workbook_expansion_limit")
                if item.compress_size and item.file_size / item.compress_size > 1000:
                    raise ProcessingError("workbook_expansion_limit")
    except zipfile.BadZipFile:
        raise ProcessingError("workbook_invalid") from None


def parse_pdf(data: bytes) -> list[dict[str, Any]]:
    try:
        import pypdfium2 as pdfium
        from rapidocr import RapidOCR
    except ImportError:
        raise ProcessingError("pdf_ocr_dependencies_missing") from None

    try:
        pdf = pdfium.PdfDocument(data)
    except Exception:
        raise ProcessingError("pdf_invalid_or_encrypted") from None
    if len(pdf) > MAX_PDF_PAGES:
        raise ProcessingError("pdf_page_limit")
    ocr_engine: Any = None
    output: list[dict[str, Any]] = []
    for page_index in range(len(pdf)):
        page = pdf[page_index]
        try:
            text_page = page.get_textpage()
            text = text_page.get_text_range() or ""
            text_page.close()
        except Exception:
            text = ""
        # OCR is attempted for image-only or nearly empty pages. OCR results
        # retain the page number and scores; they never replace the source PDF.
        if len(re.sub(r"\s+", "", text)) < 16:
            if ocr_engine is None:
                try:
                    ocr_engine = RapidOCR()
                except Exception:
                    raise ProcessingError("ocr_initialization_failed") from None
            try:
                bitmap = page.render(scale=1.8)
                image = bitmap.to_pil()
                result = ocr_engine(image)
                recognized = getattr(result, "txts", None) or []
                scores = getattr(result, "scores", None) or []
                chunks = []
                for i, token in enumerate(recognized):
                    score = scores[i] if i < len(scores) else None
                    chunks.append({"text": safe_text(token), "confidence": float(score) if score is not None else None,
                                   "source_locator": {"page": page_index + 1}})
                text = "\n".join(item["text"] for item in chunks)
            except ProcessingError:
                raise
            except Exception:
                raise ProcessingError("ocr_page_failed", retryable=True) from None
        else:
            chunks = [{"text": text, "confidence": None, "source_locator": {"page": page_index + 1}}]
        if text.strip():
            output.extend(chunks)
        page.close()
    if not output:
        raise ProcessingError("pdf_no_readable_text")
    return output


def parse_xlsx(data: bytes) -> list[dict[str, Any]]:
    check_xlsx_archive(data)
    try:
        from openpyxl import load_workbook
        workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=False, keep_links=False)
    except Exception:
        raise ProcessingError("xlsx_invalid_or_encrypted") from None
    if len(workbook.worksheets) > MAX_SHEETS:
        raise ProcessingError("workbook_sheet_limit")
    output: list[dict[str, Any]] = []
    cells_seen = 0
    for sheet in workbook.worksheets:
        for row_index, row in enumerate(sheet.iter_rows(values_only=False), start=1):
            cells_seen += len(row)
            if row_index > MAX_ROWS or cells_seen > MAX_CELLS:
                raise ProcessingError("workbook_cell_limit")
            values = []
            for cell in row:
                value = safe_text(cell.value)
                if not value:
                    continue
                # Formula expressions are recorded as text, never evaluated.
                values.append(f"{cell.coordinate}={value}")
            if values:
                output.append({"text": f"{sheet.title} row {row_index}: " + " | ".join(values),
                               "confidence": None,
                               "source_locator": {"sheet": sheet.title, "row": row_index,
                                                  "cells": [v.split("=", 1)[0] for v in values]}})
    workbook.close()
    if not output:
        raise ProcessingError("workbook_no_readable_values")
    return output


def parse_xls(data: bytes) -> list[dict[str, Any]]:
    try:
        import xlrd
        workbook = xlrd.open_workbook(file_contents=data, on_demand=True)
    except ImportError:
        raise ProcessingError("xls_parser_missing") from None
    except Exception:
        raise ProcessingError("xls_invalid_or_encrypted") from None
    if workbook.nsheets > MAX_SHEETS:
        raise ProcessingError("workbook_sheet_limit")
    output: list[dict[str, Any]] = []
    cells_seen = 0
    for sheet in workbook.sheets():
        if sheet.nrows > MAX_ROWS:
            raise ProcessingError("workbook_row_limit")
        for row_index in range(sheet.nrows):
            row_values = []
            for col_index in range(sheet.ncols):
                cells_seen += 1
                if cells_seen > MAX_CELLS:
                    raise ProcessingError("workbook_cell_limit")
                value = safe_text(sheet.cell_value(row_index, col_index))
                if value:
                    cell_ref = f"R{row_index + 1}C{col_index + 1}"
                    row_values.append(f"{cell_ref}={value}")
            if row_values:
                output.append({"text": f"{sheet.name} row {row_index + 1}: " + " | ".join(row_values),
                               "confidence": None,
                               "source_locator": {"sheet": sheet.name, "row": row_index + 1,
                                                  "cells": [v.split("=", 1)[0] for v in row_values]}})
    workbook.release_resources()
    if not output:
        raise ProcessingError("workbook_no_readable_values")
    return output


def extract_source(data: bytes, extension: str) -> list[dict[str, Any]]:
    if extension == "pdf":
        return parse_pdf(data)
    if extension == "xlsx":
        return parse_xlsx(data)
    if extension == "xls":
        return parse_xls(data)
    raise ProcessingError("unsupported_extension")


def combine_text(chunks: list[dict[str, Any]]) -> str:
    lines = []
    for chunk in chunks:
        confidence = numeric(chunk.get("confidence"))
        score = f" (OCR confidence {confidence:.3f})" if confidence is not None else ""
        lines.append(f"{chunk['source_locator']}{score}: {chunk['text']}")
    result = "\n".join(lines)
    return result[:MAX_TEXT_CHARS]


def ask_model(source_text: str) -> dict[str, Any]:
    if not AI_BASE_URL or not AI_MODEL:
        raise ProcessingError("ai_provider_not_configured")
    instructions = """You extract facts from an uploaded automotive workshop business document.
Return exactly one JSON object. Do not infer, calculate missing values, guess GST treatment,
guess vehicle details, or invent products or prices. Use null for values not printed or not
reliably readable. Include source_locator on every extracted financial line and each tax
component (PDF: page; spreadsheet: sheet, row, and cell references). Keep source values as
printed. Report arithmetic mismatches in validation_issues; do not silently alter totals.

Output keys: document_type (job_card, daily_workshop_report, sales_invoice, sales_report,
supplier_invoice, expense_bill, credit_note, return_document, other, unknown),
classification_confidence (0 to 1), transaction_kind (service_sale, parts_sale,
supplier_purchase, operating_expense, sales_return, sales_credit_note, purchase_return,
purchase_credit_note, or null), header (business_date, invoice_reference, manufacturer,
model, model_year, vehicle_registration, job_card_reference, service_description,
customer_reference, supplier_name, tax_treatment, input_gst_eligibility,
invoice_discount_total, document_total), lines (category, description, part_number, quantity,
unit_amount, line_discount_amount, discount_kind, purchase_unit_cost, confidence,
source_locator, taxes[] with component, rate_percent, taxable_base, tax_amount and source_locator),
revision_taxes[] with component, rate_percent, taxable_base, tax_amount and source_locator,
payment (amount, method, date, reference, source_locator), missing_fields[], validation_issues[].
Use only component names CGST, SGST, UTGST, IGST and line categories parts, engine_oil,
accessories, labour, other. Set input_gst_eligibility only when the source explicitly states
the relevant fact; otherwise use pending. Do not map undocumented columns to guessed fields.
"""
    body = json.dumps({
        "model": AI_MODEL,
        "temperature": 0,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": instructions},
            {"role": "user", "content": source_text},
        ],
    }).encode("utf-8")
    url = AI_BASE_URL if AI_BASE_URL.endswith("/chat/completions") else f"{AI_BASE_URL}/chat/completions"
    request = urllib.request.Request(url, data=body, method="POST")
    request.add_header("Content-Type", "application/json")
    if AI_API_KEY:
        request.add_header("Authorization", f"Bearer {AI_API_KEY}")
    try:
        with urllib.request.urlopen(request, timeout=180) as response:
            result = json.loads(response.read())
    except urllib.error.HTTPError as exc:
        if exc.code in (408, 425, 429, 500, 502, 503, 504):
            raise ProcessingError(f"ai_provider_http_{exc.code}", retryable=True) from None
        raise ProcessingError(f"ai_provider_http_{exc.code}") from None
    except (urllib.error.URLError, TimeoutError, socket.timeout):
        raise ProcessingError("ai_provider_connection_error", retryable=True) from None
    except Exception:
        raise ProcessingError("ai_provider_response_invalid") from None
    try:
        content = result["choices"][0]["message"]["content"]
        extracted = json.loads(content)
    except (KeyError, IndexError, TypeError, json.JSONDecodeError):
        raise ProcessingError("ai_response_not_structured_json") from None
    if not isinstance(extracted, dict):
        raise ProcessingError("ai_response_not_structured_json")
    return extracted


def numeric(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def valid_locator(locator: Any) -> bool:
    if not isinstance(locator, dict):
        return False
    has_page = isinstance(locator.get("page"), int) and locator["page"] > 0
    has_sheet_row = isinstance(locator.get("sheet"), str) and isinstance(locator.get("row"), int) and locator["row"] > 0
    return has_page or has_sheet_row


def validate_extraction(result: dict[str, Any]) -> list[str]:
    issues: list[str] = []
    doc_type = result.get("document_type")
    if doc_type not in DOC_TYPES:
        issues.append("document_type_unrecognized")
    confidence = numeric(result.get("classification_confidence"))
    if confidence is None or confidence < MIN_CLASSIFICATION_CONFIDENCE:
        issues.append("classification_confidence_below_threshold")
    if not isinstance(result.get("header"), dict):
        issues.append("header_missing")
        return issues
    lines = result.get("lines")
    if not isinstance(lines, list) or len(lines) == 0 or len(lines) > 500:
        issues.append("lines_missing_or_invalid")
        return issues
    computed = 0.0
    all_line_amounts = True
    for index, line in enumerate(lines):
        if not isinstance(line, dict):
            issues.append(f"line_{index + 1}_invalid")
            all_line_amounts = False
            continue
        if line.get("category") not in LINE_CATEGORIES:
            issues.append(f"line_{index + 1}_category_missing")
        qty = numeric(line.get("quantity"))
        unit = numeric(line.get("unit_amount"))
        discount = numeric(line.get("line_discount_amount")) or 0.0
        if qty is None or qty <= 0 or unit is None or unit < 0 or discount < 0 or discount > qty * unit:
            issues.append(f"line_{index + 1}_amount_missing_or_invalid")
            all_line_amounts = False
        else:
            computed += round(qty * unit + 1e-9, 2) - discount
        if not valid_locator(line.get("source_locator")):
            issues.append(f"line_{index + 1}_source_locator_missing")
        line_confidence = numeric(line.get("confidence"))
        if line_confidence is None or line_confidence < MIN_CLASSIFICATION_CONFIDENCE:
            issues.append(f"line_{index + 1}_confidence_below_threshold")
        if numeric(line.get("line_discount_amount")) is None:
            issues.append(f"line_{index + 1}_discount_missing")
        taxes = line.get("taxes") or []
        if not isinstance(taxes, list):
            issues.append(f"line_{index + 1}_tax_components_invalid")
            continue
        for tax_index, tax in enumerate(taxes):
            if not isinstance(tax, dict) or tax.get("component") not in GST_COMPONENTS:
                issues.append(f"line_{index + 1}_tax_{tax_index + 1}_invalid")
                continue
            rate = numeric(tax.get("rate_percent"))
            base = numeric(tax.get("taxable_base"))
            amount = numeric(tax.get("tax_amount"))
            if rate is None or base is None or amount is None or rate < 0 or amount < 0:
                issues.append(f"line_{index + 1}_tax_{tax_index + 1}_amount_invalid")
            elif abs(amount - round(base * rate / 100, 2)) > 0.02:
                issues.append(f"line_{index + 1}_tax_{tax_index + 1}_arithmetic_mismatch")
            if not valid_locator(tax.get("source_locator")):
                issues.append(f"line_{index + 1}_tax_{tax_index + 1}_source_locator_missing")
    header = result["header"]
    business_date = header.get("business_date")
    try:
        if not isinstance(business_date, str) or datetime.strptime(business_date, "%Y-%m-%d").strftime("%Y-%m-%d") != business_date:
            raise ValueError
    except ValueError:
        issues.append("business_date_missing_or_invalid")
    if numeric(header.get("invoice_discount_total")) is None:
        issues.append("invoice_discount_missing")
    total = numeric(header.get("document_total"))
    if total is None:
        issues.append("document_total_missing")
    elif all_line_amounts:
        tax_total = sum(
            numeric(tax.get("tax_amount")) or 0.0
            for line in lines if isinstance(line, dict)
            for tax in (line.get("taxes") or []) if isinstance(tax, dict)
        ) + sum(
            numeric(tax.get("tax_amount")) or 0.0
            for tax in (result.get("revision_taxes") or []) if isinstance(tax, dict)
        )
        invoice_discount = numeric(header.get("invoice_discount_total")) or 0.0
        if abs((computed - invoice_discount + tax_total) - total) > 0.05:
            issues.append("invoice_total_does_not_reconcile")
    if not isinstance(result.get("missing_fields", []), list):
        issues.append("missing_fields_invalid")
    return sorted(set(issues))


def map_transaction_kind(result: dict[str, Any]) -> str | None:
    value = result.get("transaction_kind")
    supported = {"service_sale", "parts_sale", "supplier_purchase", "operating_expense",
                 "sales_return", "sales_credit_note", "purchase_return", "purchase_credit_note"}
    return value if value in supported else None


def attach_exact_part_matches(result: dict[str, Any]) -> None:
    lines = result.get("lines")
    if not isinstance(lines, list):
        return
    for line in lines:
        if not isinstance(line, dict):
            continue
        line.pop("matched_part_id", None)
        part_number = safe_text(line.get("part_number")).strip()
        if line.get("category") in {"parts", "engine_oil", "accessories"} and part_number:
            matched = call_rpc("find_financial_part_by_number", {"p_part_number": part_number})
            if isinstance(matched, str) and re.fullmatch(r"[0-9a-fA-F-]{36}", matched):
                line["matched_part_id"] = matched


def safe_revenue_payload(result: dict[str, Any], document_id: str) -> dict[str, Any]:
    header = result.get("header") or {}
    allowed_header = (
        "business_date", "invoice_reference", "manufacturer", "model", "model_year",
        "vehicle_registration", "job_card_reference", "service_description",
        "customer_reference", "tax_treatment", "invoice_discount_total", "document_total",
    )
    safe_header = {key: header.get(key) for key in allowed_header}
    safe_lines = []
    for line in result.get("lines", []):
        if not isinstance(line, dict):
            continue
        safe_taxes = []
        for tax in line.get("taxes", []) if isinstance(line.get("taxes", []), list) else []:
            if isinstance(tax, dict) and tax.get("component") in GST_COMPONENTS:
                safe_taxes.append({
                    "component": tax.get("component"), "rate_percent": tax.get("rate_percent"),
                    "taxable_base": tax.get("taxable_base"), "tax_amount": tax.get("tax_amount"),
                    "source_locator": tax.get("source_locator"),
                })
        safe_lines.append({
            "category": line.get("category") if line.get("category") in LINE_CATEGORIES else "",
            "description": line.get("description"),
            "part_id": line.get("matched_part_id"),
            "part_number": line.get("part_number"),
            "quantity": line.get("quantity"),
            "unit_amount": line.get("unit_amount"),
            "line_discount_amount": line.get("line_discount_amount"),
            "discount_kind": "customer" if line.get("discount_kind") == "customer" else "none",
            "confidence": line.get("confidence"),
            "source_locator": line.get("source_locator"),
            "taxes": safe_taxes,
        })
    safe_revision_taxes = []
    for tax in result.get("revision_taxes", []) if isinstance(result.get("revision_taxes", []), list) else []:
        if isinstance(tax, dict) and tax.get("component") in GST_COMPONENTS:
            safe_revision_taxes.append({key: tax.get(key) for key in (
                "component", "rate_percent", "taxable_base", "tax_amount", "source_locator")})
    return {
        "documentId": document_id,
        "documentType": result.get("document_type"),
        "transactionKind": map_transaction_kind(result) if map_transaction_kind(result) in {
            "service_sale", "parts_sale", "sales_return", "sales_credit_note"
        } else "",
        "header": safe_header,
        "lines": safe_lines,
        "revision_taxes": safe_revision_taxes,
        "missing_fields": result.get("missing_fields", [])[:100],
        "validation_issues": result.get("validation_issues", [])[:100],
        "classification_confidence": result.get("classification_confidence"),
    }


def persist_extraction(document: dict[str, Any], job: dict[str, Any], extracted: dict[str, Any], issues: list[str]) -> None:
    doc_type = extracted.get("document_type") if extracted.get("document_type") in DOC_TYPES else "unknown"
    confidence = numeric(extracted.get("classification_confidence"))
    extracted_kind = map_transaction_kind(extracted)
    is_revenue = (doc_type in REVENUE_TYPES and confidence is not None
                  and confidence >= MIN_CLASSIFICATION_CONFIDENCE
                  and extracted_kind in {"service_sale", "parts_sale", "sales_return", "sales_credit_note"})
    restricted = not is_revenue
    document["restricted"] = restricted
    supabase_request("PATCH", rest_path("financial_documents", f"document_id=eq.{document['document_id']}"), {
        "document_classification": doc_type,
        "classification_confidence": confidence,
        "restricted": restricted,
        "processing_status": "processing",
    })
    extracted_header = extracted.get("header") if isinstance(extracted.get("header"), dict) else {}
    validation_payload = {
        "issues": issues,
        "missing_fields": extracted.get("missing_fields", []) if isinstance(extracted.get("missing_fields"), list) else [],
        "document_total": extracted_header.get("document_total"),
    }
    supabase_request("POST", rest_path("financial_extraction_runs"), {
        "document_id": document["document_id"],
        "attempt_number": job["attempt"],
        "processor_name": "autonexus-document-worker",
        "processor_version": "0.1.0",
        "classification": doc_type,
        "raw_extracted_json": extracted,
        "validation_json": validation_payload,
        "finished_at": datetime.now(timezone.utc).isoformat(),
    })
    if is_revenue:
        payload = safe_revenue_payload(extracted, document["document_id"])
        supabase_request("POST", rest_path("financial_review_drafts"), {
            "document_id": document["document_id"],
            "owner_id": document["uploaded_by"],
            "draft_status": "ready",
            "safe_payload": payload,
            "validation_issues": issues,
            "missing_fields": payload["missing_fields"],
        })
        safe_status = "review_required"
        doc_status = "needs_review"
    else:
        safe_status = "admin_action_required"
        doc_status = "admin_exception"
    supabase_request("PATCH", rest_path("financial_documents", f"document_id=eq.{document['document_id']}"), {
        "processing_status": doc_status,
        "processed_at": datetime.now(timezone.utc).isoformat(),
    })
    supabase_request("PATCH", rest_path("financial_upload_receipts", f"document_id=eq.{document['document_id']}"), {
        "safe_status": safe_status,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    })


def normalize_restricted_payload(extracted: dict[str, Any], document: dict[str, Any]) -> dict[str, Any]:
    header = extracted.get("header") or {}
    kind = map_transaction_kind(extracted)
    if kind not in {"supplier_purchase", "operating_expense", "purchase_return", "purchase_credit_note"}:
        raise ProcessingError("restricted_transaction_type_ambiguous")
    date_text = header.get("business_date")
    if not isinstance(date_text, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_text):
        raise ProcessingError("business_date_missing_or_invalid")
    lines = extracted.get("lines")
    if not isinstance(lines, list) or not lines:
        raise ProcessingError("financial_lines_missing")
    normalized_lines = []
    for index, line in enumerate(lines):
        if not isinstance(line, dict):
            raise ProcessingError("financial_line_invalid")
        category = line.get("category")
        description = line.get("description")
        quantity = numeric(line.get("quantity"))
        unit_amount = numeric(line.get("unit_amount"))
        discount = numeric(line.get("line_discount_amount")) or 0.0
        if (category not in LINE_CATEGORIES or not isinstance(description, str) or not description.strip()
                or quantity is None or quantity <= 0 or unit_amount is None or unit_amount < 0 or discount < 0):
            raise ProcessingError(f"financial_line_{index + 1}_incomplete")
        if not valid_locator(line.get("source_locator")):
            raise ProcessingError(f"financial_line_{index + 1}_source_missing")
        matched_part_id = line.get("matched_part_id")
        if kind == "supplier_purchase" and category in {"parts", "engine_oil", "accessories"} \
                and not isinstance(matched_part_id, str):
            raise ProcessingError(f"financial_line_{index + 1}_part_match_unresolved")
        normalized_lines.append({
            "category": category,
            "description": description.strip()[:500],
            "partId": matched_part_id,
            "partNumber": safe_text(line.get("part_number"))[:80] or None,
            "quantity": quantity,
            "unitAmount": unit_amount,
            "lineDiscountAmount": discount,
            "discountKind": "supplier" if discount > 0 else "none",
            "purchaseUnitCost": numeric(line.get("purchase_unit_cost")),
            "sourceLocator": line.get("source_locator"),
            "confidence": numeric(line.get("confidence")),
            "taxes": normalize_taxes(line.get("taxes"), allow_missing_locator=False),
        })
        if kind == "supplier_purchase" and category in {"parts", "engine_oil", "accessories"} \
                and numeric(line.get("purchase_unit_cost")) is None:
            raise ProcessingError(f"financial_line_{index + 1}_purchase_cost_missing")
    tax_treatment = header.get("tax_treatment")
    if tax_treatment not in {"taxable", "exempt", "nil_rated", "non_gst"}:
        raise ProcessingError("tax_treatment_missing_or_uncertain")
    input_gst = header.get("input_gst_eligibility")
    if input_gst not in {"eligible_confirmed", "ineligible_confirmed", "pending", "not_applicable"}:
        input_gst = "pending"
    document_id = document["document_id"]
    safe_header = {
        "actorId": document["uploaded_by"],
        "transactionKind": kind,
        "sourceMode": "document",
        "documentId": document_id,
        "businessDate": date_text,
        "invoiceReference": safe_text(header.get("invoice_reference"))[:160] or None,
        "supplierName": safe_text(header.get("supplier_name"))[:160] or None,
        "taxTreatment": tax_treatment,
        "inputGstEligibility": input_gst,
        "invoiceDiscountTotal": numeric(header.get("invoice_discount_total")) or 0.0,
        "originalTransactionId": header.get("original_transaction_id"),
    }
    revision_taxes = normalize_taxes(extracted.get("revision_taxes"), allow_missing_locator=False)
    return {"header": safe_header, "lines": normalized_lines, "revisionTaxes": revision_taxes}


def normalize_taxes(taxes: Any, *, allow_missing_locator: bool) -> list[dict[str, Any]]:
    if taxes is None:
        return []
    if not isinstance(taxes, list) or len(taxes) > 4:
        raise ProcessingError("tax_components_invalid")
    output = []
    for tax in taxes:
        if not isinstance(tax, dict) or tax.get("component") not in GST_COMPONENTS:
            raise ProcessingError("tax_component_invalid")
        rate = numeric(tax.get("rate_percent"))
        base = numeric(tax.get("taxable_base"))
        amount = numeric(tax.get("tax_amount"))
        if rate is None or base is None or amount is None or rate < 0 or base < 0 or amount < 0:
            raise ProcessingError("tax_amount_missing")
        if not allow_missing_locator and not valid_locator(tax.get("source_locator")):
            raise ProcessingError("tax_source_locator_missing")
        output.append({
            "component": tax["component"], "ratePercent": rate,
            "taxableBase": round(base, 2), "taxAmount": round(amount, 2),
            "sourceLocator": tax.get("source_locator") if isinstance(tax.get("source_locator"), dict) else {},
        })
    return output


def run_restricted_submission(document: dict[str, Any], job: dict[str, Any], extracted: dict[str, Any]) -> None:
    issues = validate_extraction(extracted)
    if issues:
        raise ProcessingError("restricted_extraction_requires_admin_review")
    normalized = normalize_restricted_payload(extracted, document)
    saved = call_rpc("save_financial_draft", {
        "p_transaction_id": None,
        "p_operation_key": job["jobId"],
        "p_header": normalized["header"],
        "p_lines": normalized["lines"],
        "p_revision_taxes": normalized["revisionTaxes"],
    })
    if not isinstance(saved, dict) or not saved.get("revisionId"):
        raise ProcessingError("restricted_record_save_failed")
    call_rpc("submit_financial_revision", {
        "p_revision_id": saved["revisionId"],
        "p_reason": "Automatically submitted after restricted document validation.",
    })
    supabase_request("PATCH", rest_path("financial_documents", f"document_id=eq.{document['document_id']}"), {
        "processing_status": "submitted",
        "processed_at": datetime.now(timezone.utc).isoformat(),
    })
    supabase_request("PATCH", rest_path("financial_upload_receipts", f"document_id=eq.{document['document_id']}"), {
        "safe_status": "submitted",
        "updated_at": datetime.now(timezone.utc).isoformat(),
    })
    supabase_request("PATCH", rest_path("financial_processing_jobs", f"job_id=eq.{job['jobId']}"), {
        "status": "complete",
        "completed_at": datetime.now(timezone.utc).isoformat(),
        "locked_at": None,
        "locked_by": None,
    })


def find_duplicate(checksum: str, document_id: str) -> str | None:
    query = urllib.parse.urlencode({
        "sha256_checksum": f"eq.{checksum}",
        "document_id": f"neq.{document_id}",
        "select": "document_id",
        "limit": "1",
    })
    rows = supabase_request("GET", rest_path("financial_documents", query))
    return rows[0].get("document_id") if rows and isinstance(rows[0], dict) else None


def find_duplicate_transaction(extracted: dict[str, Any]) -> str | None:
    kind = map_transaction_kind(extracted)
    header = extracted.get("header") if isinstance(extracted.get("header"), dict) else {}
    business_date = header.get("business_date")
    invoice_reference = safe_text(header.get("invoice_reference")).strip()
    if kind is None or not business_date or not invoice_reference:
        return None
    transaction_query = urllib.parse.urlencode({
        "transaction_kind": f"eq.{kind}",
        "external_reference": f"eq.{invoice_reference}",
        "status": "neq.voided",
        "select": "transaction_id",
        "limit": "20",
    })
    transactions = supabase_request("GET", rest_path("financial_transactions", transaction_query))
    if not isinstance(transactions, list) or not transactions:
        return None
    transaction_ids = [
        row["transaction_id"] for row in transactions
        if isinstance(row, dict) and isinstance(row.get("transaction_id"), str)
    ]
    if not transaction_ids:
        return None
    revision_query = urllib.parse.urlencode({
        "transaction_id": f"in.({','.join(transaction_ids)})",
        "business_date": f"eq.{business_date}",
        "invoice_reference": f"eq.{invoice_reference}",
        "revision_status": "eq.submitted",
        "select": "revision_id,transaction_id",
        "limit": "1",
    })
    revisions = supabase_request("GET", rest_path("financial_transaction_revisions", revision_query))
    if isinstance(revisions, list) and revisions:
        return revisions[0].get("transaction_id")
    return None


def fail_job(job: dict[str, Any], document: dict[str, Any] | None, code: str, retryable: bool) -> None:
    document_id = (document or {}).get("document_id") or job["documentId"]
    restricted = bool((document or {}).get("restricted"))
    attempt = int(job.get("attempt", 1))
    max_attempts = int(job.get("maxAttempts", 4))
    now = datetime.now(timezone.utc).isoformat()
    if retryable and attempt < max_attempts:
        delay = min(2 ** attempt * 10, 300)
        available = datetime.fromtimestamp(time.time() + delay, timezone.utc).isoformat()
        supabase_request("PATCH", rest_path("financial_processing_jobs", f"job_id=eq.{job['jobId']}"), {
            "status": "retry", "available_at": available, "last_error_code": code,
            "locked_at": None, "locked_by": None,
        })
        supabase_request("PATCH", rest_path("financial_documents", f"document_id=eq.{document_id}"), {
            "processing_status": "queued",
        })
        supabase_request("PATCH", rest_path("financial_upload_receipts", f"document_id=eq.{document_id}"), {
            "safe_status": "processing", "updated_at": now,
        })
        return
    manual_fallback = code == "ai_provider_not_configured"
    supabase_request("PATCH", rest_path("financial_processing_jobs", f"job_id=eq.{job['jobId']}"), {
        "status": "failed" if manual_fallback else "exception",
        "last_error_code": re.sub(r"[^a-z0-9_]", "_", code.lower())[:80],
        "completed_at": now, "locked_at": None, "locked_by": None,
    })
    supabase_request("PATCH", rest_path("financial_documents", f"document_id=eq.{document_id}"), {
        "processing_status": "failed" if manual_fallback else "admin_exception", "processed_at": now,
    })
    # Generic staff receipt; never disclose classification or error details.
    supabase_request("PATCH", rest_path("financial_upload_receipts", f"document_id=eq.{document_id}"), {
        "safe_status": "could_not_process" if manual_fallback or not restricted else "admin_action_required",
        "updated_at": now,
    })
    supabase_request("POST", rest_path("financial_audit_events"), {
        "document_id": document_id, "event_type": "processing_failed",
        "details": {"safe_error_code": re.sub(r"[^a-z0-9_]", "_", code.lower())[:80]},
    })


def process_job(job: dict[str, Any]) -> None:
    document: dict[str, Any] | None = None
    try:
        document = get_document(job["documentId"])
        data = download_document(document)
        actual_checksum = hashlib.sha256(data).hexdigest()
        if actual_checksum != document["sha256_checksum"]:
            raise ProcessingError("uploaded_file_checksum_mismatch")
        duplicate_id = find_duplicate(actual_checksum, document["document_id"])
        if duplicate_id:
            supabase_request("PATCH", rest_path("financial_documents", f"document_id=eq.{document['document_id']}"), {
                "processing_status": "duplicate", "duplicate_of_document_id": duplicate_id,
                "processed_at": datetime.now(timezone.utc).isoformat(),
            })
            supabase_request("PATCH", rest_path("financial_processing_jobs", f"job_id=eq.{job['jobId']}"), {
                "status": "complete", "completed_at": datetime.now(timezone.utc).isoformat(),
                "locked_at": None, "locked_by": None,
            })
            supabase_request("PATCH", rest_path("financial_upload_receipts", f"document_id=eq.{document['document_id']}"), {
                "safe_status": "could_not_process", "updated_at": datetime.now(timezone.utc).isoformat(),
            })
            return
        chunks = extract_source(data, document["file_extension"])
        source_text = combine_text(chunks)
        if not source_text.strip():
            raise ProcessingError("document_text_empty")
        extracted = ask_model(source_text)
        attach_exact_part_matches(extracted)
        issues = validate_extraction(extracted)
        duplicate_transaction_id = find_duplicate_transaction(extracted)
        if duplicate_transaction_id:
            issues = sorted(set([*issues, "duplicate_transaction_detected"]))
        doc_type = extracted.get("document_type") if extracted.get("document_type") in DOC_TYPES else "unknown"
        persist_extraction(document, job, extracted, issues)
        if doc_type in RESTRICTED_TYPES:
            if issues:
                raise ProcessingError("restricted_extraction_requires_admin_review")
            run_restricted_submission(document, job, extracted)
        elif doc_type in REVENUE_TYPES and not document.get("restricted"):
            supabase_request("PATCH", rest_path("financial_processing_jobs", f"job_id=eq.{job['jobId']}"), {
                "status": "complete", "completed_at": datetime.now(timezone.utc).isoformat(),
                "locked_at": None, "locked_by": None,
            })
        else:
            raise ProcessingError("document_type_requires_admin_review")
    except ProcessingError as exc:
        fail_job(job, document, exc.code, exc.retryable)
    except Exception:
        # Unexpected exceptions are represented by a stable code only.
        fail_job(job, document, "worker_unexpected_error", False)


def claim_job() -> dict[str, Any] | None:
    result = call_rpc("claim_financial_processing_job", {"p_worker_id": WORKER_ID})
    return result if isinstance(result, dict) and result.get("jobId") else None


def heartbeat() -> None:
    call_rpc("heartbeat_financial_document_worker", {
        "p_worker_id": WORKER_ID,
        "p_ai_provider_configured": bool(AI_BASE_URL and AI_MODEL),
    })


def main() -> None:
    env_required("SUPABASE_URL")
    env_required("SUPABASE_SERVICE_ROLE_KEY")
    if MIN_CLASSIFICATION_CONFIDENCE < 0 or MIN_CLASSIFICATION_CONFIDENCE > 1:
        raise RuntimeError("MIN_CLASSIFICATION_CONFIDENCE must be between 0 and 1.")
    print("Document worker started; AI provider is configured." if AI_BASE_URL and AI_MODEL
          else "Document worker started; AI provider is not configured, so uploads will use the manual fallback/Admin exception path.")
    last_heartbeat = 0.0
    while True:
        try:
            now = time.monotonic()
            if now - last_heartbeat >= 15:
                try:
                    heartbeat()
                except ProcessingError as exc:
                    print(f"Worker status update failed: {exc.code}")
                last_heartbeat = now
            job = claim_job()
            if not job:
                time.sleep(POLL_SECONDS)
                continue
            process_job(job)
        except ProcessingError as exc:
            print(f"Worker request failed: {exc.code}")
            time.sleep(POLL_SECONDS)
        except KeyboardInterrupt:
            print("Document worker stopped.")
            return
        except Exception:
            print("Worker loop failed; retrying shortly.")
            time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
