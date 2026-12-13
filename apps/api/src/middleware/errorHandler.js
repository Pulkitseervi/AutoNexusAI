export function errorHandler(error, _request, response, next) {
  if (response.headersSent) {
    return next(error);
  }

  console.error(error);
  return response.status(500).json({ error: "An unexpected server error occurred." });
}
