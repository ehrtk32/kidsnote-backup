# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 프로젝트 개요

키즈노트(어린이집 알림장 앱) → Notion 백업 → Cloudflare Pages 정적 사이트 공개 파이프라인.
빌드 시스템·테스트·린터가 없는 스크립트 저장소다. Python 3.12 표준 실행이 전부이고,
의존성은 `tools/kidsnote_fetch/requirements.txt`(requests / browser-cookie3 / kiwipiepy)와
정적 export의 `requests` 하나뿐이다. 테스트 스위트가 없으므로 변경 검증은 실제 실행으로 한다.

README.md는 코드 문서가 아니라 비개발자용 셋업 가이드(7.5만 자)다. 구현을 알고 싶으면
README 대신 소스를 읽을 것.

## 아키텍처

정적 파이프라인과 동적 계층 둘로 나뉜다.

```
                   ┌─ 정적: cron 이 하루 한 번 dist/ 를 통째로 다시 만든다 ─┐
키즈노트 API ─(1)─▶ Notion ─(2)─▶ │  알림장·앨범·공지 본문, 사진 파일, photos.json │
                   └────────────────────────────────────────────────────┘
                                          +
                   ┌─ 동적: 사람이 쓰고 D1 에 남는다 ────────────────────┐
   브라우저 ◀─API─▶ │  영상 목록 · 댓글 · 좋아요 · 관리자 비번             │
                   └────────────────────────────────────────────────────┘
```

**사람이 쓴 것은 절대 `dist/` 에 두지 말 것.** 다음 cron 이 지운다. 전부 D1 으로 간다.

- (1) 수집: `tools/kidsnote_fetch/fetch.py` → Notion
- (2) 정적 export: `static-export/export_static_site.py` → `dist/`
- (3) API: `static-export/functions/` (Pages Functions) ↔ D1 `papa_pjh`
- (4) 스케줄: `cron-worker/` (Cloudflare Worker) → GitHub workflow_dispatch

### D1 `papa_pjh` (APAC, id `f3c5379c-7d6b-4bb4-9d42-e5d037b80eed`)

| 표 | 내용 |
|---|---|
| `videos` | 영상. `source` 가 `link`(공유링크·iframe) / `mybox`(API·`<video>`) 를 가른다 |
| `comments` | 댓글. 글(`post`)·영상(`video`)·사진(`photo`) 공용. `author`·`device_id` 로 쓴 기기를 남긴다 |
| `devices` | 기기별 사용자. 브라우저가 만든 UUID + 스스로 적은 이름 + 방문 기록 |
| `photo_likes` | 사진당 1행 카운터. 누른 **횟수** 를 센다 |
| `post_edits` | 관리자가 고친 키즈노트 글. 숨김·제목·본문(NULL 이면 원본) |
| `hidden_photos` | 관리자가 숨긴 키즈노트 사진. 키는 사진 경로 |
| `auth_attempts` | IP 별 잠금·도배 카운터. 비번·댓글·좋아요가 같이 쓴다 |
| `settings` | 관리자 비번 해시 등 런타임 설정 |

스키마는 `static-export/schema.sql`. 적용:
```bash
cd static-export
npx wrangler d1 execute papa_pjh --remote --file=schema.sql
```

### API 목록 (`static-export/functions/api/`)

```
ping                     상태 + D1 바인딩 확인
videos                   GET 목록 / POST 추가(관리자)
videos/[id]              DELETE (관리자)
videos/[id]/play         재생 정보
videos/[id]/stream       재생 — R2 사본(videos/{id}.mp4) 우선, 없으면 MYBOX 중계(Range 통과)
comments                 GET / POST (누구나) — 글·영상·사진 공용
                         ?counts=photo 로 사진별 댓글 수를 한 번에
comments/[id]            DELETE (관리자)
likes                    GET 집계·랭킹 / POST +1 (누구나)
devices                  POST 방문·이름 기록 (누구나, 기기 UUID 필수)
devices/list             POST 기기 목록 + 기기별 댓글 수 (관리자)
edits                    GET 덧씌울 수정본 / POST 글 숨김·제목·본문 (관리자)
edits/photo              POST 키즈노트 사진 숨김·되살리기 (관리자)
admin/check              비번 확인만
admin/passcode           비번 변경
mybox/status             토큰 상태 (인증 없음 — Worker 가 점검)
mybox/list               폴더 목록 (관리자)
mybox/sync               폴더 → 영상 등록 (관리자)
mybox/download           10분 URL 발급 (관리자)
```

`_` 로 시작하는 파일(`_lib.js`, `mybox/_client.js`)은 라우트가 아니라 공용 모듈이다.

**(1) 수집 — `tools/kidsnote_fetch/`**
- `fetch.py`: 키즈노트 API 크롤링(알림장·공지·앨범·식단·댓글) + CLI. 인증은 `sessionid`
  쿠키로 하고, `--auth-mode`가 그 쿠키를 어디서 얻을지 정한다 — `session-cookie-env`(기본),
  `browser-cookie`, `login`(아이디/비밀번호), `auto`(쿠키 재사용 후 죽으면 로그인).
  `TIME_BUDGET_SEC`(4h45m) + `DASHBOARD_RESERVE_SEC`(30m)로 스스로 시간을 재다가 중단하는데,
  GHA 러너 한도 안에서 끝내고 남은 분량은 다음 cron이 이어받게 하려는 설계다.
- `notion_mirror.py`: Notion 업로드 + 선택적 LLM 가공. 여기 코드의 절반은 방어 로직이다 —
  이미지 EXIF/GPS 제거(`_strip_gps_in_memory`), Notion 무료 플랜 5 MiB 한도에 맞춘 압축
  (`compress_image_to_bytes`), 그리고 로컬 LLM 출력 검증(`_strip_cjk`,
  `_english_word_leak_ratio`, `_looks_like_input_copy` + 온도 바꿔 재시도). 한국어 조사·호격
  처리는 kiwipiepy를 쓴다(`_vocative_marker`, `_topic_form`).
- 멱등성: Notion 페이지에 키즈노트 Report ID를 저장하고, 실행 시작 시 DB를 한 번 조회해
  이미 있는 id는 건너뛴다. 재실행은 안전하다.

**(2) 정적 export — `static-export/export_static_site.py`**
- Notion DB를 읽어 `dist/`에 정적 사이트 생성. HTML/CSS/JS가 파일 하단의 인라인 문자열
  상수(`INDEX_HTML`, `STYLES_CSS`, `APP_JS`, `HEADERS`)에 통째로 들어 있다. **UI 수정은 여기서
  한다.** 별도 프론트엔드 빌드가 없다.
