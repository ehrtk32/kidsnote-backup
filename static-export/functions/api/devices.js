/**
 * 기기별 사용자 기록.
 *
 *   POST /api/devices   { device_id, name? }
 *
 * 사이트를 열 때(탭 세션당 한 번)와 이름을 바꿀 때 브라우저가 부른다.
 * 처음 보는 기기면 행을 만들고, 아니면 last_seen·visits·user_agent 를
 * 고친다. name 을 보내지 않으면 이름은 그대로 둔다.
 *
 * 로그인이 없는 사이트라 이름은 기기가 스스로 밝힌 것이다. 누가 "아빠" 라고
 * 적으면 아빠다 — 가족 사이트에서 의도한 수준이다.
 *
 * 목록은 관리자만 본다: POST /api/devices/list
 */
import {
  json, badRequest, readJson, clientIp,
  normalizeDeviceId, normalizeDeviceName,
} from "../_lib.js";

// 한 IP 가 1분에 부를 수 있는 수. 정상 사용은 탭 하나에 한 번이다.
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 30;

export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  if (!body) return badRequest("body must be JSON");

  const deviceId = normalizeDeviceId(body.device_id);
  if (!deviceId) return badRequest("device_id must be a UUID");
  const hasName = "name" in body;
  const name = hasName ? normalizeDeviceName(body.name) : "";
  const userAgent = String(request.headers.get("user-agent") || "").slice(0, 300);
  const now = Date.now();

  const bucketKey = `device:${clientIp(request)}`;
  const bucket = await env.DB
    .prepare("SELECT fails, blocked_until FROM auth_attempts WHERE ip = ?")
    .bind(bucketKey)
    .first();
  if (bucket && bucket.blocked_until > now && bucket.fails >= RATE_MAX) {
    return json({ error: "too many requests" }, 429);
  }

  // visit 는 사이트를 연 것, 이름만 바꾼 호출은 방문으로 세지 않는다.
  const visit = body.visit ? 1 : 0;
  await env.DB.batch([
    env.DB
      .prepare(
        `INSERT INTO devices (device_id, name, user_agent, first_seen, last_seen, visits)
         VALUES (?, ?, ?, ?, ?, 1)
         ON CONFLICT(device_id) DO UPDATE SET
           name = CASE WHEN ? THEN excluded.name ELSE devices.name END,
           user_agent = excluded.user_agent,
           last_seen = excluded.last_seen,
           visits = devices.visits + ?`,
      )
      .bind(deviceId, name, userAgent, now, now, hasName ? 1 : 0, visit),
    env.DB
      .prepare(
        `INSERT INTO auth_attempts (ip, fails, blocked_until, updated_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(ip) DO UPDATE SET
           fails = CASE WHEN auth_attempts.blocked_until > ? THEN auth_attempts.fails + 1 ELSE 1 END,
           blocked_until = CASE WHEN auth_attempts.blocked_until > ? THEN auth_attempts.blocked_until ELSE ? END,
           updated_at = ?`,
      )
      .bind(bucketKey, now + RATE_WINDOW_MS, now, now, now, now + RATE_WINDOW_MS, now),
  ]);

  const row = await env.DB
    .prepare("SELECT name FROM devices WHERE device_id = ?")
    .bind(deviceId)
    .first();
  return json({ ok: true, name: row?.name || "" });
}
