import { eliminationWatch } from "./elimination_watch.mjs";
import webpush from "npm:web-push@3.6.7";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "https://muautxnlmnuiszueztes.supabase.co";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const SITE_URL = "https://jacksechler.github.io/pickem-site/";
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type,authorization,apikey,x-pickem-system-secret",
  "access-control-allow-methods": "POST,GET,OPTIONS",
};

type PushConfig = {
  vapid_public: string;
  vapid_private: string;
  subject: string;
  system_secret?: string | null;
};

type PushResult = { sent: number; failed: number; removed_stale: number };

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: cors });
}

async function rest(path: string, init: RequestInit = {}) {
  if (!SERVICE_KEY) throw new Error("Missing server key");
  const headers = new Headers(init.headers || {});
  headers.set("apikey", SERVICE_KEY);
  headers.set("authorization", `Bearer ${SERVICE_KEY}`);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers });
  const text = await res.text();
  if (!res.ok) throw new Error(text || `REST ${res.status}`);
  return text ? JSON.parse(text) : null;
}

async function caller(req: Request) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SERVICE_KEY, authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return await res.json();
}

function pageUrl(page: string) {
  const allowed = new Set(["home", "picks", "league", "standings", "stats", "playoffs"]);
  const p = allowed.has(page) ? page : "home";
  return `${SITE_URL}?page=${encodeURIComponent(p)}`;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map(k => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function sameAnswer(a: unknown, b: unknown) {
  return canonical(a) === canonical(b);
}

function safeName(profile: any) {
  return String(profile?.display_name || profile?.username || "A player");
}

function constantTimeEqual(a: string, b: string) {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) diff |= (x[i % Math.max(1, x.length)] || 0) ^ (y[i % Math.max(1, y.length)] || 0);
  return diff === 0;
}

async function loadPushConfig(): Promise<PushConfig> {
  const rows = await rest("push_config?singleton=eq.true&select=vapid_public,vapid_private,subject,system_secret");
  const cfg = rows?.[0];
  if (!cfg?.vapid_public || !cfg?.vapid_private || !cfg?.subject) throw new Error("Push is not configured");
  return cfg;
}

async function sendPush(cfg: PushConfig, title: string, message: string, page: string, targetUserId: string | null = null, tag?: string): Promise<PushResult> {
  webpush.setVapidDetails(cfg.subject, cfg.vapid_public, cfg.vapid_private);
  let query = "push_subscriptions?select=id,user_id,endpoint,p256dh,auth_key";
  if (targetUserId) query += `&user_id=eq.${encodeURIComponent(targetUserId)}`;
  const subscriptions = await rest(query);
  if (!Array.isArray(subscriptions) || subscriptions.length === 0) return { sent: 0, failed: 0, removed_stale: 0 };

  const payload = JSON.stringify({ title, body: message, url: pageUrl(page), tag });
  let sent = 0, failed = 0;
  const stale: string[] = [];

  await Promise.all(subscriptions.map(async (s: any) => {
    try {
      await webpush.sendNotification({
        endpoint: s.endpoint,
        keys: { p256dh: s.p256dh, auth: s.auth_key },
      }, payload, { TTL: tag ? 300 : 3600 });
      sent++;
    } catch (e: any) {
      failed++;
      const code = Number(e?.statusCode || e?.status || 0);
      if (code === 404 || code === 410) stale.push(String(s.id));
      console.error("push failed", code, e?.message || e);
    }
  }));

  for (const id of stale) {
    try { await rest(`push_subscriptions?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" }); } catch {}
  }
  return { sent, failed, removed_stale: stale.length };
}

async function claimEvent(eventKey: string, kind: string, weekId: string | null = null, userId: string | null = null) {
  const body: Record<string, unknown> = { event_key: eventKey, kind };
  if (weekId) body.week_id = weekId;
  if (userId) body.user_id = userId;
  const rows = await rest("notification_automation_log?on_conflict=event_key", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify(body),
  });
  return Array.isArray(rows) && rows.length > 0;
}

async function processAchievements(cfg: PushConfig, w: any, profiles: any[], submittedIds?: string[]) {
  if (w.phase === "playoff") return { unicorns: 0, perfects: 0 };
  const weekId = String(w.id);
  const subs = submittedIds || (await rest(`submissions?week_id=eq.${encodeURIComponent(weekId)}&select=user_id`)).map((s: any) => String(s.user_id));
  if (!subs.length) return { unicorns: 0, perfects: 0 };

  const [questions, picks] = await Promise.all([
    rest(`questions?week_id=eq.${encodeURIComponent(weekId)}&select=id,position,prompt,result,counts_for_score&order=position.asc`),
    rest(`picks?week_id=eq.${encodeURIComponent(weekId)}&select=user_id,question_id,answer`),
  ]);
  const scored = (questions || []).filter((q: any) => q.counts_for_score !== false);
  const profileMap = new Map(profiles.map((p: any) => [String(p.id), p]));
  const pickMap = new Map<string, unknown>();
  for (const p of picks || []) pickMap.set(`${p.user_id}:${p.question_id}`, p.answer);

  let unicorns = 0;
  for (const q of scored) {
    if (q.result === null || q.result === undefined) continue;
    const correct = subs.filter((uid: string) => {
      const key = `${uid}:${q.id}`;
      return pickMap.has(key) && sameAnswer(pickMap.get(key), q.result);
    });
    if (correct.length !== 1) continue;
    const uid = correct[0];
    if (!(await claimEvent(`unicorn:${q.id}`, "unicorn", weekId, uid))) continue;
    const name = safeName(profileMap.get(uid));
    const prompt = String(q.prompt || "that pick").replace(/\s+/g, " ").slice(0, 90);
    await sendPush(cfg, `🦄 UNICORN — ${name}`, `${name} was the only player to get “${prompt}” right in ${w.name}. +3 bonus!`, "league");
    unicorns++;
  }

  let perfects = 0;
  if (scored.length > 0 && scored.every((q: any) => q.result !== null && q.result !== undefined)) {
    for (const uid of subs) {
      let correct = 0;
      for (const q of scored) {
        const key = `${uid}:${q.id}`;
        if (pickMap.has(key) && sameAnswer(pickMap.get(key), q.result)) correct++;
      }
      if (correct !== scored.length) continue;
      if (!(await claimEvent(`perfect:${weekId}:${uid}`, "perfect_week", weekId, uid))) continue;
      const name = safeName(profileMap.get(uid));
      await sendPush(cfg, `🔥 PERFECT WEEK — ${name}`, `${name} went ${scored.length}/${scored.length} in ${w.name}. Perfect Round: +5 bonus!`, "league");
      perfects++;
    }
  }
  return { unicorns, perfects };
}

// The public login page needs only the current stage. Zero means normal seasonal styling.
async function currentTheme() {
  const seasons = await rest("seasons?select=id&order=year.desc,created_at.desc&limit=1");
  const seasonId = seasons?.[0]?.id;
  if (!seasonId) return json({ round: 0 });
  const settings = await rest(`postseason_seasons?season_id=eq.${seasonId}&select=status`);
  if (settings?.[0]?.status !== "live") return json({ round: 0 });
  const rounds = await rest(`playoff_rounds?season_id=eq.${seasonId}&select=round_number,status&order=round_number.desc&limit=1`);
  const last = rounds?.[0];
  return json({ round: Math.min(4, (last?.round_number || 1) + (last?.status === "finalized" ? 1 : 0)) });
}

async function watchSnapshot(weekId: string) {
  return await rest("rpc/pickem_playoff_watch_snapshot", {
    method: "POST",
    body: JSON.stringify({ p_week_id: weekId }),
  });
}

async function watchPanel(userId: string, weekId: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(weekId)) return json({ error: "Invalid week" }, 400);
  const member = await rest(`profiles?id=eq.${encodeURIComponent(userId)}&select=id`);
  if (!member?.length) return json({ error: "Members only" }, 403);
  const alerts = eliminationWatch(await watchSnapshot(weekId)).map(({ message }) => ({ message }));
  return Response.json({ alerts }, { headers: { ...cors, "cache-control": "private, no-store" } });
}

async function sendEliminationWatch(cfg: PushConfig, weekId: string) {
  const card = await watchSnapshot(weekId);
  const alerts = eliminationWatch(card);
  if (!alerts.length) return 0;
  // Corrections can change the snapshot without changing the outcome that prompted a push.
  const keyed = await Promise.all(alerts.map(async alert => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(alert.outcomeKey));
    const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
    const key = `playoff-watch:${card.roundId}:${alert.userId}:${alert.questionId}:${hash}`;
    return { key, ...alert };
  }));
  const claimed = await rest("rpc/pickem_claim_playoff_watch", {
    method: "POST",
    body: JSON.stringify({
      p_week_id: weekId, p_revision: card.revision,
      p_events: keyed.map(({ key, userId }) => ({ key, userId })),
    }),
  });
  const keys = new Set(claimed.map((row: { event_key: string }) => row.event_key));
  let sent = 0;
  for (const alert of keyed) {
    if (!keys.delete(alert.key)) continue;
    let retry = false;
    try {
      const title = "Elimination Watch · " + card.label;
      const result = await sendPush(cfg, title, alert.message, "playoffs", null, alert.key);
      if (result.sent > 0) sent++;
      else retry = result.failed > result.removed_stale;
    } catch {
      retry = true;
    }
    // Retry only failed deliveries. A future tick must prove the condition again.
    if (retry) {
      await rest(`notification_automation_log?kind=eq.playoff_elimination_watch&event_key=eq.${encodeURIComponent(alert.key)}`, { method: "DELETE" });
    }
  }
  return sent;
}

async function systemTick(req: Request) {
  const cfg = await loadPushConfig();
  const supplied = req.headers.get("x-pickem-system-secret") || "";
  if (!cfg.system_secret || !supplied || !constantTimeEqual(supplied, cfg.system_secret)) return json({ error: "Forbidden" }, 403);

  const now = Date.now();
  const profiles = await rest("profiles?select=id,display_name,username,role");
  const activeWeeks = await rest("weeks?is_active=eq.true&select=id,number,name,lock_at,status,auto_locked_at,published_at,phase,questions_released_at");
  let reminders = 0, locks = 0, unicorns = 0, perfects = 0, finals = 0, playoffAlerts = 0;

  for (const w of activeWeeks || []) {
    if (w.phase === "playoff" && (!w.questions_released_at || w.status === "published")) continue;
    const lockMs = new Date(w.lock_at).getTime();
    const subsRows = await rest(`submissions?week_id=eq.${encodeURIComponent(w.id)}&select=user_id`);
    const submittedIds = (subsRows || []).map((s: any) => String(s.user_id));
    const submittedSet = new Set(submittedIds);

    if (w.status !== "published" && lockMs > now) {
      const hoursLeft = (lockMs - now) / 3600000;
      let bucket: 12 | 6 | 1 | null = null;
      if (hoursLeft > 6 && hoursLeft <= 12) bucket = 12;
      else if (hoursLeft > 1 && hoursLeft <= 6) bucket = 6;
      else if (hoursLeft > 0 && hoursLeft <= 1) bucket = 1;

      if (bucket) {
        for (const p of profiles || []) {
          const uid = String(p.id);
          if (submittedSet.has(uid)) continue;
          const eventKey = `reminder:${w.id}:${uid}:${bucket}`;
          if (!(await claimEvent(eventKey, `deadline_${bucket}h`, String(w.id), uid))) continue;
          const first = safeName(p).split(/\s+/)[0] || "Hey";
          if (bucket === 12) {
            await sendPush(cfg, `⏰ ${w.name}: 12 hours left`, `${first}, you still need to submit your picks. There’s plenty of time, but don’t forget.`, "picks", uid);
          } else if (bucket === 6) {
            await sendPush(cfg, `⚠️ ${w.name}: 6 hours left`, `${first}, your picks still aren’t in. Get them submitted before the deadline.`, "picks", uid);
          } else {
            await sendPush(cfg, `🚨 1 HOUR LEFT — PICKS NOT IN`, `${first}, submit ${w.name} NOW before the league locks.`, "picks", uid);
          }
          reminders++;
        }
      }
    }

    if (lockMs <= now) {
      if (await claimEvent(`locked:${w.id}`, "week_locked", String(w.id))) {
        const early = Boolean(w.auto_locked_at);
        await sendPush(
          cfg,
          early ? `🔒 ${w.name} locked early!` : `🔒 ${w.name} is locked`,
          early ? (w.phase === "playoff" ? "All active contenders are in. League picks are live!" : "All 8 players are in. League picks are live — see who everyone took!") : "Picks are closed. League picks are live — follow the weekend scoreboard.",
          "league",
        );
        locks++;
      }
      if (w.phase === "playoff") {
        playoffAlerts += await sendEliminationWatch(cfg, String(w.id));
        continue;
      }
      const a = await processAchievements(cfg, w, profiles || [], submittedIds);
      unicorns += a.unicorns;
      perfects += a.perfects;
    }
  }

  const published = await rest("weeks?status=eq.published&select=id,number,name,lock_at,status,auto_locked_at,published_at,phase,questions_released_at&order=number.asc");
  for (const w of published || []) {
    const key = `published:${w.id}`;
    if (!(await claimEvent(key, "week_final", String(w.id)))) continue;
    // A final publish can happen quickly after the last result, so do one last achievement check first.
    const a = await processAchievements(cfg, w, profiles || []);
    unicorns += a.unicorns;
    perfects += a.perfects;
    await sendPush(cfg, `🏁 ${w.name} is final!`, "The week is over. Check the updated leaderboard, season standings, and your new stats.", "standings");
    finals++;
  }

  return json({ ok: true, reminders, locks, unicorns, perfects, finals, playoffAlerts, checked_at: new Date().toISOString() });
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (!SERVICE_KEY) return json({ error: "Server configuration error" }, 500);

  if (url.pathname.endsWith("/system-tick") && req.method === "POST") {
    try { return await systemTick(req); }
    catch (e: any) {
      console.error("system tick failed", e?.message || e);
      return json({ error: "Automatic notification check failed" }, 500);
    }
  }

  if (req.method === "GET" && url.pathname.endsWith("/playoff-theme")) {
    try { return await currentTheme(); }
    catch { return json({ error: "Season unavailable" }, 503); }
  }

  const user = await caller(req);
  if (!user?.id) return json({ error: "Sign in first" }, 401);

  if (req.method === "GET" && url.pathname.endsWith("/elimination-watch")) {
    try { return await watchPanel(user.id, url.searchParams.get("week") || ""); }
    catch { return json({ error: "Elimination Watch unavailable" }, 503); }
  }

  if (req.method === "GET") {
    const own = await rest(`push_subscriptions?user_id=eq.${encodeURIComponent(user.id)}&select=id`);
    return json({ enabled: Array.isArray(own) && own.length > 0, devices: Array.isArray(own) ? own.length : 0 });
  }

  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const roles = await rest(`profiles?id=eq.${encodeURIComponent(user.id)}&select=role`);
  if (!roles?.[0] || roles[0].role !== "commissioner") return json({ error: "Commissioner only" }, 403);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  const title = String(body?.title || "").trim().slice(0, 80);
  const message = String(body?.body || "").trim().slice(0, 220);
  const targetUserId = body?.target_user_id ? String(body.target_user_id) : null;
  const page = String(body?.page || "home");
  if (!title || !message) return json({ error: "Title and message are required" }, 400);

  const cfg = await loadPushConfig();
  const result = await sendPush(cfg, title, message, page, targetUserId);
  return json({ ok: true, ...result, message: result.sent === 0 ? "No enabled devices for that recipient." : undefined });
});