- 라우팅은 클라이언트 사이드다. `write_post_routes`가 *동일한* `index.html`을 모든
  `posts/<id>/index.html`에 복사하고, `APP_JS`가 `data/posts/<id>.json`을 fetch해 렌더한다.
  딥링크가 되는 이유가 이것이다.
- `styles`/`app`은 내용 해시 파일명으로 나가고(`hashed_asset_name`) 매 export마다 옛 파일이
  삭제된다. asset 경로를 수동으로 참조하지 말 것.

## 명령어

```bash
# 정적 사이트 로컬 생성 + 미리보기
cd static-export
python3 export_static_site.py --limit 5        # 5개만 빠르게
python3 -m http.server 9500 --directory dist   # http://127.0.0.1:9500

# 전체 export + Cloudflare Pages 프로덕션 배포 (로컬에서 배포하는 유일한 정식 경로)
./run_daily_export.sh
STATIC_EXPORT_DEPLOY=0 ./run_daily_export.sh   # 배포 없이 export만

# 수집기 단독 실행 (Notion 반영 없이 로컬 저장만). 로컬엔 sessionid가 없으므로
# 로그인된 브라우저에서 쿠키를 빌려온다. --backup-root는 --no-local-save가 없으면 필수다.
python3 tools/kidsnote_fetch/fetch.py \
  --auth-mode browser-cookie --backup-root /tmp/kidsnote-check --limit 3 --verbose

# Functions + D1 까지 띄우는 로컬 실행. pages dev 는 wrangler.jsonc 의 바인딩을
# 읽지 않으므로 플래그로 줘야 한다. 로컬 D1 은 원격과 별개의 빈 복제본이다.
cd static-export
npx wrangler pages dev --port 9600 \
  --d1 DB=f3c5379c-7d6b-4bb4-9d42-e5d037b80eed \
  --binding ADMIN_PASSCODE=... --binding MYBOX_TOKEN=...

# cron Worker (CI 가 배포하지 않는다 — 고쳤으면 직접 올려야 한다)
cd cron-worker && npx wrangler deploy
npx wrangler tail kidsnote-cron --format pretty

# D1 들여다보기
cd static-export
npx wrangler d1 execute papa_pjh --remote --command "SELECT COUNT(*) FROM videos"

# 워크플로 수동 트리거 / 상태 확인
gh workflow run "Seoi Kidsnote static site" -R ehrtk32/kidsnote-backup
gh run list -R ehrtk32/kidsnote-backup -L 5
```

## 반드시 지킬 것

**`dist/`를 직접 편집하지 말 것.** 6시간마다 도는 cron이 재생성하며 덮어쓴다. UI 변경은
`export_static_site.py`의 인라인 상수를 고치고, **반드시 커밋·푸시**해야 한다. 푸시하지 않으면
다음 cron이 옛 코드로 재생성하며 변경을 되돌린다.

**`wrangler pages deploy dist`를 단독 실행하지 말 것.** 로컬 `dist/`는 cron보다 뒤처져 있는 게
정상이라, 그대로 올리면 라이브 사이트가 과거로 되감긴다. 항상 export를 먼저 돌리는
`run_daily_export.sh`를 쓰고, 배포 전 `dist/data/posts.json`의 글 수가 라이브
(`https://seoi-kidsnote.pages.dev/data/posts.json`) 이상인지 확인한다.

**키즈노트 사진·영상은 R2 에 있다(2026-12-03).** 버킷 `kidsnote-media`, Pages 바인딩
`MEDIA`. 키가 사이트 주소와 **같은 경로**다(`wp-content/uploads/YYYY/MM/kidsnote-{id}-image.jpg`)
— 좋아요·사진 댓글·`/photos/{id}/` 가 전부 그 경로로 묶여 있어서 경로를 바꾸면 다 끊긴다.
`functions/wp-content/[[path]].js` 가 R2 에서 꺼내 준다(영상용 Range 지원). R2 에 없으면
정적 파일로 넘기고, 그것도 없으면 404 다(Pages 기본은 index.html 을 200 으로 준다).

export 는 시작할 때 버킷 키 목록을 한 번 받고, **없는 것만** Notion 에서 받아 올린다.
그래서 배포 묶음이 5.4GB 에서 몇 MB 로 줄었고 CI export 가 40분에서 몇 분이 됐다.
예전엔 Pages 가 배포마다 묶음 전체를 요구하는데 CI 가 빈 `dist/` 로 시작해서, 화면 한 줄
고쳐도 5.4GB 를 다시 받았다. R2 에서는 지우지 않는다(Notion 에서 글이 사라져도 파일은 남는다).

R2 는 `R2_ACCESS_KEY_ID` + `R2_SECRET_ACCESS_KEY` 가 **둘 다** 있을 때만 쓴다
(로컬은 `static-export/.env`, CI 는 repo Secrets. 버킷 하나에만 Object Read & Write 인 R2 토큰).
없으면 옛 방식대로 `dist/wp-content/` 에 받는다 — fork 용. CI 는 둘 다 있는데 export 가
R2 를 안 썼으면 배포를 막는다(사진 없는 사이트가 나간다). R2 모드 export 는 남아 있던
`dist/wp-content/` 를 지운다 — 두면 배포 묶음에 실려 빨라진 이유가 사라진다.

**Pages Functions는 `static-export/`에서 배포해야 한다.** wrangler는 `functions/`와
`wrangler.jsonc`를 **작업 디렉터리 기준**으로 찾는다. 넘겨주는 asset 디렉터리와는 무관하다.
저장소 루트에서 `wrangler pages deploy static-export/dist`를 돌리면 정적 파일만 올라가고
Functions와 D1 바인딩이 **조용히 빠진다** — 빌드는 성공하고 사이트도 멀쩡해 보이는데
`/api/*`가 전부 SPA 폴백(index.html)으로 떨어진다. 404가 아니라 200에 HTML이 와서 더
헷갈린다. 워크플로의 `working-directory: static-export`를 지우지 말 것.

**`wrangler pages dev`는 `wrangler.jsonc`의 바인딩을 읽지 않는다.** `pages deploy`는 읽는다.
`pages dev`에는 `--config` 플래그 자체가 없고 `--d1` / `--kv` / `--r2`로 따로 줘야 한다.
로컬 실행은 이렇게 한다:

```bash
cd static-export
npx wrangler pages dev --port 9600 --d1 DB=f3c5379c-7d6b-4bb4-9d42-e5d037b80eed
```

로컬 D1은 `.wrangler/state/v3/d1/`의 **별도 빈 복제본**이다(원격과 무관). 스키마를 새로
적용하려면 그 sqlite 파일에 `schema.sql`을 직접 먹이면 된다.

