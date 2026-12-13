export function requirePermission(permissionKey) {
  return function permissionMiddleware(request, response, next) {
    if (!request.auth) {
      return response.status(401).json({ error: "Authentication is required." });
    }

    if (!request.auth.permissions.includes(permissionKey)) {
      return response.status(403).json({ error: "You do not have permission to perform this action." });
    }

    return next();
  };
}
