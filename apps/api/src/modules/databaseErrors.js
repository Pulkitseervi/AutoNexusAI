export function sendDatabaseError(response, error, fallbackMessage) {
  console.error("Supabase operation failed:", error?.code ?? "unknown", error?.message ?? "unknown error");

  if (error?.code === "42501") {
    return response.status(403).json({ error: "You do not have permission to perform this action." });
  }
  if (error?.code === "P0002") {
    return response.status(404).json({ error: "The requested record was not found." });
  }
  if (error?.code === "55000" || error?.code === "23505") {
    const message = error.code === "23505"
      ? "A record with these details already exists."
      : error.message || "The operation conflicts with the current record state.";
    return response.status(409).json({ error: message });
  }
  if (error?.code === "22023") {
    return response.status(400).json({ error: error.message || "The supplied data is not valid." });
  }
  if (error?.code === "23503" || error?.code === "23514") {
    return response.status(400).json({ error: "The supplied data is not valid." });
  }

  return response.status(500).json({ error: fallbackMessage });
}

export function isUuid(value) {
  return typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function parseRequiredText(value, label, maxLength = 1000) {
  if (typeof value !== "string" || value.trim().length === 0 || value.trim().length > maxLength) {
    return `${label} is required and must be at most ${maxLength} characters.`;
  }
  return null;
}