**프리뷰와 프로덕션이 같은 D1을 쓴다.** `wrangler.jsonc`에 최상위 `d1_databases`만 있고
`env.preview` 오버라이드가 없다. 의도적인 선택이다(가족용, 스키마 이중 관리 회피). 대신
`--branch` 프리뷰 배포에서 남긴 테스트 댓글·좋아요가 **실제 DB에 들어간다**는 점에 주의.

**배포 직후 바로 Functions를 때리지 말 것.** Pages는 번들 전파에 시간이 걸린다.
배포 6초 뒤에 친 POST 하나가 **405에 빈 본문**으로 돌아온 적이 있는데, Function이
아직 안 붙어서 정적 핸들러가 받은 것이다(정적 자산에 POST → 405). 같은 요청이 잠시 뒤엔
201로 통과했다. 500이 아니라 405라 코드 버그처럼 안 보이니 주의. 10~20초 기다리고 검증한다.

**영상은 두 가지 출처가 있다.** `videos.source` 가 가른다.
- `link` — naver.me 같은 공유 링크. iframe 으로 띄운다. 호스트 UI가 같이 보인다.
- `mybox` — MYBOX Open API. 관리자 모드에서 폴더를 고르면 그 안의 동영상이 한 번에
  등록된다(`/api/mybox/sync`). 파일명의 `N주차_M일` 을 제목·정렬로 쓴다.

**MYBOX 영상은 `/api/videos/{id}/stream` 을 거쳐야 재생된다.** MYBOX 다운로드 URL 은
바이트는 mp4 인데 `content-type` 이 `application/octet-stream` 이라 `<video>` 가 거부한다
(MediaError 4). Function 이 타입만 바로잡아 흘려보내고 Range 를 그대로 넘긴다(탐색 가능).
그 URL 은 **1회용 10분**이라 D1 에 저장하지 않는다 — 요청마다 새로 받는다.

**MYBOX API 경로 주의.** 루트 목록은 `/v1/drive/resources` 다. `/v1/drive/root/resources`
로 쓰면 404 를 준다(문서에 루트만 경로 규칙이 다르다). 공유 링크를 만들거나 읽는
엔드포인트는 **API 에 없다** — `naver.me/...` 는 웹/앱에서만 만들 수 있다.

**`MYBOX_TOKEN` 은 개인 액세스 토큰이고 최대 180일이다.** 만료되면 401 이 오고 연동이
조용히 멈춘다. cron-worker 의 22:00 점검이 `/api/mybox/status` 를 찔러 이를 잡는다.
갱신은 MYBOX 웹 > 설정 > 계정 및 개인 액세스 토큰 관리에서 새로 만들어
`wrangler pages secret put MYBOX_TOKEN --project-name seoi-kidsnote` (preview 도 따로).
이 토큰은 OAuth 가 아니라 **계정 전체**에 접근하므로, 이걸 쓰는 엔드포인트는 전부
관리자 전용이다. 예외는 `/stream` 과 `/play` — 등록된 영상만 열고 드라이브는 못 뒤진다.

**태아 그림은 `assets/fetus-1..9.png` 다.** 주수에 따라 renderProfile 이 고른다.
달 경계는 `FETAL_MONTH_WEEKS` 표에 있다(달력 기준 9개월이라 간격이 고르지 않다).
원본은 9칸짜리 한 장을 잘라 배경을 투명으로 뺀 것이고, 9장이 **같은 비율이 아니라
상대 크기를 눌러서**(제곱근) 원 지름의 47%→84% 로 자란다. 전부 꽉 채우면 자라는
게 안 보이고, 원본 비율 그대로면 1개월이 원 안에서 길을 잃는다.
이 그림은 외부 일러스트라 MIT 가 아니다 — fork 해서 쓸 거면 교체할 것.

**초음파는 탭이 따로 있고, 살구 페이지는 없다(2026-12-04).** 예전엔 프로필의
서이/살구 전환으로 사이트 전체가 자녀별로 갈렸는데, 지금은 화면 전체가 서이 것이고
(`state.activeChild` 고정) 살구는 **초음파 탭의 하위 탭**에만 있다(`state.ultraChild`).
초음파 영상은 `videos` 표에 그대로 있고 **`seq > 0` 으로 가른다** — 폴더 동기화가
`N주차_M일` 에서 seq 를 뽑고, 폰에서 올린 영상은 0 이다. 그래서 폰에서 올린 초음파는
영상 탭으로 간다. 초음파 탭에 업로드 줄이 없는 이유다(MYBOX 폴더 동기화로만 넣는다).
`/api/videos` 가 `seq` 를 내려 주는 것도 이 때문이니 빼지 말 것.
예전 `?child=second` 링크는 살구 초음파 탭으로 보낸다.

**살구 프로필의 주수는 브라우저가 센다.** (지금은 초음파 탭 살구 하위 탭의 한 줄로 뜬다.) `children` 의 `second` 에 있는
`lmp`(2026-07-29 = 임신 0주 0일)에서 매번 다시 계산하므로, 배치가 하루 걸러도
화면의 주차는 맞는다. 출산예정일(2027-05-05)도 같은 날짜에서 +280일로 뽑으므로
따로 적어 둔 값이 없다 — 병원에서 주수를 다시 잡아 주면 `lmp` 만 옮기면 된다.
`birth` 가 들어오면 주수 대신 D+ 가 이긴다.

**관리자는 모달이 아니라 세션이다.** 숨은 핫스팟 → 비번 → `/api/admin/check` 가 확인하면
`body.is-admin` 이 붙고 영상·댓글에 삭제 버튼이 나타난다. 하단에 "관리자 모드" 배지가 뜬다.
핫스팟을 다시 누르면 패널이 열리고 거기 "관리자 모드 끄기" 가 있다.

세션은 **sessionStorage** 에 산다(`kidsnote.admin`). 글 상세(`/posts/123/`)가 실제 페이지
이동이라 메모리에만 두면 글 하나 열 때마다 비번을 다시 넣어야 한다. 탭을 닫으면 사라진다.

**수동 영상 추가 폼은 없앴다.** MYBOX 폴더 동기화가 대체했다. 공유 링크 영상을 넣어야 하면
`POST /api/videos` 를 직접 치거나 폼을 되살려야 한다.

**관리자 모드 진입은 보이지 않는다.** PC는 **사이드바 하단**(동기화 시각 줄), 모바일은
**화면 우상단 모서리 56×56px**를 누르면 팝업이 뜬다(`.admin-hotspot-desktop` /
`.admin-hotspot-mobile`, 경계 860px). `aria-hidden` + `tabindex=-1`이라 탭 이동으로는
닿지 않는다 — 키보드만으로 열 일이 생기면 키 조합을 따로 붙여야 한다.

