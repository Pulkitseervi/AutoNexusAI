import { isSupabaseConfigured } from "../../config/supabase.js";

export function getHealth(_request, response) {
  response.json({
    status: "ok",
    service: "autonexus-api",
    supabaseConfigured: isSupabaseConfigured,
  });
}
