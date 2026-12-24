"""Shared drawing helpers for the benchmark videos: one font, one size, one palette."""
from __future__ import annotations

import math
import shutil
import subprocess
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
FONT_PATH = ROOT / "assets" / "fonts" / "OpenMono-Regular.ttf"

W, H, FPS = 1920, 1080, 30
FONT_SIZE = 36

BG = (10, 10, 10)
TILE = (14, 14, 14)
INK = (237, 236, 231)
MUTED = (169, 167, 161)
DROP = (220, 31, 58)
HAIRLINE = (44, 42, 40)
TRACK = (22, 22, 22)

FONT = ImageFont.truetype(str(FONT_PATH), FONT_SIZE)


def clamp01(x: float) -> float:
    return max(0.0, min(1.0, x))


def ease_out(x: float) -> float:
    x = clamp01(x)
    return 1.0 - (1.0 - x) ** 3


def ease_out_back(x: float) -> float:
    x = clamp01(x)
    c1 = 1.15
    c3 = c1 + 1.0
    return 1.0 + c3 * (x - 1.0) ** 3 + c1 * (x - 1.0) ** 2


def mix(a, b, t: float):
    t = clamp01(t)
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def dim(color, amount: float):
    return mix(color, BG, amount)


def text(draw, xy, s: str, fill=INK, anchor: str = "la") -> None:
    draw.text(xy, s, font=FONT, fill=fill, anchor=anchor)


_drop_cache: dict[int, Image.Image] = {}


def drop_image(size: int) -> Image.Image:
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
    _drop_cache[size] = img
    return img


def paste_drop(scene: Image.Image, cx: float, cy: float, size: int) -> None:
    img = drop_image(size)
    scene.paste(img, (int(cx - img.width / 2), int(cy - img.height / 2)), img)


def encode_video(frames_dir: Path, output: str, poster: str, poster_index: int) -> None:
    shutil.copyfile(frames_dir / f"{poster_index:05d}.png", poster)
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise SystemExit("ffmpeg not found on PATH")
    subprocess.run(
        [
            ffmpeg, "-y", "-loglevel", "error", "-framerate", str(FPS),
            "-i", str(frames_dir / "%05d.png"), "-c:v", "libx264",
            "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", output,
        ],
        check=True,
    )
