// Supabase Edge Function "invite-client".
// Called from the Admin tab of the Culver's map. Only admins may use it.
//   { action: "invite", email, full_name, company, team_id }  -> emails an invitation (or a
//        password-reset link if they already have an account) and adds them to the team
//   { action: "resend", email }                                -> sends a fresh set-password link
//   optional "map": which map the emailed link opens (see MAPS); defaults to the Culver's map
// Supabase provides SUPABASE_URL and the project's secret key(s) automatically.
import { createClient } from "npm:@supabase/supabase-js@2";

const BASE = "https://map.southatlanticsites.com/";
const MAPS: Record<string, string> = {
  "culvers": BASE + "culvers/",
  "carolina-cuppa": BASE + "scooters/carolina-cuppa/",
  "west-triad": BASE + "scooters/west-triad/",
  "hub": BASE,
  "primrose-raleigh": BASE + "primrose/raleigh/",
  "parkway-raleigh": BASE + "parkway-raleigh/",
};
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
  // newer projects: SUPABASE_SECRET_KEYS is a JSON dictionary; older ones: SUPABASE_SERVICE_ROLE_KEY
  let service = "";
  try { service = Object.values(JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"))[0] as string ?? ""; } catch { /* use legacy */ }
  if (!service) service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });

  // who is calling? (the browser sends the signed-in user's access token)
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: me } = token ? await admin.auth.getUser(token) : { data: null };
  if (!me?.user) return reply(401, { error: "Please sign in again." });

  const { data: prof } = await admin.from("profiles").select("is_admin").eq("id", me.user.id).single();
  if (!prof?.is_admin) return reply(403, { error: "Only South Atlantic Sites admins can invite people." });

  let body: Record<string, string>;
  try { body = await req.json(); } catch { return reply(400, { error: "Bad request." }); }
  const MAP_URL = MAPS[String(body.map ?? "")] ?? MAPS["culvers"];

  // Mike approves or denies a broker's client-access request (broker teams)
  if (body.action === "decide") {
    const { data: rq } = await admin.from("invite_requests").select("*").eq("id", String(body.request_id ?? "")).maybeSingle();
    if (!rq || rq.status !== "pending") return reply(404, { error: "That request is no longer pending." });
    const note = String(body.note ?? "").trim().slice(0, 500);
    if (String(body.approve) !== "true") {
      await admin.from("invite_requests").update({ status: "denied", decision_note: note, decided_at: new Date().toISOString() }).eq("id", rq.id);
      return reply(200, { ok: true, status: "denied" });
    }
    if (new Date(rq.agreement_expires_on + "T23:59:59Z") <= new Date()) return reply(400, { error: "That agreement has already expired." });
    // exact shapes come from the site's own boundary files, never from the broker
    let geo: unknown = null, bbox: number[] | null = null, label = "";
    try {
      const want = (rq.scope_areas as string[]).map((x) => x.split(":"));
      const types = [...new Set(want.map((w) => w[0]))];
      const fs: any[] = [];
      for (const t of types) {
        const cj = await (await fetch(BASE + "data/areas-" + t + ".geojson")).json();
        for (const w of want.filter((x) => x[0] === t)) {
          const f = cj.features.find((q: any) => q.properties.id === w[1]);
          if (!f) return reply(400, { error: "An area in that request was not found." });
          fs.push(f);
        }
      }
      const polys: any[] = [];
      for (const f of fs) { if (f.geometry.type === "Polygon") polys.push(f.geometry.coordinates); else polys.push(...f.geometry.coordinates); }
      geo = { type: "MultiPolygon", coordinates: polys };
      let w = 180, so = 90, e = -180, n = -90;
      for (const pl of polys) for (const ring of pl) for (const [x, y] of ring) { if (x < w) w = x; if (x > e) e = x; if (y < so) so = y; if (y > n) n = y; }
      bbox = [w, so, e, n];
      label = fs.map((f: any) => f.properties.n).join("; ");
    } catch { return reply(400, { error: "Could not load the boundary shapes. Try again." }); }
    const cEmail = String(rq.client_email).toLowerCase();
    const { data: ex } = await admin.from("profiles").select("id, is_admin, is_broker").eq("email", cEmail).maybeSingle();
    if (ex && (ex.is_admin || ex.is_broker)) return reply(400, { error: "That email belongs to a SAS login. Clients need their own email." });
    let uid = ex?.id as string | undefined;
    let how = "added";
    if (!uid) {
      const { data, error } = await admin.auth.admin.inviteUserByEmail(cEmail, {
        data: { full_name: rq.client_name, company: rq.client_company }, redirectTo: BASE });
      if (error) return reply(400, { error: error.message });
      uid = data.user.id; how = "invite";
      for (let i = 0; i < 10; i++) {
        const { data: p } = await admin.from("profiles").select("id").eq("id", uid).maybeSingle();
        if (p) break;
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    const { error: mErr } = await admin.from("team_members").upsert({
      team_id: rq.team_id, user_id: uid, role: "client", expires_at: rq.agreement_expires_on + "T23:59:59Z",
      scope_bounds: bbox, scope_geojson: geo, scope_label: label, agreement_url: rq.agreement_url,
      agreement_signed_on: rq.agreement_signed_on, agreement_expires_on: rq.agreement_expires_on,
    }, { onConflict: "team_id,user_id" });
    if (mErr) return reply(400, { error: mErr.message });
    if (how === "added") await admin.auth.resetPasswordForEmail(cEmail, { redirectTo: BASE });
    await admin.from("invite_requests").update({ status: "approved", decision_note: note, decided_at: new Date().toISOString() }).eq("id", rq.id);
    return reply(200, { ok: true, status: "approved", sent: how });
  }
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply(400, { error: "That email address doesn't look right." });

  const { data: existing } = await admin.from("profiles").select("id").eq("email", email).maybeSingle();

  if (body.action === "resend") {
    if (!existing) return reply(404, { error: "No account for that email yet. Use Invite instead." });
    const { error } = await admin.auth.resetPasswordForEmail(email, { redirectTo: MAP_URL });
    return error ? reply(400, { error: error.message }) : reply(200, { ok: true, sent: "reset" });
  }

  // SAS brokers: no team; a login on the firm's domain is treated as a broker by the database
  if (body.role === "broker") {
    if (!email.endsWith("@southatlanticsites.com")) return reply(400, { error: "Brokers need a southatlanticsites.com email." });
    if (existing) {
      await admin.from("profiles").update({ is_broker: true }).eq("id", existing.id).eq("is_admin", false);
      const { error } = await admin.auth.resetPasswordForEmail(email, { redirectTo: MAP_URL });
      return error ? reply(400, { error: error.message }) : reply(200, { ok: true, sent: "reset", team: "SAS brokers" });
    }
    const { error } = await admin.auth.admin.inviteUserByEmail(email, {
      data: { full_name: String(body.full_name ?? "").trim(), company: "South Atlantic Sites" },
      redirectTo: MAP_URL,
    });
    return error ? reply(400, { error: error.message }) : reply(200, { ok: true, sent: "invite", team: "SAS brokers" });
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
  if (sent === "added") {
    // already has an account (e.g. their first link expired): email a fresh set-password link to this map
    const { error } = await admin.auth.resetPasswordForEmail(email, { redirectTo: MAP_URL });
    if (error) return reply(400, { error: error.message });
    sent = "reset";
  }
  return reply(200, { ok: true, sent, team: team.name });
});
