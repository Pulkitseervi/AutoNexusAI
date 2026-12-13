import { API_AUTH_ME_ENDPOINT, API_HEALTH_ENDPOINT } from "@autonexus/shared";
import { supabase } from "./supabase.js";

const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

export async function getApiHealth() {
  const response = await fetch(`${apiBaseUrl}${API_HEALTH_ENDPOINT}`);

  if (!response.ok) {
    throw new Error(`API returned HTTP ${response.status}`);
  }

  return response.json();
}

export async function getCurrentIdentity(accessToken) {
  const response = await fetch(`${apiBaseUrl}${API_AUTH_ME_ENDPOINT}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(payload?.error || "Could not load the signed-in account.");
  }

  return payload;
}

export async function apiRequest(path, { method = "GET", body, signal } = {}) {
  if (!supabase) {
    throw new Error("Supabase is not configured. Add the VITE_SUPABASE settings to .env.");
  }

  const { data, error } = await supabase.auth.getSession();
  if (error) throw new Error("Could not restore your signed-in session. Please sign in again.");
  const accessToken = data.session?.access_token;
  if (!accessToken) throw new Error("Your session has expired. Please sign in again.");

  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/json",
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetch(`${apiBaseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(payload?.error || `The request failed (HTTP ${response.status}).`);
  }

  return payload;
}
