import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
let client = null;
let error = "";
try {
  if (!url || !anonKey) throw new Error("missing configuration");
  client = createClient(url, anonKey, {
    auth: {persistSession:true, autoRefreshToken:true, detectSessionInUrl:true}
  });
} catch {
  error = "Portal database is not configured. Ask the administrator to check the Supabase URL and publishable key in Vercel, then redeploy.";
}
export const configurationError = error;
export const supabase = client;
