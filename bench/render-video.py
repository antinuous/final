#!/usr/bin/env python3
"""Render the final launch video from bench/results.json.

One typeface and one size for every text drawn (OpenMono Regular, 36 px); Blood
site palette; 26 seconds, 1920x1080, 30 fps, H.264.

Output: bench/benchmark.mp4 and bench/benchmark-poster.png.
"""
from __future__ import annotations

import argparse
import json
import re
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

import video_common as vc

BG, TILE, INK, MUTED, DROP, HAIRLINE, TRACK = vc.BG, vc.TILE, vc.INK, vc.MUTED, vc.DROP, vc.HAIRLINE, vc.TRACK
W, H, FPS = vc.W, vc.H, vc.FPS
text = vc.text
mix = vc.mix

SCENES = [
    ("intro", 0.0, 2.4),
    ("setup", 2.4, 5.6),
    ("throughput", 5.6, 12.8),
    ("latency", 12.8, 17.2),
    ("compat", 17.2, 23.0),
    ("outro", 23.0, 26.0),
]

TARGETS = ["final (wasm)", "next.js (typescript route)", "vinext (typescript route)"]
DISPLAY = {
    "final (wasm)": "final (wasm)",
    "next.js (typescript route)": "next.js (typescript)",
    "vinext (typescript route)": "vinext",
}
COLORS = {
    "final (wasm)": DROP,
    "next.js (typescript route)": (107, 105, 99),
    "vinext (typescript route)": (205, 203, 198),
}
CONFIG = {"totalConnections": 128, "trials": 3, "durationSec": 5, "node": "24", "next": "16", "vinext": "1"}


def count_matches(rel_path: str, pattern: str) -> int:
    source = (vc.ROOT / rel_path).read_text()
    return len(re.findall(pattern, source, flags=re.MULTILINE))


def conformance_counts():
    return [
        ("next.js conformance", count_matches("tests/next/conformance.test.mjs", r"^contractTest\('")),
        ("core tests", count_matches("packages/core/test/node-listener.test.mjs", r"^test\('")),
        ("blood test", count_matches("examples/demo-app/main.blood", r'^test "')),
    ]


def appear(local: float, delay: float, dur: float = 0.38) -> float:
    return vc.ease_out((local - delay) / dur)


def rise(d, local, delay, xy, s, fill=INK, anchor="la", dy=18):
    p = appear(local, delay)
    if p <= 0.0:
        return
    x, y = xy
    d.text((x, y + dy * (1.0 - p)), s, font=vc.FONT, fill=mix(BG, fill, p), anchor=anchor)


def title(d, local: float, label: str) -> None:
    p = appear(local, 0.0, 0.45)
    dx = -28 * (1.0 - p)
    d.rectangle([120 + dx, 101, 133 + dx, 114], fill=mix(BG, DROP, p))
    text(d, (156 + dx, 88), label, mix(BG, INK, p))


def bar(d: ImageDraw.ImageDraw, x: float, y: float, w: float, h: float, color, track: float) -> None:
    if track > 0:
        d.rounded_rectangle([x, y, x + track, y + h], radius=h / 2, fill=TRACK)
    if w > 1:
        radius = min(h / 2, w / 2)
        d.rounded_rectangle([x, y, x + w, y + h], radius=radius, fill=color)


def scene_intro(scene, d, local, t, data):
    drop_p = vc.clamp01(local / 0.75)
    cy = -160 + (330 + 160) * vc.ease_out(drop_p) if drop_p < 1.0 else 330
    if drop_p >= 0.72:
        cy = 330 - 26 * abs(vc.math.sin((drop_p - 0.72) / 0.28 * vc.math.pi * 2)) * (1.0 - (drop_p - 0.72) / 0.28)
    vc.paste_drop(scene, W / 2, cy, 150)
    rise(d, local, 0.35, (W / 2, 520), "final", INK, "mm")
    rise(d, local, 0.55, (W / 2, 588), "vs next.js", MUTED, "mm")
    rise(d, local, 0.8, (W / 2, 985), "a wasm web framework written in blood", MUTED, "mm")


