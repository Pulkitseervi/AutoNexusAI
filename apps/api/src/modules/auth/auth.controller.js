export function getCurrentIdentity(request, response) {
  response.json({
    user: request.auth.user,
    profile: {
      displayName: request.auth.profile.display_name,
      role: request.auth.role,
    },
    permissions: request.auth.permissions,
  });
}
