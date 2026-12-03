/**
 * 키즈노트 사진·영상을 R2 에서 내준다.
 *
 *   GET /wp-content/uploads/2026/12/kidsnote-1492320824-image.jpg
 *
 * 예전에는 이 파일들이 배포 묶음(dist/) 안에 있었다. 그래서 화면 한 줄을
 * 고쳐도 5.4GB 를 다시 모아야 했고 배포가 40분씩 걸렸다(2026-12). 이제
 * export 가 R2 버킷 `kidsnote-media` 에 같은 경로(키)로 올리고, 여기서 꺼낸다.
 *
 * 주소는 **하나도 바뀌지 않았다**. 좋아요(photo_likes)·사진 댓글·사진 주소
 * (/photos/{id}/) 가 전부 이 경로로 묶여 있어서, 경로가 바뀌면 그게 다 끊긴다.
 *
 * R2 에 없으면 정적 파일로 넘긴다(env.ASSETS). 전환하는 동안, 그리고 R2 를
 * 안 쓰는 fork 에서 옛 방식(dist 에 파일)이 그대로 동작하게 하려는 것이다.
 *
 * 조건부 요청(304)은 따로 처리하지 않는다. 주소가 내용과 함께 고정이라
 * immutable 로 내보내고, 브라우저는 다시 묻지 않는다.
 *
 * 영상은 Range 를 받아야 한다. 안 받으면 탐색이 안 되고, iOS Safari 는
 * 아예 재생하지 않는다.
 */
const CACHE_CONTROL = "public, max-age=31536000, immutable";

export async function onRequest({ request, env, waitUntil }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  if (!env.MEDIA) return fromAssets(request, env);

  const url = new URL(request.url);
  const key = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  if (key.includes("..")) return new Response("bad path", { status: 400 });

  const ranged = request.headers.has("range");
  // 범위 없는 GET 은 엣지 캐시에 둔다 — 모아보기가 같은 사진을 계속 다시 연다.
  const cache = caches.default;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (!ranged && request.method === "GET") {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  const object = request.method === "HEAD"
    ? await env.MEDIA.head(key)
    : await env.MEDIA.get(key, { range: request.headers });
  if (object === null) return fromAssets(request, env);

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("cache-control", CACHE_CONTROL);
  headers.set("accept-ranges", "bytes");

  if (request.method === "HEAD") {
    headers.set("content-length", String(object.size));
    return new Response(null, { status: 200, headers });
  }

  if (ranged && object.range) {
    // "bytes=-500" 같은 끝에서부터의 범위는 { suffix } 로 온다.
    // 속성이 undefined 로 들어 있을 수 있어서 `in` 이 아니라 값으로 본다.
    const r = object.range;
    const suffix = typeof r.suffix === "number" ? r.suffix : null;
    const offset = suffix !== null ? object.size - suffix : (r.offset ?? 0);
    const length = suffix !== null ? suffix : (r.length ?? object.size - offset);
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set("content-length", String(length));
    return new Response(object.body, { status: 206, headers });
  }

  headers.set("content-length", String(object.size));
  const response = new Response(object.body, { status: 200, headers });
  // 큰 영상은 캐시에 넣지 않는다 — 어차피 Range 로 쪼개 받는다.
  if (!ranged && object.size <= 50 * 1024 * 1024) {
    waitUntil(cache.put(cacheKey, response.clone()));
  }
  return response;
}

/**
 * R2 에 없을 때. 옛 방식(dist 에 파일)이면 그 파일이 나간다. 정적 파일도
 * 없으면 Pages 가 index.html 을 200 으로 돌려주는데, 사진 자리에 HTML 이
 * 오면 깨진 그림이 "있는 척" 한다 — 404 로 바꾼다.
 */
async function fromAssets(request, env) {
  const response = await env.ASSETS.fetch(request);
  if ((response.headers.get("content-type") || "").includes("text/html")) {
    return new Response("not found", { status: 404 });
  }
  return response;
}