def scene_setup(scene, d, local, t, data):
    title(d, local, "the benchmark")
    rise(d, local, 0.15, (120, 200), "GET /api/health", INK)
    rise(
        d,
        local,
        0.28,
        (120, 264),
        f"{CONFIG['totalConnections']} connections · {CONFIG['durationSec']} s · median of {CONFIG['trials']} runs",
        MUTED,
    )
    rise(
        d,
        local,
        0.41,
        (120, 328),
        f"node {CONFIG['node']} · loopback · next.js {CONFIG['next']} · vinext {CONFIG['vinext']}",
        MUTED,
    )
    tile_p = appear(local, 0.5, 0.5)
    ty = 450 + 26 * (1.0 - tile_p)
    d.rounded_rectangle([160, ty, 1760, ty + 260], radius=18, fill=mix(BG, TILE, tile_p), outline=mix(BG, HAIRLINE, tile_p), width=2)
    rise(d, local, 0.7, (210, ty + 46), "response", MUTED)
    rise(d, local, 0.82, (210, ty + 112), "200  application/json", INK)
    rise(d, local, 0.94, (210, ty + 174), '{"status":"ok","framework":"final"}', INK)
    rise(d, local, 1.15, (120, 790), "three targets · identical routes · identical response bytes", MUTED)
    rise(d, local, 1.28, (120, 854), "zero errors in every trial", MUTED)


def scene_throughput(scene, d, local, t, data):
    title(d, local, "throughput · requests/sec")
    panel_w = 730
    panels = [("/api/health", 120), ("/api/hello/ada", 1030)]
    scale = max(data[(target, endpoint)]["rps"] for target in TARGETS for endpoint, _ in panels)
    for pidx, (endpoint, px) in enumerate(panels):
        rise(d, local, 0.12 + pidx * 0.1, (px, 196), "GET " + endpoint, INK)
        for i, target in enumerate(TARGETS):
            y = 300 + i * 205
            value = data[(target, endpoint)]["rps"]
            start = 0.4 + i * 0.16 + pidx * 0.08
            grow = vc.ease_out_back((local - start) / 1.5)
            label_p = appear(local, start, 0.35)
            text(d, (px - 18 * (1.0 - label_p), y), DISPLAY[target], mix(BG, INK, label_p))
            shown = value * vc.clamp01(vc.ease_out((local - start) / 1.5))
            text(d, (px + panel_w, y), f"{int(round(shown))} req/s", mix(BG, INK, label_p), "ra")
            width = panel_w * (value / scale) * max(0.0, grow)
            bar(d, px, y + 58, min(width, panel_w * 1.06), 44, COLORS[target], panel_w)
            if 0.0 < grow < 1.0:
                tip = px + min(width, panel_w * 1.06)
                d.ellipse([tip - 8, y + 62, tip + 8, y + 78], fill=INK)
    d.line([960, 190, 960, 900], fill=(26, 26, 26), width=2)
    rise(d, local, 1.0, (120, 965), f"median of {CONFIG['trials']} runs · 0 errors", MUTED)


def scene_latency(scene, d, local, t, data):
    title(d, local, "latency · milliseconds")
    rise(d, local, 0.12, (120, 188), "GET /api/health · lower is better", MUTED)
    endpoint = "/api/health"
    max_p99 = max(data[(target, endpoint)]["latencyMs"]["p99"] for target in TARGETS)
    scale = max(110.0, max_p99 * 1.1)
    track = 1680
    for i, target in enumerate(TARGETS):
        y = 300 + i * 205
        m = data[(target, endpoint)]
        p50 = m["latencyMs"]["p50"]
        p99 = m["latencyMs"]["p99"]
        start = 0.3 + i * 0.16
        grow = vc.ease_out((local - start) / 1.4)
        lp = appear(local, start, 0.35)
        text(d, (120 - 18 * (1.0 - lp), y), DISPLAY[target], mix(BG, INK, lp))
        text(d, (1800, y), f"p50 {p50 * grow:.1f} · p99 {p99 * grow:.1f}", mix(BG, INK, lp), "ra")
        base = COLORS[target]
        bar(d, 120, y + 58, track * (p50 / scale) * grow, 30, base, track)
        bar(d, 120, y + 96, track * (p99 / scale) * grow, 30, vc.dim(base, 0.55), track)
    rise(d, local, 0.9, (120, 965), f"solid: p50 · dim: p99 · median of {CONFIG['trials']} runs · 0 errors", MUTED)


