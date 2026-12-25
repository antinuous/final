#!/usr/bin/env python3
"""Render the balls comparison: every target gets a lane, and its ball moves left
and right at the measured requests/sec (ball speed is directly proportional to the
benchmark median). Covers every target in bench/results.json.

One typeface and one size for every text (OpenMono Regular, 36 px); 16 seconds,
1920x1080, 30 fps, H.264. Output: bench/balls.mp4 and bench/balls-poster.png.
"""
from __future__ import annotations

import argparse
import json
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

import video_common as vc

BG, INK, MUTED, DROP, HAIRLINE, TRACK = vc.BG, vc.INK, vc.MUTED, vc.DROP, vc.HAIRLINE, vc.TRACK
W, H, FPS = vc.W, vc.H, vc.FPS
text = vc.text
mix = vc.mix

DISPLAY = {
    "final (wasm)": "final (wasm)",
    "next.js (typescript route)": "next.js (typescript)",
    "vinext (typescript route)": "vinext",
}
OTHER_COLORS = [
    INK,
    MUTED,
    (138, 136, 130),
    (112, 110, 105),
    (90, 88, 84),
]

INTRO_END = 2.0
RACE_END = 14.2
TOTAL = 16.0
RACE_START = 0.55

LANE_TOP = 230
LANE_BOTTOM = 958
WALL_LEFT = 140
WALL_RIGHT = 1780

LANE_H = 240
TRACK_DY = 139
BALL_R = 28
BALL_MIN_X = 172
BALL_MAX_X = 1748
TRACK_LEN = BALL_MAX_X - BALL_MIN_X


def format_int(v: float) -> str:
    return f"{int(round(v)):,}"


