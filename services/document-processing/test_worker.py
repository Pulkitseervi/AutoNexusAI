import io
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

import worker


def text_pdf():
    content = b"BT /F1 18 Tf 72 150 Td (TEXT PDF SAMPLE) Tj ET"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream",
    ]
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for index, obj in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf.extend(f"{index} 0 obj\n".encode() + obj + b"\nendobj\n")
    xref_offset = len(pdf)
    pdf.extend(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
    for offset in offsets[1:]:
        pdf.extend(f"{offset:010d} 00000 n \n".encode())
    pdf.extend(f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF".encode())
    return bytes(pdf)


class DocumentWorkerTests(unittest.TestCase):
    def test_xlsx_parser_keeps_sheet_row_and_cell_references(self):
        from openpyxl import Workbook

        workbook = Workbook()
        first = workbook.active
        first.title = "Sales"
        first.append(["Reference", "Amount"])
        first.append(["INV-TEST", 125.5])
        second = workbook.create_sheet("Jobs")
        second.append(["Job card"])
        second.append(["JC-TEST"])
        content = io.BytesIO()
        workbook.save(content)

        chunks = worker.parse_xlsx(content.getvalue())

        self.assertEqual(len(chunks), 4)
        self.assertEqual(chunks[1]["source_locator"], {
            "sheet": "Sales", "row": 2, "cells": ["A2", "B2"],
        })
        self.assertIn("B2=125.5", chunks[1]["text"])
        self.assertEqual(chunks[3]["source_locator"]["sheet"], "Jobs")

    def test_pdf_parser_uses_text_extraction_without_starting_ocr(self):
        class FakeTextPage:
            def get_text_range(self):
                return "Readable PDF text with enough characters."

            def close(self):
                pass

        class FakePage:
            def get_textpage(self):
                return FakeTextPage()

            def close(self):
                pass

        class FakePdf:
            def __init__(self, _data):
                self.pages = [FakePage()]

            def __len__(self):
                return len(self.pages)

            def __getitem__(self, index):
                return self.pages[index]

        ocr = Mock()
        with patch.dict(sys.modules, {
            "pypdfium2": SimpleNamespace(PdfDocument=FakePdf),
            "rapidocr": SimpleNamespace(RapidOCR=ocr),
        }):
            chunks = worker.parse_pdf(b"pdf")

        self.assertEqual(chunks[0]["source_locator"], {"page": 1})
        self.assertIn("Readable PDF text", chunks[0]["text"])
        ocr.assert_not_called()

    def test_pdf_parser_extracts_text_from_a_real_pdf(self):
        chunks = worker.parse_pdf(text_pdf())

        self.assertEqual(chunks[0]["source_locator"], {"page": 1})
        self.assertIn("TEXT PDF SAMPLE", chunks[0]["text"])

    def test_pdf_parser_uses_ocr_for_an_image_only_page(self):
        class FakeTextPage:
            def get_text_range(self):
                return ""

            def close(self):
                pass

        class FakePage:
            def get_textpage(self):
                return FakeTextPage()

            def render(self, scale):
                self.scale = scale
                return SimpleNamespace(to_pil=lambda: object())

            def close(self):
                pass

        class FakePdf:
            def __init__(self, _data):
                self.pages = [FakePage()]

            def __len__(self):
                return len(self.pages)

            def __getitem__(self, index):
                return self.pages[index]

        class FakeOcr:
            def __call__(self, _image):
                return SimpleNamespace(txts=["recognized source text"], scores=[0.97])

        with patch.dict(sys.modules, {
            "pypdfium2": SimpleNamespace(PdfDocument=FakePdf),
            "rapidocr": SimpleNamespace(RapidOCR=FakeOcr),
        }):
                chunks = worker.parse_pdf(b"pdf")

        self.assertEqual(chunks, [{
            "text": "recognized source text",
            "confidence": 0.97,
            "source_locator": {"page": 1},
        }])

    def test_extraction_rejects_non_reconciling_invoice_total(self):
        extraction = {
            "document_type": "sales_invoice",
            "classification_confidence": 0.99,
            "header": {
                "document_total": 14,
                "invoice_discount_total": 0,
            },
            "lines": [{
                "category": "labour",
                "quantity": 1,
                "unit_amount": 12,
                "line_discount_amount": 0,
                "source_locator": {"page": 1},
                "taxes": [],
            }],
            "revision_taxes": [],
            "missing_fields": [],
        }

        self.assertIn("invoice_total_does_not_reconcile", worker.validate_extraction(extraction))

    def test_missing_ai_configuration_is_reported_without_network_access(self):
        with patch.object(worker, "AI_BASE_URL", ""), patch.object(worker, "AI_MODEL", ""):
            with self.assertRaises(worker.ProcessingError) as raised:
                worker.ask_model("Source text")

        self.assertEqual(raised.exception.code, "ai_provider_not_configured")

    def test_duplicate_transaction_detection_uses_reference_and_date(self):
        def fake_request(_method, path, _body=None, **_kwargs):
            if "financial_transactions?" in path:
                return [{"transaction_id": "11111111-1111-4111-8111-111111111111"}]
            return [{
                "transaction_id": "11111111-1111-4111-8111-111111111111",
                "revision_id": "22222222-2222-4222-8222-222222222222",
            }]

        extraction = {
            "transaction_kind": "service_sale",
            "header": {
                "business_date": "2026-01-03",
                "invoice_reference": "INV-TEST-1",
            },
        }
        with patch.object(worker, "supabase_request", side_effect=fake_request):
            duplicate_id = worker.find_duplicate_transaction(extraction)

        self.assertEqual(duplicate_id, "11111111-1111-4111-8111-111111111111")

    def test_extraction_does_not_assume_missing_date_or_discounts(self):
        extraction = {
            "document_type": "sales_invoice",
            "classification_confidence": 0.99,
            "header": {"document_total": 12},
            "lines": [{
                "category": "labour",
                "quantity": 1,
                "unit_amount": 12,
                "source_locator": {"page": 1},
                "taxes": [],
            }],
            "revision_taxes": [],
            "missing_fields": [],
        }

        issues = worker.validate_extraction(extraction)

        self.assertIn("business_date_missing_or_invalid", issues)
        self.assertIn("invoice_discount_missing", issues)
        self.assertIn("line_1_discount_missing", issues)


if __name__ == "__main__":
    unittest.main()