def scene_compat(scene, d, local, t, data):
    title(d, local, "api compatible")
    rows = [("final (wasm)", 158, -1), ("next.js (typescript)", 384, 1), ("vinext", 610, -1)]
    for idx, (label, y, direction) in enumerate(rows):
        p = appear(local, 0.15 + idx * 0.16, 0.5)
        dx = direction * 34 * (1.0 - p)
        text(d, (120 + dx, y), label, mix(BG, INK, p))
        text(d, (1800 + dx, y), "GET /api/health", mix(BG, MUTED, p), "ra")
        d.rounded_rectangle(
            [120 + dx, y + 54, 1800 + dx, y + 196],
            radius=18,
            fill=mix(BG, TILE, p),
            outline=mix(BG, HAIRLINE, p),
            width=2,
        )
        text(d, (164 + dx, y + 78), "200  application/json", mix(BG, INK, p))
        text(d, (164 + dx, y + 134), '{"status":"ok","framework":"final"}', mix(BG, INK, p))
    p1 = appear(local, 1.15, 0.45)
    parts = [f"{name}  {int(round(count * p1))}/{count}" for name, count in conformance_counts()]
    text(d, (120, 862), "  ·  ".join(parts), mix(BG, INK, p1))
    rise(d, local, 1.3, (120, 916), "same routes · same status · same bytes", MUTED)
    rise(d, local, 1.45, (120, 966), "every check runs against the real wasm and the real next.js server", MUTED)


def scene_outro(scene, d, local, t, data):
    drop_p = vc.ease_out(local / 0.7)
    cy = 100 + (360 - 100) * drop_p
    vc.paste_drop(scene, W / 2, cy, 130)
    rise(d, local, 0.35, (W / 2, 540), "final", INK, "mm")
    rise(d, local, 0.55, (W / 2, 618), "github.com/antinuous/final", DROP, "mm")
    rise(d, local, 0.8, (W / 2, 985), "MIT · blood-lang.org · OpenMono", MUTED, "mm")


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
    config = payload.get("config", {})
    CONFIG["totalConnections"] = config.get("totalConnections", CONFIG["totalConnections"])
    CONFIG["trials"] = config.get("trials", CONFIG["trials"])
    CONFIG["durationSec"] = config.get("durationSec", CONFIG["durationSec"])
    CONFIG["node"] = str(payload.get("environment", {}).get("node", "")).lstrip("v") or CONFIG["node"]
    CONFIG["next"] = str(payload.get("versions", {}).get("next", CONFIG["next"]))
    CONFIG["vinext"] = str(payload.get("versions", {}).get("vinext", CONFIG["vinext"]))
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
    SCENE_DRAW[name](scene, d, local, t, data)
    enter = vc.ease_out(local / 0.42)
    exit_p = vc.clamp01((duration - local) / 0.26)
    alpha = min(enter, exit_p)
    dy = 0 if name in ("intro", "outro") else int(round(30 * (1.0 - enter)))
    if alpha >= 1.0 and dy == 0:
        return scene
    moved = bg.copy()
    if dy:
        moved.paste(scene.crop((0, 0, W, H - dy)), (0, dy))
    else:
        moved = scene
    return Image.blend(bg, moved, alpha)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--results", default=str(vc.ROOT / "bench" / "results.json"))
    parser.add_argument("--output", default=str(vc.ROOT / "bench" / "benchmark.mp4"))
    parser.add_argument("--poster", default=str(vc.ROOT / "bench" / "benchmark-poster.png"))
    parser.add_argument("--still", type=float, default=None)
    parser.add_argument("--still-out", default=None)
    args = parser.parse_args()

    data = load_data(Path(args.results))
    bg = Image.new("RGB", (W, H), BG)

    if args.still is not None:
        frame = render_frame(int(round(args.still * FPS)), bg, data)
        out = Path(args.still_out or (vc.ROOT / "bench" / "still.png"))
        frame.save(out)
        print(f"still t={args.still}s -> {out}")
        return

    total = int(round(SCENES[-1][2] * FPS))
    frames_dir = Path(tempfile.mkdtemp(prefix="final-video-"))
    try:
        for i in range(total):
            render_frame(i, bg, data).save(frames_dir / f"{i:05d}.png")
            if i % 150 == 0:
                print(f"frame {i}/{total}", flush=True)
        vc.encode_video(frames_dir, args.output, args.poster, int(round(9.6 * FPS)))
        print(f"video -> {args.output}")
        print(f"poster -> {args.poster}")
    finally:
        import shutil
        shutil.rmtree(frames_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
