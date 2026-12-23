#!/usr/bin/env python3
"""Draws the app icon: a heartbeat trace that ends in a status dot.

    python3 scripts/make-icon.py     # needs Pillow; rewrites the three PNGs

Writes the light, dark and tinted variants iOS picks from into the asset catalog.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

SIZE = 1024
SCALE = 2  # drawn larger, then reduced, for smooth edges
OUT = Path(__file__).resolve().parent.parent / "app/ios/NitroUI/Assets.xcassets/AppIcon.appiconset"

# The trace, in icon coordinates. The last point is the centre of the dot.
TRACE = [(150, 560), (330, 560), (400, 440), (490, 760), (600, 270), (680, 560), (800, 560)]
WIDTH = 58
DOT = 62


def scaled(points):
    return [(x * SCALE, y * SCALE) for x, y in points]


def background(top, bottom):
    column = Image.new("RGB", (1, SIZE * SCALE))
    height = SIZE * SCALE
    for y in range(height):
        t = y / (height - 1)
        column.putpixel((0, y), tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)))
    return column.resize((height, height))


def trace_mask():
    mask = Image.new("L", (SIZE * SCALE,) * 2, 0)
    draw = ImageDraw.Draw(mask)
    points = scaled(TRACE)
    draw.line(points, fill=255, width=WIDTH * SCALE)
    radius = WIDTH * SCALE / 2
    for x, y in points:  # round joins and ends
        draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=255)
    return mask


def dot_mask(radius):
    mask = Image.new("L", (SIZE * SCALE,) * 2, 0)
    x, y = scaled(TRACE)[-1]
    r = radius * SCALE
    ImageDraw.Draw(mask).ellipse((x - r, y - r, x + r, y + r), fill=255)
    return mask


def icon(top, bottom, line, dot, glow):
    image = background(top, bottom)
    if glow:
        halo = trace_mask().filter(ImageFilter.GaussianBlur(34 * SCALE)).point(lambda v: int(v * 0.45))
        image.paste(Image.new("RGB", image.size, dot), mask=halo)
    image.paste(Image.new("RGB", image.size, line), mask=trace_mask())
    # A gap in the background colour separates the dot from the line.
    image.paste(background(top, bottom), mask=dot_mask(DOT + 26))
    image.paste(Image.new("RGB", image.size, dot), mask=dot_mask(DOT))
    return image.resize((SIZE, SIZE), Image.LANCZOS)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    icon((24, 74, 92), (8, 28, 44), (240, 250, 248), (70, 224, 140), True).save(OUT / "icon-light.png")
    icon((14, 20, 26), (3, 5, 8), (214, 232, 230), (52, 199, 120), True).save(OUT / "icon-dark.png")
    icon((22, 22, 22), (0, 0, 0), (235, 235, 235), (170, 170, 170), False).convert("L").save(OUT / "icon-tinted.png")


if __name__ == "__main__":
    main()