**관리자 비번은 D1의 `settings` 표에 산다.** `ADMIN_PASSCODE` Pages Secret은 **부트스트랩
전용**이다 — 그 표에 행이 없을 때만 쓰이고, 사이트에서 한 번 변경하면 그 뒤로는 무시된다.
Function이 PBKDF2로 대조하고 `auth_attempts` 표로 IP당 5회 실패 시 15분 차단한다.
**반복 횟수는 100,000을 넘기지 말 것** — Workers 상한이고, 넘기면 해시를 *만들* 때만
`NotSupportedError` 가 난다. 검증은 해시에 적힌 횟수를 읽어 쓰므로 영향이 없어서,
비번을 실제로 바꾸기 전까지 드러나지 않는다(2026-10-21 에 150k 로 500 이 났다).

새 비번을 잊었다면 행을 지워 시크릿으로 되돌아간다:
```bash
cd static-export
npx wrangler d1 execute papa_pjh --remote --command \
  "DELETE FROM settings WHERE key='admin_passcode'"
```

**사진 상세(라이트박스)는 화면을 통째로 쓴다.** 예전에는 좌우 64px·위 54px 을
버튼 자리로 비워 두는 그리드였는데, 세로 사진이 특히 작게 보여서 2026-10-27 에
걷어냈다. 이제 버튼은 자리를 차지하지 않고 `position: absolute` 로 사진 위에 뜨고,
평소 `opacity: .5` 였다가 hover/focus 에서 또렷해진다. 두 가지 주의:

- `.like-button` 은 기본이 `position: absolute`(모아보기 타일 모서리에 붙는 용도)라,
  캡션 옆에 줄 세우려면 `.lightbox-like .like-button { position: static }` 이 필요하다.
- 바깥을 눌러 닫는 조건이 `event.target === lightbox` 였는데, 사진 틀이 화면을 다
  덮으면서 그 조건에 걸리는 일이 없어졌다. 지금은 `lightboxImageWrap` 을 눌렀고
  확대 중이 아닐 때로 본다 — 확대 중에 닫으면 끌다가 손을 뗄 때 창이 사라진다.

**`APP_JS` 안의 JS 는 파이썬 문자열을 한 번 거친다.** `\n` 을 쓰면 파이썬이
진짜 줄바꿈으로 바꿔서 JS 문자열이 두 줄로 쪼개지고, 번들 전체가
`Invalid or unexpected token` 으로 죽는다 — 화면이 그냥 안 뜬다. 빌드가
성공해도 이건 못 잡으므로 **만든 번들을 직접 검사할 것**:

```bash
node --check dist/assets/app.*.js
```

**사진·영상 업로드는 브라우저가 MYBOX 로 직접 보낸다.** 서버는 1회용 업로드
URL 만 내주고(`/api/uploads/url`, 관리자 전용) 결과를 받아 적는다. 바이트가
Worker 를 거치지 않으므로 100MB 요청 한도에 걸리지 않는다. MYBOX 업로드
호스트가 `access-control-allow-origin: *` 를 줘서 가능하다.

사진은 **두 벌** 올라간다 — 원본은 `키즈노트 업로드/`, 화면에 띄울 사본(긴 변
2048 JPEG)은 `키즈노트 업로드/web/`. 폴더는 설정이 아니라 **이름으로 찾아
없으면 만든다**(`mybox/_folders.js`). 올리는 순서는 **사본 전부 → 원본 전부**다.
폰에서 중간에 끊겨도 사진은 이미 다 보이고 보관본만 비는데, 그게 사진이
아예 없는 것보다 낫다. 보관본이 없는 행은 `original_missing` 으로 표시된다.

업로드한 **영상은 `uploads` 표가 아니라 `videos` 표**에 `source='mybox'` 로
들어간다(`/api/uploads/video`). 폴더 동기화로 들어온 영상과 저장 형태가 같아서
재생·썸네일·삭제 배선을 그대로 쓴다.

**MYBOX 는 이어올리기를 지원하지 않는다.** `Content-Range` 는 raw 든 multipart 든
400 `Invalid Data Format` 이고, 업로드 URL 재사용은 400 `Param Not Exist` 다
(2026-10-27 확인). 끊긴 파일은 처음부터 다시 올려야 한다. 그래서 한 번에 하나씩
보내고, 올리는 동안 Wake Lock 을 잡고, 탭을 닫으려 하면 되묻는다.

**MYBOX Open API 에는 삭제가 없다.** 파일·폴더 모두 DELETE/PUT/PATCH 가 404 고
이름 변경도 안 된다. 그래서 사이트의 "내리기"는 **D1 에서만 지운다** — 원본은
드라이브에 남는다. 확인 문구에도 그렇게 적혀 있다. 잘못 올린 파일은 MYBOX
앱에서 직접 지워야 한다.

**MYBOX 영상은 재생용 사본(R2 `videos/{id}.mp4`)으로 재생한다(2026-12-05).** 폰 원본
(1080p HEVC 14Mbps, moov 가 끝)은 느린 회선에서 끊기고, 범위 요청마다 MYBOX URL 을 새로
받는다. `static-export/transcode_videos.py` 가 `/stream` 으로 원본을 받아 긴 변 1280 H.264
(crf 24, 최대 2.5Mbps, faststart)로 바꿔 R2 에 올리고, `/stream` 은 그 키가 있으면 R2 에서,
없으면 MYBOX 를 중계한다 — D1 은 안 건드린다. 원본은 MYBOX 에 그대로(보관본). 사용자가
"원본 그대로일 필요 없다" 고 했다. 147MB → 18MB, 20Mbps 에서 재생 시작 2.2s → 0.5s.
- 도는 곳: 워크플로 `transcode-videos.yml`. ① `/api/uploads/done`(영상 있을 때)과
  `/api/mybox/sync` 가 workflow_dispatch 로 바로 부른다 — Pages 시크릿 `GH_DISPATCH_TOKEN`
  이 있어야 한다(`functions/_transcode.js`). ② 정적 배포가 끝날 때마다 한 번(그물).
  ③ 로컬: `cd static-export && python3 transcode_videos.py` (`--id`, `--force`, `--limit`).
