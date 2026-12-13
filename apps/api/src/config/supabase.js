import { createClient } from "@supabase/supabase-js";

export const supabaseUrl = process.env.SUPABASE_URL?.trim();
export const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim();

if (Boolean(supabaseUrl) !== Boolean(supabasePublishableKey)) {
  throw new Error("Set both SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY, or leave both blank.");
}

export const isSupabaseConfigured = Boolean(supabaseUrl && supabasePublishableKey);

// This client uses a publishable key only. Do not replace it with a secret or
// service_role key; privileged database access needs a separate security design.
export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabasePublishableKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    })
  : null;

export function createUserScopedSupabaseClient(accessToken) {
  if (!isSupabaseConfigured) {
    return null;
  }

  return createClient(supabaseUrl, supabasePublishableKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
}
