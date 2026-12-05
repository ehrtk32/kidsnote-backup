/**
 * 재생용 사본 만들기(GitHub 워크플로 "Transcode videos for playback")를 깨운다.
 *
 * 영상 변환은 Workers 에서 못 한다(ffmpeg 가 없고 CPU 시간도 모자란다). 그래서
 * 영상이 새로 들어오면 워크플로를 바로 부르고, 거기서 R2 `videos/{id}.mp4` 를
 * 만든다. 만들어지기 전까지는 /stream 이 MYBOX 원본을 낸다 — 느릴 뿐 재생은 된다.
 *
 * `GH_DISPATCH_TOKEN`(repo·workflow 스코프 PAT) 이 없으면 아무것도 안 한다.
 * 그때는 정적 배포가 끝날 때 도는 같은 워크플로가 하루 한 번 몰아서 만든다.
 * 실패해도 호출한 요청을 망가뜨리지 않는다.
 */
const REPO = "ehrtk32/kidsnote-backup";
const WORKFLOW = "transcode-videos.yml";

export async function requestTranscode(env) {
  const token = env.GH_DISPATCH_TOKEN;
  if (!token) return false;
  try {
    const response = await fetch(
      `https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          "user-agent": "seoi-kidsnote-pages",
          "content-type": "application/json",
        },
        body: JSON.stringify({ ref: "main" }),
      },
    );
    if (response.status !== 204) console.warn("transcode dispatch failed", response.status);
    return response.status === 204;
  } catch (err) {
    console.warn("transcode dispatch failed", String(err));
    return false;
  }
}