- **업로드 즉시 돈다(2026-12-20 켬).** 처음엔 하루 한 번(②)만 돌렸는데, 갤럭시로 찍은
  4K 60fps HEVC(61Mbps, 3분에 1.47GB)가 변환 전 원본으로 나가 계속 끊겼다. 그래서
  Pages production 시크릿 `GH_DISPATCH_TOKEN` 을 넣었다 — `ehrtk32/kidsnote-backup` 하나에
  Actions 쓰기만 가진 fine-grained PAT(1년). 만료되면 ①이 조용히 꺼지고 ②만 남는다(사이트는
  멀쩡, 새 영상이 하루 늦게 가벼워질 뿐). 갱신은 새로 만들어 클립보드에 복사한 뒤
  `pbpaste | npx wrangler pages secret put GH_DISPATCH_TOKEN --project-name seoi-kidsnote`
  (`!` 로 그냥 치면 입력 창이 안 떠 **빈 값**이 들어간다). preview 에는 넣지 않는다.
  시크릿은 다음 배포부터 적용된다.
  묶음마다 한 번 부른다. 업로드가 중간에 끊겨 `/done` 이 안 불리면 ②가 줍는다.
- 할 일이 없으면 목록만 보고 끝난다. 사본이 생기기 전엔 원본으로 재생된다(느릴 뿐).
- 영상 삭제(`DELETE /api/videos/{id}`)는 R2 사본도 지운다.
- 초음파 원본은 원래 ~2.8Mbps H.264 라 크기는 별로 안 준다. 이득은 moov 앞으로 + R2.

**영상 썸네일은 한 번 떠서 그림으로 남긴다(2026-12-05).** MYBOX 에 썸네일 API 가 없어
영상에서 프레임을 뜬다. 예전엔 `<video>` 를 썸네일로 그냥 두었는데 브라우저가 `bytes=0-끝`
으로 **영상 전체를 받으려 들어서**, 폰 영상(14Mbps HEVC, 60~250MB)을 열면 목록 썸네일들이
재생 중인 영상과 대역폭을 나눠 가졌다 — 20Mbps 에서 25초 동안 6초 재생(썸네일 없이 22초).
지금은 프레임을 뜨자마자 JPEG data URL 로 바꾸고 `<video>` 를 놓으며, localStorage
(`kidsnote.thumb.v1.{id}`, 장당 ~18KB)에 둬서 다음 방문엔 영상을 안 연다. 동시 2개,
영상 창이 열려 있으면 멈춘다(`pauseThumbs`/`pumpThumbs`). 썸네일을 `<video>` 로 되돌리지 말 것.

**영상은 주소를 가진다.** `/videos/{id}/` 로 이동하고 뒤로가기로 목록에
돌아온다. `/posts/123/` 과 달리 **실제 파일을 만들지 않는다** — 영상 목록은
D1 에 있어 export 시점에 뭐가 있는지 모른다. Pages 가 없는 경로에 index.html
을 돌려주므로(확인함) 주소를 직접 열어도 열린다. 이전·다음은 주소를
`replaceState` 로 바꾼다. push 하면 20개를 넘긴 뒤 목록으로 가는 데 뒤로가기를
20번 눌러야 한다.

**영상 목록 정렬은 `created_at` 이 1순위다.** `video_date` 를 앞에 두면 폰에서
올린 영상(날짜·seq 없음)이 맨 아래로 밀린다. 폴더 동기화가 한 묶음에 같은
created_at 을 쓰므로 초음파는 주차 순서를 유지한 채 함께 움직인다.

**영상 전체화면은 사이트가 직접 건다(2026-12-20).** 폰 기본 전체화면(영상 요소의
전체화면, 아이폰 네이티브 플레이어)은 손짓을 가져가서 좌우로 밀면 전체화면만 풀리고
넘어가지 않았다. 그리고 다음 영상은 `<video>` 를 갈아 끼우므로 영상 요소에 건 전체화면은
넘기는 순간 풀린다. 그래서 영상 위 ⛶ 버튼이 **모달 틀(`#videoModal`)** 에
`requestFullscreen` 을 걸고 `.is-immersive` 로 머리·댓글·아래 줄을 숨긴다. 틀이 그대로라
넘겨도 안 풀리고 좌우 손짓은 기존 스와이프가 받는다. 아래로 쓸면 전체화면만 끝난다.
- 아이폰 사파리는 영상 말고는 전체화면을 안 준다 → 같은 클래스로 화면 꽉 채우기만 한다.
- 크롬 기본 전체화면 버튼은 `controlslist="nofullscreen"` 로 끈다. 아이폰 기본 버튼은
  못 끄므로 `webkitbeginfullscreen` 에서 바로 거두고 사이트 전체화면으로 옮긴다
  (실기기 확인 전 — Playwright 로는 재현이 안 된다).
- 영상 요소 자체가 전체화면이면(크롬 가로 회전 자동 전체화면) 갈아 끼우지 않고 src 만 바꾼다.
- 컨트롤 줄(영상 아래 64px)에서 시작한 손짓은 넘기기로 안 읽는다 — 재생 위치 막대 끌기.

**사진도 주소를 가진다.** `/photos/{16자리 16진수}/` 다. 영상과 같은 이유 —
폰의 뒤로가기로 닫히고, 사진 한 장을 그대로 보낼 수 있다. 사진에는 id 가
없고 경로가 곧 이름이라, FNV-1a 를 씨앗 둘로 돌려 만든 64비트 값을 쓴다
(`photoRouteId`). 이전·다음은 영상과 마찬가지로 `replaceState` 다.

**주소를 남기는 건 모아보기·업로드에서 연 사진뿐이다.** 글 본문
(`/posts/123/`)에서 연 사진은 그대로 둔다 — 그 사진들은 본문에서 긁어온
것이라 `photos.json` 에 없을 수도 있어서, 주소만 받아서는 다시 찾아낼 수가
없다. 주소를 직접 열고 들어온 경우(`pushedPhotoRoute === false`)는 되돌아갈
자리가 없으므로 닫을 때 `replaceState` 로 주소만 목록으로 돌려놓는다.

**사진 상세에서 좌우로 밀면 넘어간다.** 확대 중에는 끈다 —
`canDragLightboxImage()`(확대 **그리고** 실제로 넘침)가 아니라 확대 여부만
본다. 작은 사진은 확대해도 넘치지 않아서 전자로 막으면 스와이프가 살아 있고,
들여다보다 사진이 넘어간다. 민 직후 400ms 동안은 "바깥 눌러 닫기"도 막는다
(기기에 따라 스와이프 끝에 click 이 한 번 따라온다).

