"""새로 올라온 키즈노트 글을 ntfy 로 가족에게 알린다.

    notify-new-posts.py <배포 전 라이브 posts.json> <배포한 dist posts.json>

두 목록의 id 차집합이 새 글이다. 배포 전 목록이 없거나 깨졌으면 아무것도
보내지 않는다 — 비교 기준 없이 보내면 전부가 "새 글" 이 된다. 같은 이유로
한 번에 너무 많이(MAX_NEW 초과) 새로 잡히면 재구축 같은 이상 상황으로 보고
건수만 알린다.

글마다 한 통씩 보내지 않고 한 통으로 묶는다. 저녁 한 번에 알림장·앨범·공지가
서너 개씩 들어오는데, 폰이 그만큼 울리면 끄게 된다.

NTFY_TOPIC 이 없으면 조용히 끝난다.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.request

SITE = "https://seoi-kidsnote.pages.dev"
CHILD_NAMES = {"seoi": "서이", "second": "살구"}
MAX_NEW = 30
MAX_LINES = 6


def load_ids(path: str) -> list[dict] | None:
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)["posts"]
    except (OSError, ValueError, KeyError, TypeError):
        return None


def clean_title(post: dict) -> str:
    # "_2 [2026-12-03] 알림장: 👩‍🏫 ☁️ 🎨 미술" → "알림장: 👩‍🏫 ☁️ 🎨 미술"
    title = re.sub(r"^_\d+\s*", "", str(post.get("title") or ""))
    title = re.sub(r"^\[\d{4}-\d{2}-\d{2}\]\s*", "", title)
    return title.strip() or str(post.get("type_label") or "새 글")


def main() -> int:
    topic = os.environ.get("NTFY_TOPIC", "").strip()
    if not topic:
        print("NTFY_TOPIC 없음 - 알림 건너뜀")
        return 0

    before = load_ids(sys.argv[1])
    after = load_ids(sys.argv[2])
    if before is None or after is None:
        print("비교할 목록이 없음 - 알림 건너뜀")
        return 0

    known = {p.get("id") for p in before}
    new = [p for p in after if p.get("id") not in known]
    if not new:
        print("새 글 없음")
        return 0

    names = sorted({CHILD_NAMES.get(p.get("child"), "") for p in new} - {""})
    who = f"{'·'.join(names)} " if names else ""

    if len(new) > MAX_NEW:
        # 정상적인 하루에는 나올 수 없는 숫자다. 목록을 늘어놓지 않는다.
        title = f"{who}키즈노트 글 {len(new)}건이 반영됐어요"
        message = "한꺼번에 많이 들어왔어요. 사이트에서 확인해 주세요."
        click = f"{SITE}/"
    else:
        labels: dict[str, int] = {}
        for p in new:
            label = str(p.get("type_label") or "글")
            labels[label] = labels.get(label, 0) + 1
        title = f"{who}새 " + ", ".join(f"{k} {v}건" for k, v in labels.items())
        lines = [f"• {clean_title(p)}" for p in new[:MAX_LINES]]
        if len(new) > MAX_LINES:
            lines.append(f"…외 {len(new) - MAX_LINES}건")
        message = "\n".join(lines)
        # 하나면 그 글로, 여럿이면 목록으로.
        click = f"{SITE}/posts/{new[0]['id']}/" if len(new) == 1 else f"{SITE}/"

    payload = {
        "topic": topic,
        "title": title,
        "message": message,
        "click": click,
        "tags": ["school"],
    }
    req = urllib.request.Request(
        os.environ.get("NTFY_SERVER", "https://ntfy.sh"),
        data=json.dumps(payload).encode("utf-8"),
        headers={"content-type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        print(f"ntfy {resp.status}: {title}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
