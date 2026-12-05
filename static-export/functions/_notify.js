/**
 * 가족 알림 — ntfy 로 폰에 푸시를 보낸다.
 *
 * 받는 쪽은 ntfy 앱(안드로이드·iOS)에서 `NTFY_TOPIC` 을 구독한 사람 전부다.
 * 앱을 따로 만들지 않은 이유: FCM·스토어·SDK 갱신을 떠안지 않으려고.
 *
 * 토픽 이름이 곧 열쇠다 — 아는 사람은 누구나 읽고 쓸 수 있다. 사이트 자체가
 * 주소만 알면 열리는 것과 같은 수준이라 그대로 둔다. 대신 알림 본문에는
 * 사이트에 이미 보이는 것 이상을 넣지 않는다.
 *
 * `NTFY_TOPIC` 이 없으면 아무것도 하지 않는다(로컬 `pages dev`, preview).
 * 실패해도 호출한 요청을 망가뜨리지 않는다 — 알림은 덤이다.
 */
export const SITE = "https://seoi-kidsnote.pages.dev";
export const CHILD_NAMES = { seoi: "서이", second: "살구" };

/**
 * `topic` 을 주면 그 토픽으로, 안 주면 가족 토픽(NTFY_TOPIC)으로 보낸다.
 * 댓글은 NTFY_COMMENT_TOPIC 으로 따로 간다 — 새 글·업로드와 섞지 않는다.
 * 넘겨받은 토픽이 비어 있으면(시크릿 미설정) 보내지 않는다 — undefined 를 넘기면
 * 기본값(가족 토픽)이 끼어드니 부르는 쪽이 "" 로 넘길 것. 가족 토픽으로
 * 대신 보내지 않는 게 요점이다.
 */
export async function pushNotify(env, { title, message, click, tags }, topic = env.NTFY_TOPIC) {
  if (!topic) return;
  try {
    const response = await fetch(env.NTFY_SERVER || "https://ntfy.sh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ topic, title, message, click, tags }),
    });
    if (!response.ok) {
      console.warn("ntfy publish failed", response.status);
    }
  } catch (err) {
    console.warn("ntfy publish failed", String(err));
  }
}