미는 동안 **사진이 손가락을 따라간다**(`setSlideOffset`). 안 움직이면 민 게
먹혔는지 끝이라 안 넘어가는 건지 알 수가 없다. 넘어갈 때는 민 쪽으로
빠지고 다음 장이 반대쪽에서 들어온다(190ms). 들어오는 쪽은 한 프레임 그린
뒤에 0 으로 돌려야 애니메이션이 걸린다 — 같은 프레임에서 바꾸면 그냥
제자리다. 넘기는 동안 `.is-sliding` 이 `overflow: hidden` 을 건다. 안 걸면
틀 밖으로 나간 사진이 스크롤 영역으로 잡혀 가로 스크롤바가 깜빡인다.
화살표·키보드도 같은 길(`slideLightbox`)을 쓴다.

**핀치 확대는 브라우저가 아니라 우리가 받는다.** 라이트박스의
`touch-action: pan-y` 가 가로 손짓을 넘기기로 쓰려고 브라우저 핀치까지
끄기 때문이다(2026-10-28 에 "확대가 안 된다" 로 드러났다 — 스와이프를
넣은 커밋이 같이 껐다). 두 손가락은 `touchmove` 에서 `lightboxZoom` 으로
들어간다. 브라우저 확대와 달리 화면이 아니라 사진만 커져서 버튼은 제자리에
남고, 확대율이 올라가면 넘기기는 저절로 꺼진다. 벌린 두 손가락 가운데를
기준으로 확대한다 — 화면 가운데로 하면 보고 있던 자리가 밖으로 밀려난다.

**사진에도 댓글이 달린다.** 글·영상과 같은 `comments` 표를 쓰고,
`target_type = 'photo'`, `target_id` 는 **사진 경로**다 — `photo_likes` 의
`photo_id` 와 같은 값이라 한 사진이 두 표에서 같은 이름으로 묶인다. 그래서
`MAX_TARGET_ID` 가 100 이 아니라 400 이다(경로가 report id 보다 길다).

댓글은 라이트박스 아래에서 열리는 칸이고, 열리면 **사진이 그 위로 비켜선다**
(`--comments-h` 를 JS 가 재서 넣고 `.has-comments` 가 받는다). 칸이 사진
한가운데를 덮으면 무엇에 다는 댓글인지가 안 보인다. 사진을 눌렀을 때 창이
아니라 칸부터 닫히는 것도 같은 이유다.

뱃지(캡션 줄의 말풍선 숫자)는 `?counts=photo` 로 한 번에 받아 둔다. 사진이
6,700장이라 장마다 물을 수 없다. **달린 댓글은 캡션 위에 두 줄까지 그대로
보인다**(`.lightbox-comment-peek`) — 숫자만으로는 눌러 볼 이유가 생기지
않는다. 본문은 뱃지 수가 0 이 아닌 사진에서만 받아 오고 받은 건 들고 있는다
(`state.photoCommentPeek`).

**글 본문의 사진도 경로로 센다.** `img.src` 는 절대 URL 로 읽히는데, 그대로
좋아요·댓글 id 로 쓰면 같은 사진이 글에서 누른 것과 모아보기에서 누른 것이
따로 쌓인다. `sameOriginPath()` 가 경로로 깎아서 넘긴다(2026-10-31. 그때까지
프로덕션에 절대 URL 로 쌓인 행은 없었다 — 확인하고 고쳤다).

**댓글 화면 조각은 id 가 아니라 클래스로 찾는다.** 한 화면에 둘이 동시에 뜰
수 있어서다 — 글 상세를 보다가 본문 사진을 크게 열면 글 댓글과 사진 댓글이
함께 있다. `loadComments(type, id, scope)` 의 세 번째 인자가 그 영역이고,
빼먹으면 둘 중 먼저 나온 것(글 쪽)에 사진 댓글이 그려진다.

**관리자는 키즈노트 글·사진을 고칠 수 있다 — Notion 이 아니라 D1 에서.**
글 상세의 "제목 수정 / 본문 수정 / 숨기기 / 원래대로", 모아보기 타일의 🗑, 라이트박스
좌상단 "숨기기" 가 `post_edits`·`hidden_photos` 에 쓴다. 화면은 posts.json 을 받은 뒤
`/api/edits` 를 덧씌운다. Notion 을 고치면 cron 이 덮지만 여기 둔 건 남는다.
- 숨김은 **정리용**이다(2026-12-04 사용자가 정한 범위). 목록·모아보기·이전/다음에서
  빠질 뿐 `/data/posts/{id}.json` 과 R2 파일은 주소를 알면 열린다. 관리자에게는
  흐리게 보여서 되살릴 수 있다.
- 본문 수정은 원본 HTML 을 통째로 `content` 에 저장한다. 그 뒤로 Notion 에서 본문이
  바뀌어도 화면에는 고친 본문이 나온다 — "원래대로" 를 눌러야 원본을 다시 따른다.
- 본문 HTML 은 모든 방문자에게 그려지므로 브라우저(`sanitizeEditedHtml`)와 Function
  (`unsafeHtml`) 양쪽에서 스크립트·이벤트 속성을 막는다.
- 글째 숨긴 글의 사진에는 사진 단위 버튼이 없다. 글을 되살려야 돌아온다.

**댓글에는 쓴 사람 이름이 붙는다 — 기기 단위로(2026-12-04).** 로그인이 없으니
"누가" 는 기기가 스스로 밝힌 이름이다. 브라우저가 처음 열릴 때 `crypto.randomUUID()`
로 기기 id 를 만들어 localStorage(`kidsnote.deviceId`)에 두고, 댓글 칸의 "이름" 을
처음 적으면 `kidsnote.deviceName` 에 저장한다. 이름 없이는 댓글을 보내지 않는다.
- 사이트를 열 때 탭 세션당 한 번 `POST /api/devices {visit:true}` 로 `devices` 의
  last_seen·visits·user_agent 를 고친다. 관리자 패널 "접속 기기" 가 이 표를 보여 준다.
- 앱 데이터를 지우거나 **다른 브라우저**로 열면 새 기기다. 카톡에서 링크를 열면 카톡
  안 브라우저라 사파리와 저장소가 달라 이름을 또 묻는다. 정상이다.
- 2026-12-04 전 댓글은 `author` 가 비어 있어 "익명" 으로 뜬다.
- `comments.device_id` 는 기존 DB 에 ALTER 로 붙였다. schema.sql 의 CREATE 에는
  들어가 있지만 ALTER 는 없다 — 새 DB 는 CREATE 로, 옛 DB 는 이미 붙어 있다.
- 플레이라이트 등으로 프로덕션을 열면 기기 행이 하나 생긴다. 검증 뒤 지울 것
  (`DELETE FROM devices WHERE user_agent LIKE '%HeadlessChrome%'`).

