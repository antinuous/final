#!/usr/bin/env python3
"""Render the blood-web brand assets from the Blood site palette and OpenMono.

Palette (blood-lang.org): background #0a0a0a, tile #0e0e0e, drop #dc1f3a,
ink #edece7, muted #a9a7a1, accent #ff4057. Type: OpenMono Regular (SIL OFL 1.1,
see assets/fonts/OFL.txt). Run from anywhere: python3 scripts/render-assets.py
"""
from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
FONT = ASSETS / "fonts" / "OpenMono-Regular.ttf"

BG = (10, 10, 10)
TILE = (14, 14, 14)
DROP = (220, 31, 58)
INK = (237, 236, 231)
MUTED = (169, 167, 161)

DROP_PATH = (
    "M 494.75 307.37 A 20.0 20.0 0 0 1 529.25 307.37 L 648.24 509.99 "
    "A 158.0 158.0 0 1 1 375.76 509.99 Z"
)


def font(size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONT), size)


def drop_mask(size: int, pad: int) -> Image.Image:
    """Teardrop mask matching the Blood site favicon mark."""
    scale = 4
    s = size * scale
    p = pad * scale
    w = s + 2 * p
    mask = Image.new("L", (w, w), 0)
    d = ImageDraw.Draw(mask)
    r = s * 0.305
    cx = w / 2
    cy = p + s * 0.60
    apex_y = p + s * 0.12
    height = cy - apex_y
    beta = math.acos(min(1.0, r / height))
    tr = (cx + r * math.sin(beta), cy - r * math.cos(beta))
    tl = (cx - r * math.sin(beta), cy - r * math.cos(beta))
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=255)
    d.polygon([(cx, apex_y), tr, tl], fill=255)
    return mask.resize((size + 2 * pad, size + 2 * pad), Image.LANCZOS)


def drop_rgba(size: int, color: tuple[int, int, int] = DROP) -> Image.Image:
    pad = max(2, size // 12)
    mask = drop_mask(size, pad)
    img = Image.new("RGBA", mask.size, color + (0,))
    img.putalpha(mask)
    return img


def rounded_tile(size: int, radius_ratio: float = 0.22) -> Image.Image:
    scale = 4
    s = size * scale
    tile = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(tile)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * radius_ratio), fill=TILE + (255,))
    return tile.resize((size, size), Image.LANCZOS)


def icon_png(size: int) -> Image.Image:
    tile = rounded_tile(size)
    drop = drop_rgba(int(size * 0.66))
    x = (size - drop.width) // 2
    y = (size - drop.height) // 2
    tile.alpha_composite(drop, (x, y))
    return tile


def write_svg(name: str, body: str, w: int, h: int) -> None:
    (ASSETS / name).write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">{body}</svg>\n'
    )


def svg_icon() -> None:
    write_svg(
        "favicon.svg",
        '<rect width="1024" height="1024" rx="224" fill="#0e0e0e"/>'
        '<g transform="translate(512 488) scale(1.5) translate(-512 -513)">'
        f'<path d="{DROP_PATH}" fill="#dc1f3a"/></g>',
        1024,
        1024,
    )
    write_svg(
        "blood-drop.svg",
        '<g transform="translate(512 488) scale(1.5) translate(-512 -513)">'
        f'<path d="{DROP_PATH}" fill="#dc1f3a"/></g>',
        1024,
        1024,
    )


def svg_badge(name: str, label: str, value: str, value_fill: str = "#dc1f3a", value_ink: str = "#0a0a0a") -> None:
    lw = 7 * len(label) + 18
    vw = 7 * len(value) + 18
    w = lw + vw
    body = (
        f'<rect width="{w}" height="28" rx="5" fill="#0e0e0e"/>'
        f'<path d="M0 5a5 5 0 0 1 5-5h{lw - 5}v28H5a5 5 0 0 1-5-5z" fill="#0e0e0e"/>'
        f'<path d="M{lw} 0h{vw - 5}a5 5 0 0 1 5 5v18a5 5 0 0 1-5 5h-{vw - 5}z" fill="{value_fill}"/>'
        f'<g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="12" font-weight="600">'
        f'<text x="{lw // 2}" y="18.5" text-anchor="middle" fill="#a9a7a1">{label}</text>'
        f'<text x="{lw + vw // 2}" y="18.5" text-anchor="middle" fill="{value_ink}">{value}</text></g>'
    )
    write_svg(name, body, w, 28)


