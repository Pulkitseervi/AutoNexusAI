import { Router } from "express";
import { requirePermission } from "../../middleware/requirePermission.js";
import {
  completeUpload,
  createDraft,
  createUploadIntake,
  downloadRevenueDocument,
  getAdminReport,
  getAdminTransactions,
  getAuditHistory,
  getDocumentExceptions,
  getDocumentWorkerStatus,
  getEmployeeReport,
  getExtractions,
  getOwnUploads,
  getOwnReviewDrafts,
  getPayments,
  getTransaction,
  getTransactions,
  listAdminDocuments,
  recordPayment,
  reversePayment,
  retryDocumentProcessing,
  submitDraft,
  voidTransaction,
} from "./financial.controller.js";

const router = Router();

router.post("/uploads/intake", requirePermission("financial.upload.create"), createUploadIntake);
router.post("/uploads/:documentId/complete", requirePermission("financial.upload.create"), completeUpload);
router.post("/uploads/:documentId/retry", requirePermission("financial.upload.create"), retryDocumentProcessing);
router.get("/uploads/mine", requirePermission("financial.upload.read_own"), getOwnUploads);
router.get("/reviews/mine", requirePermission("financial.upload.read_own"), getOwnReviewDrafts);
router.get("/processing/status", requirePermission("financial.upload.create"), getDocumentWorkerStatus);
router.post("/drafts", requirePermission("financial.revenue.create"), createDraft);
router.patch("/drafts/:transactionId", requirePermission("financial.revenue.update_own"), createDraft);
router.post("/drafts/:revisionId/submit", requirePermission("financial.revenue.submit"), submitDraft);
router.get("/transactions", requirePermission("financial.transaction.read_own"), getTransactions);
router.get("/transactions/:transactionId", requirePermission("financial.transaction.read_own"), getTransaction);
router.post("/transactions/:transactionId/payments", requirePermission("financial.payment.record_own"), recordPayment);
router.get("/transactions/:transactionId/payments", requirePermission("financial.payment.read_own"), getPayments);
router.get("/reports/revenue", requirePermission("financial.revenue.read"), getEmployeeReport);
router.get("/admin/reports", requirePermission("financial.reports.admin"), getAdminReport);
router.get("/admin/transactions", requirePermission("financial.transactions.admin"), getAdminTransactions);
router.get("/admin/transactions/:transactionId/audit", requirePermission("financial.transactions.admin"), getAuditHistory);
router.post("/admin/transactions/:transactionId/drafts", requirePermission("financial.transactions.admin"), createDraft);
router.post("/admin/transactions/:transactionId/void", requirePermission("financial.transactions.admin"), voidTransaction);
router.post("/admin/transactions/:transactionId/payments", requirePermission("financial.transactions.admin"), recordPayment);
router.post("/admin/transactions/:transactionId/payments/reverse", requirePermission("financial.transactions.admin"), reversePayment);
router.get("/admin/documents", requirePermission("financial.documents.admin"), listAdminDocuments);
router.get("/admin/documents/:documentId/download", requirePermission("financial.documents.admin"), downloadRevenueDocument);
router.get("/admin/documents/:documentId/extractions", requirePermission("financial.documents.admin"), getExtractions);
router.get("/admin/exceptions", requirePermission("financial.exceptions.admin"), getDocumentExceptions);

export default router;
