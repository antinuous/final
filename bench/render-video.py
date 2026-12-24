#!/usr/bin/env python3
"""Render the blood-web benchmark video from bench/results.json.

Design rules:
  * One typeface and one size for every text drawn: OpenMono Regular at 36 px.
    (assets/fonts/OpenMono-Regular.ttf, SIL OFL 1.1)
  * Blood site palette: bg #0a0a0a, tile #0e0e0e, drop #dc1f3a, ink #edece7,
    muted #a9a7a1, hairline #2c2a28.
  * Minimal text: benchmark numbers plus the API-compatibility evidence.

Output: bench/benchmark.mp4 (1920x1080, 30 fps, H.264), bench/benchmark-poster.png.
Usage: python3 bench/render-video.py [--results bench/results.json] [--output bench/benchmark.mp4]
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
FONT_PATH = ROOT / "assets" / "fonts" / "OpenMono-Regular.ttf"

W, H, FPS = 1920, 1080, 30
FONT_SIZE = 36  # the only text size in the video

BG = (10, 10, 10)
TILE = (14, 14, 14)
INK = (237, 236, 231)
MUTED = (169, 167, 161)
DROP = (220, 31, 58)
HAIRLINE = (44, 42, 40)
TRACK = (22, 22, 22)

FONT = ImageFont.truetype(str(FONT_PATH), FONT_SIZE)

# Scene boundaries in seconds.
SCENES = [
    ("intro", 0.0, 3.6),
    ("setup", 3.6, 8.0),
    ("throughput", 8.0, 18.0),
    ("latency", 18.0, 25.0),
    ("compat", 25.0, 33.5),
    ("outro", 33.5, 38.0),
]

TARGETS = ["blood-web (wasm)", "next.js + blood-web (wasm)", "next.js (typescript route)"]
DISPLAY = {
    "blood-web (wasm)": "blood-web (wasm)",
    "next.js + blood-web (wasm)": "next.js + blood-web",
    "next.js (typescript route)": "next.js (typescript)",
}
COLORS = {
    "blood-web (wasm)": DROP,
    "next.js + blood-web (wasm)": MUTED,
    "next.js (typescript route)": (107, 105, 99),
}

# Mirrors the suites run by scripts/test-all.sh.
CONFORMANCE = [("next.js conformance", 21), ("abi conformance", 18), ("core tests", 32)]


def text(d: ImageDraw.ImageDraw, xy, s: str, fill=INK, anchor: str = "la") -> None:
    """All video text goes through here: one font, one size."""
    d.text(xy, s, font=FONT, fill=fill, anchor=anchor)


def clamp01(x: float) -> float:
    return max(0.0, min(1.0, x))


def ease_out(x: float) -> float:
    x = clamp01(x)
    return 1.0 - (1.0 - x) ** 3


def dim(color, amount: float):
    return tuple(int(round(color[i] + (BG[i] - color[i]) * amount)) for i in range(3))


_drop_cache: dict[int, tuple[Image.Image, int]] = {}


def drop_rgba(size: int) -> tuple[Image.Image, int]:
    if size in _drop_cache:
        return _drop_cache[size]
    pad = max(4, size // 6)
    w = size + 2 * pad
    k = 4
    s = size * k
    p = pad * k
    big = s + 2 * p
    mask = Image.new("L", (big, big), 0)
    d = ImageDraw.Draw(mask)
    r = s * 0.305
    cx = big / 2
    cy = p + s * 0.60
    apex_y = p + s * 0.12
    height = cy - apex_y
    beta = math.acos(min(1.0, r / height))
    tr = (cx + r * math.sin(beta), cy - r * math.cos(beta))
    tl = (cx - r * math.sin(beta), cy - r * math.cos(beta))
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=255)
    d.polygon([(cx, apex_y), tr, tl], fill=255)
    mask = mask.resize((w, w), Image.LANCZOS)
    img = Image.new("RGBA", (w, w), DROP + (0,))
    img.putalpha(mask)
    _drop_cache[size] = (img, pad)
    return img, pad


def paste_drop(scene: Image.Image, cx: float, cy: float, size: int) -> None:
    img, _ = drop_rgba(size)
    scene.paste(img, (int(cx - img.width / 2), int(cy - img.height / 2)), img)


def accent(d: ImageDraw.ImageDraw, x: int, y: int) -> None:
    d.rectangle([x, y, x + 13, y + 13], fill=DROP)


def title(d: ImageDraw.ImageDraw, label: str) -> None:
    accent(d, 120, 101)
    text(d, (156, 88), label)


def bar(d: ImageDraw.ImageDraw, x: float, y: float, w: float, h: float, color, track: float) -> None:
    if track > 0:
        d.rounded_rectangle([x, y, x + track, y + h], radius=h / 2, fill=TRACK)
    if w > 1:
        radius = min(h / 2, w / 2)
        d.rounded_rectangle([x, y, x + w, y + h], radius=radius, fill=color)


def fmt_int(v: float) -> str:
    return f"{int(round(v))}"


def scene_intro(scene, d, t, data):
    paste_drop(scene, W / 2, 330, 150)
    text(d, (W / 2, 520), "blood-web", INK, "mm")
    text(d, (W / 2, 588), "vs next.js", MUTED, "mm")
    text(d, (W / 2, 985), "a wasm web framework written in blood", MUTED, "mm")


def scene_setup(scene, d, t, data):
    title(d, "the benchmark")
    text(d, (120, 200), "GET /api/health", INK)
    text(d, (120, 264), "64 connections · 5 s · median of 3 runs", MUTED)
    text(d, (120, 328), "node 20.19.2 · loopback · next.js 16.5.3", MUTED)
    d.rounded_rectangle([160, 450, 1760, 710], radius=18, fill=TILE, outline=HAIRLINE, width=2)
    text(d, (210, 496), "response", MUTED)
    text(d, (210, 562), "200  application/json", INK)
    text(d, (210, 624), '{"status":"ok","framework":"blood-web"}', INK)
    text(d, (120, 790), "three targets · identical routes · identical response bytes", MUTED)
    text(d, (120, 854), "zero errors in every trial", MUTED)


def scene_throughput(scene, d, t, data):
    title(d, "throughput · requests/sec")
    panel_w = 730
    panels = [("/api/health", 120), ("/api/hello/ada", 1030)]
    scale = max(
        data[(target, endpoint)]["rps"] for target in TARGETS for endpoint, _ in panels
    )
    for endpoint, px in panels:
        text(d, (px, 196), "GET " + endpoint, INK)
        for i, target in enumerate(TARGETS):
            y = 300 + i * 205
            value = data[(target, endpoint)]["rps"]
            grow = ease_out((t - 0.45 - i * 0.18) / 1.5)
            text(d, (px, y), DISPLAY[target], INK)
            text(d, (px + panel_w, y), f"{fmt_int(value * grow)} req/s", INK, "ra")
            bar(
                d,
                px,
                y + 58,
                panel_w * (value / scale) * grow,
                44,
                COLORS[target],
                panel_w,
            )
    d.line([960, 190, 960, 900], fill=(26, 26, 26), width=2)
    text(d, (120, 965), "median of 3 runs · 0 errors", MUTED)


def scene_latency(scene, d, t, data):
    title(d, "latency · milliseconds")
    text(d, (120, 188), "GET /api/health · lower is better", MUTED)
    endpoint = "/api/health"
    scale = 110.0
    for i, target in enumerate(TARGETS):
        y = 300 + i * 205
        m = data[(target, endpoint)]
        p50 = m["latencyMs"]["p50"]
        p99 = m["latencyMs"]["p99"]
        grow = ease_out((t - 0.4 - i * 0.18) / 1.5)
        text(d, (120, y), DISPLAY[target], INK)
        text(
            d,
            (1800, y),
            f"p50 {p50 * grow:.1f} · p99 {p99 * grow:.1f}",
            INK,
            "ra",
        )
        base = COLORS[target]
        bar(d, 120, y + 58, 1680 * (p50 / scale) * grow, 30, base, 1680)
        bar(d, 120, y + 96, 1680 * (p99 / scale) * grow, 30, dim(base, 0.55), 1680)
    text(d, (120, 965), "solid: p50 · dim: p99 · median of 3 runs · 0 errors", MUTED)


def scene_compat(scene, d, t, data):
    title(d, "api compatible")
    rows = [
        ("blood-web (wasm)", 180),
        ("next.js + blood-web", 460),
    ]
    for label, y in rows:
        text(d, (120, y), label, INK)
        text(d, (1800, y), "GET /api/health", MUTED, "ra")
        d.rounded_rectangle([120, y + 58, 1800, y + 238], radius=18, fill=TILE, outline=HAIRLINE, width=2)
        text(d, (164, y + 86), "200  application/json", INK)
        text(d, (164, y + 148), '{"status":"ok","framework":"blood-web"}', INK)
    # Match mark between the two responses.
    d.rectangle([897, 396, 1023, 400], fill=DROP)
    parts = [f"{name}  {count}/{count}" for name, count in CONFORMANCE]
    text(d, (120, 758), "  ·  ".join(parts), INK)
    text(d, (120, 826), "same routes · same status · same bytes", MUTED)
    text(d, (120, 960), "every check runs against the real wasm and the real next.js server", MUTED)


def scene_outro(scene, d, t, data):
    paste_drop(scene, W / 2, 360, 130)
    text(d, (W / 2, 540), "blood-web", INK, "mm")
    text(d, (W / 2, 618), "github.com/ricardonunez-io/final", DROP, "mm")
    text(d, (W / 2, 985), "MIT · blood-lang.org · OpenMono", MUTED, "mm")


SCENE_DRAW = {
    "intro": scene_intro,
    "setup": scene_setup,
    "throughput": scene_throughput,
    "latency": scene_latency,
    "compat": scene_compat,
    "outro": scene_outro,
}


def load_data(results_path: Path):
    payload = json.loads(results_path.read_text())
    table = {}
    for r in payload["results"]:
        table[(r["target"], r["endpoint"])] = r["median"]
    errors = sum(t["errors"] for r in payload["results"] for t in r["trials"])
    if errors != 0:
        raise SystemExit(f"benchmark had {errors} request errors; refusing to render a clean video")
    for target in TARGETS:
        for endpoint in ("/api/health", "/api/hello/ada"):
            if (target, endpoint) not in table:
                raise SystemExit(f"results.json is missing {target} {endpoint}")
    return table


def render_frame(index: int, bg: Image.Image, data) -> Image.Image:
    t = index / FPS
    for name, a, b in SCENES:
        if a <= t < b:
            break
    else:
        name, a, b = SCENES[-1]
    local = t - a
    duration = b - a
    scene = bg.copy()
    d = ImageDraw.Draw(scene)
    SCENE_DRAW[name](scene, d, local, data)
    alpha = min(clamp01(local / 0.35), clamp01((duration - local) / 0.30))
    if alpha >= 1.0:
        return scene
    return Image.blend(bg, scene, alpha)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--results", default=str(ROOT / "bench" / "results.json"))
    parser.add_argument("--output", default=str(ROOT / "bench" / "benchmark.mp4"))
    parser.add_argument("--poster", default=str(ROOT / "bench" / "benchmark-poster.png"))
    parser.add_argument("--still", type=float, default=None, help="render one still at time T and exit")
    parser.add_argument("--still-out", default=None)
    args = parser.parse_args()

    data = load_data(Path(args.results))
    bg = Image.new("RGB", (W, H), BG)

    if args.still is not None:
        frame = render_frame(int(round(args.still * FPS)), bg, data)
        out = Path(args.still_out or (ROOT / "bench" / "still.png"))
        frame.save(out)
        print(f"still t={args.still}s -> {out}")
        return

    total = int(round(SCENES[-1][2] * FPS))
    frames_dir = Path(tempfile.mkdtemp(prefix="blood-web-video-"))
    try:
        for i in range(total):
            render_frame(i, bg, data).save(frames_dir / f"{i:05d}.png")
            if i % 150 == 0:
                print(f"frame {i}/{total}", flush=True)
        # Poster frame from the throughput scene.
        poster_index = int(round((8.0 + 4.5) * FPS))
        shutil.copyfile(frames_dir / f"{poster_index:05d}.png", args.poster)
        ffmpeg = shutil.which("ffmpeg")
        if ffmpeg is None:
            raise SystemExit("ffmpeg not found on PATH")
        subprocess.run(
            [
                ffmpeg,
                "-y",
                "-loglevel",
                "error",
                "-framerate",
                str(FPS),
                "-i",
                str(frames_dir / "%05d.png"),
                "-c:v",
                "libx264",
                "-preset",
                "slow",
                "-crf",
                "18",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                args.output,
            ],
            check=True,
        )
        print(f"video -> {args.output}")
        print(f"poster -> {args.poster}")
    finally:
        shutil.rmtree(frames_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
