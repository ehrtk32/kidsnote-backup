/**
 * 업로드 묶음이 끝났다고 가족에게 알린다.
 *
 *   POST /api/uploads/done   { passcode, child, photos, videos }
 *
 * 사진 30장을 올리면 `/api/uploads` 가 30번 불린다. 거기서 알리면 폰이 30번
 * 울리므로, 브라우저가 묶음을 다 올린 뒤 이것을 한 번 부른다. 중간에 끊겨
 * 이게 안 불리면 알림만 빠지고 사진은 그대로 있다.
 *
 * 숫자는 브라우저가 센 그대로 믿는다 — 관리자만 부를 수 있고, 틀려 봐야
 * 알림 문구가 틀릴 뿐이다.
 */
import { json, badRequest, readJson, requireAdmin, normalizeChild } from "../../_lib.js";
import { pushNotify, CHILD_NAMES, SITE } from "../../_notify.js";
import { requestTranscode } from "../../_transcode.js";

function count(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 10000 ? n : 0;
}

export async function onRequestPost({ request, env, waitUntil }) {
  const body = await readJson(request);
  if (!body) return badRequest("invalid JSON");

  const blocked = await requireAdmin(request, env, body);
  if (blocked) return blocked;

  const child = normalizeChild(body.child);
  const photos = count(body.photos);
  const videos = count(body.videos);
  if (!photos && !videos) return json({ ok: true, notified: false });

  const what = [
    photos ? `사진 ${photos}장` : "",
    videos ? `영상 ${videos}개` : "",
  ].filter(Boolean).join(", ");
  const name = CHILD_NAMES[child] || "";

  waitUntil(pushNotify(env, {
    title: `${name ? `${name} ` : ""}새 ${videos && !photos ? "영상" : "사진"}`,
    // "장" 은 받침이 있고 "개" 는 없다. 마지막 단위에 조사를 맞춘다.
    message: `${what}${videos ? "가" : "이"} 올라왔어요.`,
    click: `${SITE}/`,
    tags: [videos && !photos ? "movie_camera" : "camera"],
  }));

  // 영상이 있으면 재생용 사본(R2)을 바로 만들러 보낸다. 폰 원본은 너무 무겁다.
  if (videos) waitUntil(requestTranscode(env));

  return json({ ok: true, notified: Boolean(env.NTFY_TOPIC) });
}
