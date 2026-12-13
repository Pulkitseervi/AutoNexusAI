import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { getCurrentIdentity } from "../../lib/api.js";
import { isSupabaseBrowserConfigured, supabase } from "../../lib/supabase.js";

const AuthContext = createContext(null);
const emptyIdentity = {
  token: null,
  profile: null,
  permissions: [],
  loading: false,
  error: null,
};

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [identity, setIdentity] = useState(emptyIdentity);

  useEffect(() => {
    if (!supabase) {
      setSessionLoading(false);
      return undefined;
    }

    let isActive = true;
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (isActive) {
        setSession(nextSession);
        setSessionLoading(false);
      }
    });

    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (isActive) {
          setSession(error ? null : data.session);
          setSessionLoading(false);
        }
      })
      .catch(() => {
        if (isActive) {
          setSession(null);
          setSessionLoading(false);
        }
      });

    return () => {
      isActive = false;
      subscription.unsubscribe();
    };
  }, []);

  const accessToken = session?.access_token ?? null;

  useEffect(() => {
    if (sessionLoading) {
      return undefined;
    }

    if (!accessToken) {
      setIdentity(emptyIdentity);
      return undefined;
    }

    let isActive = true;
    setIdentity({ ...emptyIdentity, token: accessToken, loading: true });

    getCurrentIdentity(accessToken)
      .then((result) => {
        if (isActive) {
          setIdentity({
            token: accessToken,
            profile: result.profile,
            permissions: Array.isArray(result.permissions) ? result.permissions : [],
            loading: false,
            error: null,
          });
        }
      })
      .catch((error) => {
        if (isActive) {
          setIdentity({
            ...emptyIdentity,
            token: accessToken,
            error: error.message,
          });
        }
      });

    return () => {
      isActive = false;
    };
  }, [accessToken, sessionLoading]);

  const signIn = useCallback(async (email, password) => {
    if (!supabase) {
      throw new Error("Supabase Auth is not configured. Add the VITE_SUPABASE settings to .env.");
    }

    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (error) {
      throw error;
    }
  }, []);

  const signOut = useCallback(async () => {
    if (!supabase) {
      return;
    }

    const { error } = await supabase.auth.signOut();

    if (error) {
      throw error;
    }
  }, []);

  const identityMatchesSession = identity.token === accessToken;
  const value = useMemo(
    () => ({
      user: session?.user ?? null,
      profile: identityMatchesSession ? identity.profile : null,
      permissions: identityMatchesSession ? identity.permissions : [],
      error: identityMatchesSession ? identity.error : null,
      isLoading:
        sessionLoading ||
        Boolean(accessToken && (!identityMatchesSession || identity.loading)),
      isSupabaseConfigured: isSupabaseBrowserConfigured,
      signIn,
      signOut,
    }),
    [
      accessToken,
      identity.error,
      identity.loading,
      identity.permissions,
      identity.profile,
      identityMatchesSession,
      session?.user,
      sessionLoading,
      signIn,
      signOut,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider.");
  }

  return context;
}
