"""Render the ernie Hoshi diamond icon PNGs (32/48/96/128) matching icons/ernie.svg."""

import os
from PIL import Image, ImageDraw

OUT_DIR = "icons"
os.makedirs(OUT_DIR, exist_ok=True)

TILE_FILL = (0x1A, 0x23, 0x36, 255)
MARK_FILL = (0xFF, 0xFF, 0xFF, 255)
BG = (0, 0, 0, 0)


def make_icon(size: int, out_path: str) -> None:
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), BG)
    draw = ImageDraw.Draw(img)

    radius = round(s * (6.0 / 32.0))
    draw.rounded_rectangle([0, 0, s - 1, s - 1], radius=radius, fill=TILE_FILL)

    # Hoshi filled diamond: points="16,5 24,16 16,27 8,16" on 32x32 viewBox
    diamond = [
        (s * (16.0 / 32.0), s * (5.0 / 32.0)),
        (s * (24.0 / 32.0), s * (16.0 / 32.0)),
        (s * (16.0 / 32.0), s * (27.0 / 32.0)),
        (s * (8.0 / 32.0), s * (16.0 / 32.0)),
    ]
    draw.polygon(diamond, fill=MARK_FILL)

    final = img.resize((size, size), resample=Image.Resampling.LANCZOS)
    final.save(out_path)


for size in (32, 48, 96, 128):
    make_icon(size, os.path.join(OUT_DIR, f"icon-{size}.png"))

print("Wrote ernie Hoshi icons:", ", ".join(sorted(os.listdir(OUT_DIR))))