def svg_badges() -> None:
    svg_badge("badge-blood.svg", "Blood", "0.0.22", "#dc1f3a")
    svg_badge("badge-wasm.svg", "target", "wasm32", "#2c2a28", "#edece7")
    svg_badge("badge-nextjs.svg", "Next.js", "16", "#edece7", "#0a0a0a")
    svg_badge("badge-abi.svg", "ABI", "v1", "#2c2a28", "#edece7")
    svg_badge("badge-deps.svg", "runtime deps", "0", "#dc1f3a")
    # GitHub link badge: the GitHub icon is a blood drop.
    w, h = 156, 28
    body = (
        f'<rect width="{w}" height="{h}" rx="5" fill="#0e0e0e"/>'
        f'<rect x="0.5" y="0.5" width="{w - 1}" height="{h - 1}" rx="4.5" fill="none" stroke="#2c2a28"/>'
        '<g transform="translate(6 3) scale(0.0215)">'
        f'<path d="{DROP_PATH}" fill="#dc1f3a"/></g>'
        '<text x="34" y="18.5" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" '
        'font-size="12" font-weight="600" fill="#edece7">GitHub</text>'
        f'<text x="{w - 10}" y="18.5" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" '
        'font-size="12" fill="#a9a7a1">\u2192</text>'
    )
    write_svg("github.svg", body, w, h)


def banner() -> None:
    w, h = 1600, 420
    img = Image.new("RGBA", (w, h), BG + (255,))
    d = ImageDraw.Draw(img)
    icon = icon_png(168)
    img.alpha_composite(icon, (96, (h - icon.height) // 2))
    f_title = font(76)
    f_sub = font(26)
    f_meta = font(20)
    x = 312
    d.text((x, 124), "blood-web", font=f_title, fill=INK)
    d.text((x, 228), "a WASM web framework written in Blood", font=f_sub, fill=MUTED)
    d.text((x, 268), "callable from JavaScript  \u00b7  Next.js compatible", font=f_sub, fill=INK)
    d.rectangle([x, 322, x + 64, 326], fill=DROP)
    d.text((x + 84, 314), "blood-lang.org  \u00b7  wasm32  \u00b7  zero runtime dependencies", font=f_meta, fill=MUTED)
    img.convert("RGB").save(ASSETS / "banner.png")

    svg = (
        f'<rect width="{w}" height="{h}" fill="#0a0a0a"/>'
        '<g transform="translate(96 126)"><rect width="168" height="168" rx="37" fill="#0e0e0e"/>'
        f'<g transform="translate(27 27) scale(0.114)"><path d="{DROP_PATH}" fill="#dc1f3a"/></g></g>'
        '<g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace">'
        f'<text x="312" y="196" font-size="76" fill="#edece7">blood-web</text>'
        f'<text x="312" y="254" font-size="26" fill="#a9a7a1">a WASM web framework written in Blood</text>'
        f'<text x="312" y="292" font-size="26" fill="#edece7">callable from JavaScript  \u00b7  Next.js compatible</text>'
        '<rect x="312" y="322" width="64" height="4" fill="#dc1f3a"/>'
        f'<text x="396" y="332" font-size="20" fill="#a9a7a1">blood-lang.org  \u00b7  wasm32  \u00b7  zero runtime dependencies</text>'
        "</g>"
    )
    write_svg("banner.svg", svg, w, h)


def social_preview() -> None:
    w, h = 1280, 640
    img = Image.new("RGBA", (w, h), BG + (255,))
    d = ImageDraw.Draw(img)
    icon = icon_png(176)
    img.alpha_composite(icon, (96, 104))
    d.text((96, 318), "blood-web", font=font(96), fill=INK)
    d.rectangle([96, 446, 168, 451], fill=DROP)
    d.text((190, 432), "a WASM web framework in Blood", font=font(32), fill=MUTED)
    d.text((96, 500), "JavaScript  \u00b7  Next.js 16  \u00b7  zero runtime deps", font=font(28), fill=INK)
    d.text((96, 566), "github.com/ricardonunez-io/final", font=font(22), fill=DROP)
    img.convert("RGB").save(ASSETS / "social-preview.png")


def main() -> None:
    ASSETS.mkdir(parents=True, exist_ok=True)
    svg_icon()
    svg_badges()
    banner()
    social_preview()
    icon_png(512).convert("RGB").save(ASSETS / "icon-512.png")
    icon_png(180).convert("RGB").save(ASSETS / "apple-touch-icon.png")
    icon_png(32).convert("RGB").save(ASSETS / "favicon-32.png")
    print("assets rendered:", sorted(p.name for p in ASSETS.iterdir() if p.is_file()))


if __name__ == "__main__":
    main()
