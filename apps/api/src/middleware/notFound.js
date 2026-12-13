export function notFoundHandler(_request, response) {
  response.status(404).json({ error: "Route not found." });
}
