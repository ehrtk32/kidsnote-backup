/**
 * 기기 목록 (관리자).
 *
 *   POST /api/devices/list   { passcode }
 *
 * GET 이 아닌 이유: 관리자 비번을 본문으로 받는 다른 API 와 맞춘다.
 */
import { json, badRequest, readJson, requireAdmin } from "../../_lib.js";

export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  if (!body) return badRequest("invalid JSON");
  const blocked = await requireAdmin(request, env, body);
  if (blocked) return blocked;

  const { results } = await env.DB
    .prepare(
      `SELECT d.device_id, d.name, d.user_agent, d.first_seen, d.last_seen, d.visits,
              (SELECT COUNT(*) FROM comments c WHERE c.device_id = d.device_id) AS comments
         FROM devices d
        ORDER BY d.last_seen DESC
        LIMIT 500`,
    )
    .all();
  return json({ devices: results });
}
