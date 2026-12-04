/**
 * 키즈노트 사진 한 장을 숨기거나 되살린다.
 *
 *   POST /api/edits/photo   { passcode, photo_id, post_id?, hidden }
 *
 * photo_id 는 사진 경로다(/wp-content/uploads/...). 좋아요·사진 댓글과 같은
 * 이름이라, 되살리면 그동안의 좋아요·댓글도 그대로 돌아온다. R2 파일은
 * 지우지 않는다 — 화면에서만 빠진다.
 *
 * 올린 사진(/api/uploads/...)은 여기가 아니라 DELETE /api/uploads/{id} 로 내린다.
 */
import { json, badRequest, readJson, requireAdmin } from "../../_lib.js";

const MAX_PHOTO_ID = 400;

export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  if (!body) return badRequest("invalid JSON");

  const blocked = await requireAdmin(request, env, body);
  if (blocked) return blocked;

  const photoId = String(body.photo_id ?? "").trim();
  if (!photoId.startsWith("/wp-content/uploads/") || photoId.length > MAX_PHOTO_ID) {
    return badRequest("photo_id must be a kidsnote photo path");
  }
  const postId = String(body.post_id ?? "").trim().slice(0, 20);

  if (body.hidden) {
    await env.DB
      .prepare(
        `INSERT INTO hidden_photos (photo_id, post_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT(photo_id) DO NOTHING`,
      )
      .bind(photoId, postId, Date.now())
      .run();
  } else {
    await env.DB.prepare("DELETE FROM hidden_photos WHERE photo_id = ?").bind(photoId).run();
  }
  return json({ ok: true, photo_id: photoId, hidden: Boolean(body.hidden) });
}
