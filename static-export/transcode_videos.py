#!/usr/bin/env python3
"""MYBOX 영상을 가벼운 재생용 사본으로 바꿔 R2 에 올린다.

    python3 transcode_videos.py            # 사본이 없는 영상 전부
    python3 transcode_videos.py --limit 2  # 최근 2개만
    python3 transcode_videos.py --id video-19eb855df1f4 --force

왜 필요한가 (2026-12-05):
  폰 원본은 1080p HEVC 14Mbps 라 한 편이 60~250MB 다. 그 속도보다 느린 회선에서는
  끊기고, 재생 정보(moov)가 파일 끝에 있어 시작 전에 끝까지 한 번 더 다녀와야 하며,
  범위 요청마다 /stream 이 MYBOX 다운로드 URL 을 새로 받는다. 가족이 폰으로 보는
  영상에 원본 화질은 필요 없다(사용자 확인).

무엇을 하나:
  /api/videos 에서 mybox 영상을 받고, R2 `videos/{id}.mp4` 가 없는 것만
  /api/videos/{id}/stream 으로 내려받아(토큰이 필요 없다) 긴 변 1280px H.264
  ~2Mbps + faststart 로 다시 만들어 올린다. /stream 은 그 키가 있으면 R2 에서
  내주고 없으면 예전처럼 MYBOX 를 중계한다. 그래서 D1 은 건드리지 않는다.
  원본은 MYBOX 에 그대로 남는다(보관본).

자격증명은 export 와 같다: R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY /
CLOUDFLARE_ACCOUNT_ID (static-export/.env 또는 환경변수).
"""
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import requests

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from export_static_site import env_value, load_env_file, require_value  # noqa: E402

SITE = "https://seoi-kidsnote.pages.dev"
PREFIX = "videos/"
UA = "kidsnote-transcoder/1.0"

# 긴 변 1280. 폰 화면에서 1080p 와 구분이 거의 안 되고 비트레이트는 1/6 이 된다.
# crf 가 화질을 정하고 maxrate 가 느린 회선을 위한 천장이다.
SCALE = (
    "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease,"
    "scale=trunc(iw/2)*2:trunc(ih/2)*2"
)
HDR_TRANSFERS = {"arib-std-b67", "smpte2084"}
HDR_TONEMAP = (
    "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,"
    "tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,"
)


def fetch_json(url: str) -> dict:
    resp = requests.get(url, headers={"User-Agent": UA, "accept": "application/json"}, timeout=60)
    resp.raise_for_status()
    return resp.json()


def download(url: str, dest: Path) -> None:
    with requests.get(url, headers={"User-Agent": UA}, stream=True, timeout=120) as resp:
        resp.raise_for_status()
        with dest.open("wb") as out:
            for chunk in resp.iter_content(chunk_size=1 << 20):
                out.write(chunk)


def probe_transfer(path: Path) -> str:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries", "stream=color_transfer", "-of", "csv=p=0", str(path)],
        capture_output=True, text=True,
    )
    return out.stdout.strip()


def has_filter(name: str) -> bool:
    out = subprocess.run(["ffmpeg", "-hide_banner", "-filters"], capture_output=True, text=True)
    return f" {name} " in out.stdout


def transcode(src: Path, dest: Path) -> None:
    vf = SCALE
    if probe_transfer(src) in HDR_TRANSFERS:
        if has_filter("zscale"):
            vf = HDR_TONEMAP + SCALE
        else:
            print("  HDR source but ffmpeg has no zscale — colors may look washed out", flush=True)
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(src),
        # 첫 영상·첫 오디오만. 아이폰 영상의 apac(공간 음향)·mebx(메타데이터) 트랙은 버린다.
        "-map", "0:v:0", "-map", "0:a:0?",
        "-vf", vf,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
        "-maxrate", "2500k", "-bufsize", "5000k",
        "-profile:v", "high", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-ac", "2",
        "-movflags", "+faststart",
        str(dest),
    ]
    subprocess.run(cmd, check=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--limit", type=int, default=0, help="최근 것부터 이만큼만")
    parser.add_argument("--id", action="append", default=[], help="이 영상만 (여러 번 가능)")
    parser.add_argument("--force", action="store_true", help="사본이 있어도 다시 만든다")
    parser.add_argument("--site", default=SITE)
    args = parser.parse_args()

    if not shutil.which("ffmpeg"):
        print("ffmpeg not found", file=sys.stderr)
        return 1

    env = load_env_file(HERE / ".env")
    import boto3
    from botocore.config import Config

    bucket = env_value(env, "R2_BUCKET", "kidsnote-media")
    s3 = boto3.client(
        "s3",
        endpoint_url=f"https://{require_value(env, 'CLOUDFLARE_ACCOUNT_ID')}.r2.cloudflarestorage.com",
        aws_access_key_id=require_value(env, "R2_ACCESS_KEY_ID"),
        aws_secret_access_key=require_value(env, "R2_SECRET_ACCESS_KEY"),
        region_name="auto",
        config=Config(retries={"max_attempts": 8, "mode": "standard"}),
    )

    existing: set[str] = set()
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=PREFIX):
        for obj in page.get("Contents") or []:
            existing.add(obj["Key"])

    videos = [v for v in fetch_json(f"{args.site}/api/videos")["videos"] if v.get("source") == "mybox"]
    if args.id:
        videos = [v for v in videos if v["id"] in set(args.id)]
    todo = [v for v in videos if args.force or f"{PREFIX}{v['id']}.mp4" not in existing]
    if args.limit:
        todo = todo[: args.limit]
    print(f"{len(videos)} mybox videos, {len(existing)} already in R2, {len(todo)} to do", flush=True)

    failed = 0
    with tempfile.TemporaryDirectory(prefix="kidsnote-transcode-") as tmp:
        tmpdir = Path(tmp)
        for n, video in enumerate(todo, 1):
            vid = video["id"]
            src = tmpdir / f"{vid}.src"
            out = tmpdir / f"{vid}.mp4"
            started = time.time()
            try:
                download(f"{args.site}/api/videos/{vid}/stream", src)
                transcode(src, out)
                s3.upload_file(
                    str(out), bucket, f"{PREFIX}{vid}.mp4",
                    ExtraArgs={"ContentType": "video/mp4"},
                )
                print(
                    f"[{n}/{len(todo)}] {vid} {video.get('title', '')}: "
                    f"{src.stat().st_size / 1e6:.0f}MB -> {out.stat().st_size / 1e6:.1f}MB "
                    f"({time.time() - started:.0f}s)",
                    flush=True,
                )
            except Exception as exc:  # 하나가 깨져도 나머지는 계속한다.
                failed += 1
                print(f"[{n}/{len(todo)}] {vid} FAILED: {exc}", flush=True)
            finally:
                src.unlink(missing_ok=True)
                out.unlink(missing_ok=True)

    print(f"done: {len(todo) - failed} ok, {failed} failed", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
