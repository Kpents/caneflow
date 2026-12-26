import { createClient } from "@supabase/supabase-js";
import { authUrlState } from "./auth-flow";
const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const callback = authUrlState(window.location.hash, window.location.search);
export const authCallbackPending = callback.isCallback;
// New projects accept only the frontend publishable key, never a secret/service key.
export const supabase =
  url && key?.startsWith("sb_publishable_")
    ? createClient(url, key, {
        auth: { flowType: callback.flowType, detectSessionInUrl: true },
        global: {
          fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }),
        },
      })
    : null;