**사이트 입구에 인증이 없다.** 6자리 가족 패스코드 게이트가 있었는데 2026-10-22 에
없앴다(장식이었고 사용자가 지워 달라고 했다). URL 을 아는 사람은 누구나 본다 —
의도된 것이다. 댓글·좋아요 쓰기도 열려 있다. 되살리자고 제안하지 말 것.

**로컬에서 재현되지 않는 500 은 `wrangler pages deployment tail` 로 잡는다.**
로컬 workerd 와 프로덕션 런타임은 제한이 다르다. PBKDF2 150k 가 `pages dev` 에서는
200 이고 프로덕션에서는 1101 이었다. 로컬이 통과한다고 고쳐진 게 아니다:

```bash
cd static-export
DEP=$(npx wrangler pages deployment list --project-name seoi-kidsnote \
      | grep -oE '[0-9a-f-]{36}' | head -1)
npx wrangler pages deployment tail "$DEP" --project-name seoi-kidsnote --format json
```

**공개 저장소에 실제 아이 사진·이름을 올리지 말 것.** README 스크린샷에 아이 실명·반 이름·
예방접종 이력이, 쿠키 안내 스크린샷에 `sessionid` 값 일부가 들어가 있었다(2026-10-21 제거·마스킹).
다시 캡처할 일이 있으면 가명 계정을 쓰거나 값을 가린 뒤 올린다.

**Notion 스키마 의존.** `resolve_schema()`가 property를 이름으로 찾는다 —
`REPORT_ID_CANDIDATES`(현 DB에서는 `번호`)와 `DATE_CANDIDATES`(`날짜`). 이 두 property를
Notion에서 이름 변경하면 export가 하드 에러로 죽는다. 현 DB 스키마가 노션 기본 템플릿
(`Name`/`Status`/`Due`/`Notes`) 잔재를 갖고 있어 이름이 내용과 안 맞아 보이지만 정상이다.

**AI 토글은 `AI_FEATURES` 시크릿/변수 하나뿐이다.** cron 이벤트에는 `inputs` 컨텍스트가 없어서
workflow_dispatch 입력으로는 cron 경로를 제어할 수 없다. 그래서 의도적으로 입력에서 제거됐다.
워크플로가 이 값을 뒤집어 `DISABLE_*` 환경변수로 `fetch.py`에 넘긴다. 같은 이유로
자녀 선택(`KIDSNOTE_CHILD_NAME`)도 입력이 아닌 시크릿이다.

## 현재 상태 (2026-10-21)

동작 중:
- 스케줄 = Cloudflare Worker (`cron-worker/`). GitHub `schedule:` 은 주석 처리됨
- D1 `papa_pjh` + Pages Functions 가 프로덕션에 배포돼 동작
- 영상: MYBOX 폴더 동기화 → `<video>` 재생 (`/stream` 경유)
- 댓글·사진 좋아요·사진 모아보기(6,598장)
- 관리자 세션 + 영상/댓글 삭제

시크릿 (Pages, production + preview 각각):
```
ADMIN_PASSCODE   초기값만. 한 번 변경하면 settings 표가 우선한다
MYBOX_TOKEN      개인 액세스 토큰, 최대 180일
```
Worker 시크릿: `GH_DISPATCH_TOKEN` (GitHub classic PAT, repo·workflow 스코프)

### 남은 일

| | 내용 |
|---|---|
| MYBOX 자동 동기화 | 지금은 관리자가 "가져오기" 를 눌러야 한다. 자동화하려면 폴더→자녀 매핑을 저장하고 Worker 가 칠 엔드포인트가 필요 |
| 삭제 동기화 | MYBOX 에서 지운 영상이 목록에 남는다. 개별 삭제로만 치울 수 있다 |
| 살구 정보 | 태어나면 `children` 의 `second` 에 `birth` 를 넣는다. 그 순간 주수 대신 D+ 로 바뀌고, `photo` 를 실제 사진으로 바꾸면서 `illustration: true` 를 지우면 된다 |

## 운영 메모

- **스케줄은 GitHub이 아니라 Cloudflare Worker(`cron-worker/`)가 쏜다.** GitHub은
  2026-10-08부터 12일간 이 저장소의 schedule 이벤트를 전혀 쏘지 않았고(설정은 멀쩡했고
  업스트림 fork는 정상이었다), 원인은 끝내 모른다. 두 워크플로의 `schedule:`은 주석으로
  남겨 뒀으니 되돌릴 수 있다 — 단 **둘 다 켜면 하루 두 번 돈다.**

      KST 19:30  세션 갱신   (30 10 * * * UTC)
      KST 20:00  미러        (0 11 * * * UTC)  → 성공 시 workflow_run 으로 정적 배포
      KST 22:00  신선도 확인 (0 13 * * * UTC)

  Worker 코드를 고쳤으면 `cd cron-worker && npx wrangler deploy` 를 해야 반영된다.
  CI가 배포하지 않는다.
- **신선도 확인은 배포 여부가 아니라 결과물을 본다.** 라이브 `data/posts.json` 의
  `exported_at` 이 24시간을 넘기면 경보다. dispatch 가 204 를 받아도 쿠키·노션·export·배포
  중 어디가 죽었을 수 있는데, `exported_at` 이 안 움직이는 것만이 그 전부를 덮는 신호다.
