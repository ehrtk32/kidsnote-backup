/**
 * 관리자가 고친 키즈노트 글·사진.
 *
 *   GET  /api/edits
 *        → { posts: { "<post_id>": { hidden, title, content } }, hidden_photos: [path, …] }
 *   POST /api/edits   { passcode, post_id, hidden?, title?, content?, reset? }
 *
 * Notion 원본은 건드리지 않는다. 화면이 posts.json 을 받은 뒤 이것을 덧씌운다.
 * export 가 매일 dist 를 다시 만들어도 여기 있는 건 남는다 — 사람이 손댄 것을
 * dist 에 두면 다음 cron 이 지운다.
 *
 * POST 의 필드는 "보낸 것만 바꾼다". 보내지 않으면 그대로 두고, null 을 보내면
 * 원래대로 되돌린다. reset 이면 행을 지워 전부 원래대로. 바꾼 결과가 전부
 * 원래 상태면 행을 지운다 — 빈 행이 쌓이면 "고친 글" 이 늘어난 것처럼 보인다.
 *
 * 숨김은 정리용이다. 화면에서 빠질 뿐 /data/posts/{id}.json 과 사진 파일은
 * 주소를 아는 사람이면 여전히 열린다(2026-12-04 사용자가 정한 범위).
 */
import { json, badRequest, readJson, requireAdmin } from "../_lib.js";

const MAX_TITLE = 300;
const MAX_CONTENT = 400_000;

export async function onRequestGet({ env }) {
  const [posts, photos] = await Promise.all([
    env.DB.prepare("SELECT post_id, hidden, title, content FROM post_edits").all(),
    env.DB.prepare("SELECT photo_id FROM hidden_photos").all(),
  ]);
  const map = {};
  for (const row of posts.results) {
    map[row.post_id] = { hidden: Boolean(row.hidden), title: row.title, content: row.content };
  }
  return json(
    { posts: map, hidden_photos: photos.results.map((r) => r.photo_id) },
    200,
  );
}

/**
 * 편집기는 관리자만 쓰지만 결과는 모든 방문자에게 그려진다. 브라우저가
 * 저장 전에 한 번 거르고(sanitizeEditedHtml), 여기서 한 번 더 막는다.
 */
function unsafeHtml(html) {
  return /<\s*(script|iframe|object|embed|link|meta|style)\b/i.test(html)
    || /\son[a-z]+\s*=/i.test(html)
    || /javascript\s*:/i.test(html);
}

export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  if (!body) return badRequest("invalid JSON");

  const blocked = await requireAdmin(request, env, body);
  if (blocked) return blocked;

  const postId = String(body.post_id ?? "").trim();
  if (!/^\d{1,20}$/.test(postId)) return badRequest("post_id must be a kidsnote report id");

  if (body.reset) {
    await env.DB.prepare("DELETE FROM post_edits WHERE post_id = ?").bind(postId).run();
    return json({ ok: true, edit: null });
  }

  const current = await env.DB
    .prepare("SELECT hidden, title, content FROM post_edits WHERE post_id = ?")
    .bind(postId)
    .first();
  const next = {
    hidden: current ? Boolean(current.hidden) : false,
    title: current?.title ?? null,
    content: current?.content ?? null,
  };

  if ("hidden" in body) next.hidden = Boolean(body.hidden);
  if ("title" in body) {
    const title = body.title === null ? null : String(body.title).trim();
    if (title !== null && title.length > MAX_TITLE) return badRequest(`title is longer than ${MAX_TITLE}`);
    next.title = title || null;
  }
  if ("content" in body) {
    const content = body.content === null ? null : String(body.content);
    if (content !== null) {
      if (content.length > MAX_CONTENT) return badRequest("content is too long");
      if (unsafeHtml(content)) return badRequest("content contains scripts or event handlers");
    }
    next.content = content;
  }

  if (!next.hidden && next.title === null && next.content === null) {
    await env.DB.prepare("DELETE FROM post_edits WHERE post_id = ?").bind(postId).run();
    return json({ ok: true, edit: null });
  }

  await env.DB
    .prepare(
      `INSERT INTO post_edits (post_id, hidden, title, content, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(post_id) DO UPDATE SET
         hidden = excluded.hidden,
         title = excluded.title,
         content = excluded.content,
         updated_at = excluded.updated_at`,
    )
    .bind(postId, next.hidden ? 1 : 0, next.title, next.content, Date.now())
    .run();

  return json({ ok: true, edit: next });
}
