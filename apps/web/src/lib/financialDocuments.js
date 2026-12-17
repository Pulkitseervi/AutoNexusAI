import { apiRequest } from "./api.js";
import { supabase } from "./supabase.js";

const maxUploadBytes = 50 * 1024 * 1024;
const fileMimes = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
};

async function sha256(file) {
  if (!globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) {
    throw new Error("Secure file upload is unavailable in this browser.");
  }
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

export async function uploadFinancialDocument(file) {
  if (!file || file.size < 1 || file.size > maxUploadBytes) {
    throw new Error("Choose a non-empty PDF or Excel file smaller than 50 MB.");
  }
  if (!supabase) throw new Error("Supabase Storage is not configured in this browser.");

  const extension = file.name.split(".").at(-1)?.toLowerCase();
  const mimeType = fileMimes[extension];
  if (!mimeType) throw new Error("Use PDF, XLSX or XLS format.");

  const intake = await apiRequest("/api/financial/uploads/intake", {
    method: "POST",
    body: {
      filename: file.name,
      mimeType,
      size: file.size,
      sha256: await sha256(file),
      idempotencyKey: crypto.randomUUID(),
    },
  });

  if (!intake.alreadyExists) {
    const { error } = await supabase.storage.from("financial-documents").upload(intake.objectPath, file, {
      contentType: mimeType,
      upsert: false,
    });
    if (error && error.statusCode !== "409" && !["Duplicate", "The resource already exists"].includes(error.message)) {
      throw new Error("The private file upload did not finish. Retry the upload or enter the record manually.");
    }
  }

  await apiRequest(`/api/financial/uploads/${intake.documentId}/complete`, { method: "POST", body: {} });
  return intake;
}