def load_data(results_path: Path):
    global LANE_H, TRACK_DY, BALL_R, BALL_MIN_X, BALL_MAX_X, TRACK_LEN
    payload = json.loads(results_path.read_text())
    table = {}
    for r in payload["results"]:
        table[(r["target"], r["endpoint"])] = r["median"]
    errors = sum(t["errors"] for r in payload["results"] for t in r["trials"])
    if errors != 0:
        raise SystemExit(f"benchmark had {errors} request errors; refusing to render")
    entries = [(target, median["rps"]) for (target, endpoint), median in table.items() if endpoint == "/api/health"]
    if not entries:
        raise SystemExit("results.json has no /api/health rows")
    entries.sort(key=lambda item: -item[1])
    lanes = []
    other_idx = 0
    for target, rps in entries:
        if target == "final (wasm)":
            color = DROP
        else:
            color = OTHER_COLORS[min(other_idx, len(OTHER_COLORS) - 1)]
            other_idx += 1
        lanes.append({"name": DISPLAY.get(target, target), "rps": rps, "color": color})

    n = len(lanes)
    LANE_H = min(240, (LANE_BOTTOM - LANE_TOP) // max(1, n))
    BALL_R = 28 if n <= 3 else (22 if n <= 5 else 17)
    TRACK_DY = int(LANE_H * 0.58)
    BALL_MIN_X = WALL_LEFT + BALL_R + 4
    BALL_MAX_X = WALL_RIGHT - BALL_R - 4
    TRACK_LEN = BALL_MAX_X - BALL_MIN_X
    return lanes, payload


def ball_state(distance: float):
    if distance <= 0.0:
        return BALL_MIN_X, 1, 0
    laps = int(distance // TRACK_LEN)
    frac = (distance - laps * TRACK_LEN) / TRACK_LEN
    if laps % 2 == 0:
        return BALL_MIN_X + frac * TRACK_LEN, 1, laps
    return BALL_MAX_X - frac * TRACK_LEN, -1, laps


def draw_intro(scene, d, local, lanes):
    drop_p = vc.ease_out(local / 0.6)
    vc.paste_drop(scene, W / 2, 250 + 70 * (1.0 - drop_p), 140)
    p = vc.ease_out((local - 0.3) / 0.45)
    text(d, (W / 2, 480 + 18 * (1 - p)), "balls comparison", mix(BG, INK, p), "mm")
    p2 = vc.ease_out((local - 0.55) / 0.45)
    text(d, (W / 2, 560 + 18 * (1 - p2)), "GET /api/health · ball speed = requests/sec", mix(BG, MUTED, p2), "mm")


def draw_race(scene, d, local, lanes, payload):
    accent_p = vc.ease_out(local / 0.4)
    d.rectangle([120, 101, 133, 114], fill=mix(BG, DROP, accent_p))
    text(d, (156, 88), "balls comparison · GET /api/health", mix(BG, INK, accent_p))
    text(d, (120, 152), "ball speed = measured requests/sec", mix(BG, MUTED, vc.ease_out((local - 0.1) / 0.4)))
    text(d, (1800, 152), "final · next.js · vinext", mix(BG, MUTED, vc.ease_out((local - 0.1) / 0.4)), "ra")

    max_rps = max(lane["rps"] for lane in lanes)
    speed_per_rps = TRACK_LEN / (0.95 * max_rps)
    race_t = local - RACE_START

    for i, lane in enumerate(lanes):
        p = vc.ease_out((local - 0.05 - i * 0.09) / 0.4)
        if p <= 0.0:
            continue
        dx = -36 * (1.0 - p)
        top = LANE_TOP + i * LANE_H
        track_y = top + TRACK_DY
        text(d, (120 + dx, top), lane["name"], lane["color"])
        distance = max(0.0, race_t) * lane["rps"] * speed_per_rps
        x, direction, bounces = ball_state(distance)
        speed = lane["rps"] * speed_per_rps
        since_bounce = (distance % TRACK_LEN) / speed if distance > 0 else 99.0
        value = f"{format_int(lane['rps'])} req/s · {bounces} bounces"
        text(d, (1800 + dx, top), value, mix(BG, INK, p), "ra")

        d.line([WALL_LEFT, track_y, WALL_RIGHT, track_y], fill=mix(BG, TRACK, p), width=2)
        flashing = since_bounce < 0.14
        flash_left = flashing and bounces % 2 == 0
        flash_right = flashing and bounces % 2 == 1
        wall_half = BALL_R + 12
        d.line(
            [WALL_LEFT, track_y - wall_half, WALL_LEFT, track_y + wall_half],
            fill=lane["color"] if flash_left else mix(BG, HAIRLINE, p),
            width=6 if flash_left else 2,
        )
        d.line(
            [WALL_RIGHT, track_y - wall_half, WALL_RIGHT, track_y + wall_half],
            fill=lane["color"] if flash_right else mix(BG, HAIRLINE, p),
            width=6 if flash_right else 2,
        )

        if p < 1.0:
            continue
        trail_step = max(14, int(BALL_R * 0.8))
        for k in (3, 2, 1):
            back_dist = distance - direction * k * trail_step
            if back_dist <= 0:
                continue
            tx, _, _ = ball_state(back_dist)
            r = BALL_R - k * max(3, BALL_R // 5)
            col = mix(BG, lane["color"], 0.45 - k * 0.11)
            d.ellipse([tx - r, track_y - r, tx + r, track_y + r], fill=col)
        d.ellipse([x - BALL_R, track_y - BALL_R, x + BALL_R, track_y + BALL_R], fill=lane["color"])

    config = payload.get("config", {})
    footer = (
        f"{config.get('totalConnections', '')} connections · {config.get('durationSec', '')} s · "
        f"median of {config.get('trials', '')} runs · 0 errors"
    )
    text(d, (120, 1002), footer, mix(BG, MUTED, vc.ease_out((local - 0.4) / 0.4)))


def draw_outro(scene, d, local, lanes):
    drop_p = vc.ease_out(local / 0.6)
    vc.paste_drop(scene, W / 2, 330 + 50 * (1.0 - drop_p), 130)
    p = vc.ease_out((local - 0.2) / 0.45)
    text(d, (W / 2, 520 + 18 * (1 - p)), "final", mix(BG, INK, p), "mm")
    p2 = vc.ease_out((local - 0.4) / 0.45)
    text(d, (W / 2, 598 + 18 * (1 - p2)), "github.com/antinuous/final", mix(BG, DROP, p2), "mm")


def render_frame(index: int, bg: Image.Image, lanes, payload) -> Image.Image:
    t = index / FPS
    scene = bg.copy()
    d = ImageDraw.Draw(scene)
    if t < INTRO_END:
        draw_intro(scene, d, t, lanes)
        alpha = min(vc.ease_out(t / 0.35), vc.clamp01((INTRO_END - t) / 0.2))
        return Image.blend(bg, scene, alpha)
    if t < RACE_END:
        local = t - INTRO_END
        draw_race(scene, d, local, lanes, payload)
        alpha = vc.clamp01((RACE_END - t) / 0.25)
        return Image.blend(bg, scene, alpha)
    local = t - RACE_END
    draw_outro(scene, d, local, lanes)
    total_end = TOTAL - RACE_END
    alpha = min(vc.ease_out(local / 0.3), vc.clamp01((total_end - local) / 0.25))
    return Image.blend(bg, scene, alpha)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--results", default=str(vc.ROOT / "bench" / "results.json"))
    parser.add_argument("--output", default=str(vc.ROOT / "bench" / "balls.mp4"))
    parser.add_argument("--poster", default=str(vc.ROOT / "bench" / "balls-poster.png"))
    parser.add_argument("--still", type=float, default=None)
    parser.add_argument("--still-out", default=None)
    args = parser.parse_args()

    lanes, payload = load_data(Path(args.results))
    bg = Image.new("RGB", (W, H), BG)

    if args.still is not None:
        frame = render_frame(int(round(args.still * FPS)), bg, lanes, payload)
        out = Path(args.still_out or (vc.ROOT / "bench" / "balls-still.png"))
        frame.save(out)
        print(f"still t={args.still}s -> {out}")
        return

    total = int(round(TOTAL * FPS))
    frames_dir = Path(tempfile.mkdtemp(prefix="final-balls-"))
    try:
        for i in range(total):
            render_frame(i, bg, lanes, payload).save(frames_dir / f"{i:05d}.png")
            if i % 120 == 0:
                print(f"frame {i}/{total}", flush=True)
        vc.encode_video(frames_dir, args.output, args.poster, int(round(10.0 * FPS)))
        print(f"video -> {args.output}")
        print(f"poster -> {args.poster}")
    finally:
        import shutil
        shutil.rmtree(frames_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