- **알림은 ntfy 로 간다(2026-12-03).** 앱을 따로 만들지 않았다 — 받는 사람은 ntfy 앱에서
  토픽을 구독한다. 토픽이 셋이고 섞지 않는다:

      NTFY_TOPIC          가족용. 새 키즈노트 글 + 사진·영상 업로드
                          GitHub 시크릿(정적 워크플로) + Pages 시크릿(production 만)
      NTFY_COMMENT_TOPIC  댓글 전용. Pages 시크릿(production 만). 없으면 댓글 알림은 안 간다
      NTFY_OPS_TOPIC      관리자용. cron-worker 의 notify("error") 전부. Worker 시크릿

  새 글은 정적 워크플로가 배포 **전** 라이브 `posts.json` 을 떠 두고 배포 뒤 dist 와
  id 를 비교해 한 통으로 묶어 보낸다(`.github/scripts/notify-new-posts.py`). 배포 전
  목록을 못 떴으면 보내지 않는다 — 기준 없이 비교하면 전부가 새 글이 된다.
  업로드는 브라우저가 묶음을 다 올린 뒤 `/api/uploads/done` 을 한 번 부른다. 사진마다
  보내면 30장에 폰이 30번 운다. 중간에 끊기면 알림만 빠진다. MYBOX 폴더 동기화는
  알리지 않는다(upsert 라 다시 누르면 같은 영상이 또 "새 영상" 이 된다).
  댓글은 **가족 토픽과 다른 토픽**으로 간다(2026-12-05 사용자가 따로 받기를 원했다).
  `NTFY_COMMENT_TOPIC` 이 없을 때 가족 토픽으로 대신 보내면 안 된다 — `pushNotify` 의
  topic 인자는 기본값이 NTFY_TOPIC 이라 undefined 를 넘기면 그리로 새므로 `|| ""` 로 넘긴다.
  `/api/comments` POST 가 한 건마다 바로 보낸다(묶지 않음, 도배는 1분 10개 한도가
  막는다). 제목은 "{이름} 님의 새 댓글", 본문은 대상 + 댓글 120자, 누르면 그 글·영상·사진
  (`/photos/{photoRouteId}/` — 서버에 같은 해시를 복사해 뒀다)이 열린다. 대상 이름은
  브라우저가 보낸 걸 믿지 않고 서버가 찾는다(영상=D1, 글=`post_edits` 제목 > 정적
  `data/posts/{id}.json`). 쓴 사람 폰도 울린다 — ntfy 에는 보낸 사람 빼기가 없다.
  **프로덕션에 시험 댓글을 달면 댓글 구독자 폰이 울린다.** 확인은 로컬에서 `--binding NTFY_TOPIC=<임의>`
  로 하고(댓글은 `NTFY_COMMENT_TOPIC`) `https://ntfy.sh/<임의>/json?poll=1` 로 읽는다.
  Pages 시크릿을 preview 에 넣지 않은 건 일부러다 — 프리뷰에서 시험 삼아 올린 게
  가족 폰을 울리면 안 된다.
  **토픽 이름이 곧 열쇠다.** 아는 사람은 누구나 읽고 쓸 수 있다(사이트가 주소만 알면
  열리는 것과 같은 수준). 알림 본문에 사이트에 안 보이는 걸 넣지 말 것.
- 시크릿을 쓰는 워크플로는 PAT가 필요하다(`GH_SECRETS_PAT`). 내장 `GITHUB_TOKEN`은
  `permissions:`를 어떻게 주든 Actions 시크릿을 관리할 수 없다. PAT가 잘못되면 401
  `Bad credentials`가 나오는데, 이는 scope 부족(403)이 아니라 토큰 자체가 무효라는 뜻이다.
- **`tools/`는 `.gitignore`에 걸려 있지만 그 안의 스크립트는 CI가 실행한다.** 이 디렉터리에
  새 파일을 추가하면 반드시 `git add -f` 할 것 — 아니면 CI가 checkout 후 파일 없음으로 죽는다.
- 정적 워크플로는 배포 전에 `export-report.json`을 검사해 Cloudflare Pages 한도
  (20,000 파일 / 파일당 25 MiB)와 미디어 누락 0건을 강제한다. 이 게이트를 우회하지 말 것.
- **`.env` 위치가 둘로 갈린다.** `export_static_site.py`는 `static-export/.env`를 읽고,
  `fetch.py`는 저장소 루트 `.env`를 읽는다(`--env-file` 기본값이 `parents[2]/.env`). 현재 루트
  `.env`는 존재하지 않으므로 `fetch.py` 로컬 실행은 `--auth-mode browser-cookie`가 필요하다.
  CI에서는 양쪽 다 프로세스 환경변수가 우선이라 문제되지 않는다.
- 로컬 자격증명은 `static-export/.env`(git 미추적), CI는 repo Secrets. `.env`에 남은 `WP_*`
  값은 WordPress를 쓰던 시절의 레거시로 현재 파이프라인에서 쓰이지 않는다. 값에 공백이
  있어서 `source .env`는 깨진다 — 두 스크립트 모두 자체 파서로 읽는다.
- **`KIDSNOTE_SESSION_COOKIE`는 로그인 시점부터 정해진 기간 뒤 만료된다.** 사용해도 연장되지
  않는다. 기간은 30일이었다가 2026-11 에 14일로 바뀌었다 — 코드는 기간을 가정하지 않는다.
  쿠키를 살리는 길은 두 개다:
  ① `kidsnote-session-refresh.yml`(KST 19:30)이 probe 하고 죽은 날에만 로그인한다.
  ② 미러(`kidsnote-to-notion.yml`)가 `--auth-mode auto` 로 돌고, **401 로 죽으면 한 번 더 돈다.**
  새로 받은 쿠키는 둘 다 `.github/scripts/store-session-secret.sh` 로 시크릿에 쓴다.
  ①만으로는 모자란다. probe 가 쿠키를 만든 로그인과 같은 시각에 돌아서 만료와 몇 초 차이로
  겹치고, 곧 죽을 쿠키를 통과시킨다(2026-12-02: probe 19:30:26, 만료 ~19:30:45, 20:00 미러 401 →
  하루 공백). 재시도의 probe 는 죽은 쿠키를 보고 로그인한다.
  매일 로그인하지 않는 이유는 키즈노트가 동시 세션을 추적(`already_login`)하고 계정을
  `blocked` 처리할 수 있어서다.
- **헤드리스 로그인은 가능하다.** 예전 주석의 "SPA라 불가능"은 틀렸다. 로그인 폼은 평범한
  JSON을 `POST /api/web/login/`으로 보낸다(axios `baseURL`이 `/api`, 경로는 로그인 번들이
  아니라 공유 청크에 있다). 페이로드는 `{username, password, remember_me}`이고 캡차가 없다.
  주의할 함정 두 개: ① 엔드포인트를 추정하지 말 것 — `/api/v1/users/login/`은 무엇을 보내도
  401을 주므로 자격증명 거부처럼 보인다. 진짜 경로는 빈 요청에 `400 invalid_login`을 준다.
  ② 응답의 `sessionid` 쿠키는 `.kidsnote.com`으로 스코프되므로 `domain="www.kidsnote.com"`
  으로 조회하면 `None`이 나온다. `_sessionid_of()`를 쓸 것.
- `invalid_password` 에러는 아이디가 틀렸을 때도 똑같이 나온다(계정 열거 방지).
  `/api/v1/second-factors/{username}/`도 없는 계정에 200을 주므로 존재 확인에 못 쓴다.
- 2FA가 켜진 계정은 자동 갱신이 불가능하다. `fetch.py`가 비밀번호를 보내기 전에 먼저
  확인하고 설명과 함께 중단한다. 현재 계정은 2FA 꺼짐.
- `logs/`와 `backups/`는 gitignore 대상이다. `backups/launchd/`의 plist는 GitHub Actions로
  이관되기 전 로컬 스케줄러 잔재이며 현재 로드돼 있지 않다.
