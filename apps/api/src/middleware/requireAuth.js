import { createUserScopedSupabaseClient, isSupabaseConfigured, supabase } from "../config/supabase.js";

function failAuthorizationData(response) {
  return response.status(503).json({ error: "Authorization data is unavailable." });
}

export async function requireAuth(request, response, next) {
  if (!isSupabaseConfigured || !supabase) {
    return response.status(503).json({ error: "Supabase Authentication is not configured." });
  }

  const authorization = request.get("authorization") ?? "";
  const tokenMatch = authorization.match(/^Bearer\s+(\S+)$/i);

  if (!tokenMatch) {
    return response.status(401).json({ error: "Authentication is required." });
  }

  const accessToken = tokenMatch[1];

  try {
    const { data: authData, error: authError } = await supabase.auth.getUser(accessToken);

    if (authError) {
      if (authError.status === 401 || authError.status === 403) {
        return response.status(401).json({ error: "The access token is invalid or expired." });
      }

      console.error("Supabase Auth token verification failed:", authError.message);
      return response.status(503).json({ error: "Authentication service is unavailable." });
    }

    if (!authData.user) {
      return response.status(401).json({ error: "The access token is invalid or expired." });
    }

    const userSupabase = createUserScopedSupabaseClient(accessToken);
    const { data: profile, error: profileError } = await userSupabase
      .from("profiles")
      .select("user_id, role_id, display_name, is_active")
      .eq("user_id", authData.user.id)
      .maybeSingle();

    if (profileError) {
      console.error("Could not load authorization profile:", profileError.message);
      return failAuthorizationData(response);
    }

    if (!profile || !profile.is_active) {
      return response.status(403).json({ error: "This account is not active or provisioned." });
    }

    const { data: role, error: roleError } = await userSupabase
      .from("roles")
      .select("role_id, role_key, role_name")
      .eq("role_id", profile.role_id)
      .maybeSingle();

    if (roleError || !role) {
      if (roleError) {
        console.error("Could not load authorization role:", roleError.message);
      }
      return failAuthorizationData(response);
    }

    const { data: assignments, error: assignmentsError } = await userSupabase
      .from("role_permissions")
      .select("permission_id")
      .eq("role_id", profile.role_id);

    if (assignmentsError) {
      console.error("Could not load role permissions:", assignmentsError.message);
      return failAuthorizationData(response);
    }

    let permissions = [];

    if (assignments?.length) {
      const permissionIds = assignments.map((assignment) => assignment.permission_id);
      const { data: permissionRows, error: permissionsError } = await userSupabase
        .from("permissions")
        .select("permission_key, admin_only")
        .in("permission_id", permissionIds);

      if (permissionsError) {
        console.error("Could not load permission definitions:", permissionsError.message);
        return failAuthorizationData(response);
      }

      permissions = (permissionRows ?? [])
        .filter((permission) => role.role_key === "admin" || !permission.admin_only)
        .map((permission) => permission.permission_key);
    }

    request.auth = {
      user: {
        id: authData.user.id,
        email: authData.user.email ?? null,
      },
      profile,
      role: {
        key: role.role_key,
        name: role.role_name,
      },
      permissions,
    };
    request.supabase = userSupabase;

    return next();
  } catch (error) {
    console.error("Authentication middleware failed:", error.message);
    return response.status(503).json({ error: "Authentication service is unavailable." });
  }
}
