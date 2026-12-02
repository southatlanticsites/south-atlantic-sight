// Supabase Edge Function "invite-client".
// Called from the Admin tab of the Culver's map. Only admins may use it.
//   { action: "invite", email, full_name, company, team_id }  -> emails an invitation (or a
//        password-reset link if they already have an account) and adds them to the team
//   { action: "resend", email }                                -> sends a fresh set-password link
// Supabase provides SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY automatically.
import { createClient } from "npm:@supabase/supabase-js@2";

const MAP_URL = "https://southatlanticsites.github.io/south-atlantic-sight/culvers/";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "POST only" });

  const url = Deno.env.get("SUPABASE_URL")!;
  const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // who is calling?
  const caller = createClient(url, anon, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: me } = await caller.auth.getUser();
  if (!me?.user) return reply(401, { error: "Please sign in again." });

  const admin = createClient(url, service, { auth: { persistSession: false } });
  const { data: prof } = await admin.from("profiles").select("is_admin").eq("id", me.user.id).single();
  if (!prof?.is_admin) return reply(403, { error: "Only South Atlantic Sites admins can invite people." });

  let body: Record<string, string>;
  try { body = await req.json(); } catch { return reply(400, { error: "Bad request." }); }
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply(400, { error: "That email address doesn't look right." });

  const { data: existing } = await admin.from("profiles").select("id").eq("email", email).maybeSingle();

  if (body.action === "resend") {
    if (!existing) return reply(404, { error: "No account for that email yet. Use Invite instead." });
    const { error } = await admin.auth.resetPasswordForEmail(email, { redirectTo: MAP_URL });
    return error ? reply(400, { error: error.message }) : reply(200, { ok: true, sent: "reset" });
  }

  const teamId = String(body.team_id ?? "");
  const { data: team } = await admin.from("teams").select("id, name").eq("id", teamId).maybeSingle();
  if (!team) return reply(400, { error: "Pick a team first." });

  let userId = existing?.id as string | undefined;
  let sent = "added";
  if (!userId) {
    const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
      data: { full_name: String(body.full_name ?? "").trim(), company: String(body.company ?? "").trim() },
      redirectTo: MAP_URL,
    });
    if (error) return reply(400, { error: error.message });
    userId = data.user.id;
    sent = "invite";
    // the profile row is made by a database trigger; wait for it briefly
    for (let i = 0; i < 10; i++) {
      const { data: p } = await admin.from("profiles").select("id").eq("id", userId).maybeSingle();
      if (p) break;
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  const { error: mErr } = await admin.from("team_members").upsert({ team_id: team.id, user_id: userId }, { onConflict: "team_id,user_id" });
  if (mErr) return reply(400, { error: mErr.message });
  return reply(200, { ok: true, sent, team: team.name });
});
