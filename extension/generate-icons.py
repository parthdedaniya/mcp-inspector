#!/usr/bin/env python3
"""Generate extension icons from the Signal logo mark.

Heartbeat polyline (SVG path M3 16h6l3-8 4 16 3-8h10 in a 32x32
viewBox, stroke #3dffa0 width 2.4) on a rounded #0a0d0a tile.
Drawn supersampled with PIL, then downscaled to 16/32/48/128.

Run: python3 extension/generate-icons.py
"""
import os
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "icons")
os.makedirs(OUT, exist_ok=True)

SS = 1024  # supersample canvas
SCALE = SS / 32
BG = (10, 13, 10, 255)        # #0a0d0a
FG = (61, 255, 160, 255)      # #3dffa0
# Polyline points from the SVG path, in viewBox units.
POINTS = [(3, 16), (9, 16), (12, 8), (16, 24), (19, 16), (29, 16)]
STROKE = 2.4 * SCALE
RADIUS = 7 * SCALE

img = Image.new("RGBA", (SS, SS), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)
draw.rounded_rectangle([0, 0, SS - 1, SS - 1], radius=RADIUS, fill=BG)
pts = [(x * SCALE, y * SCALE) for x, y in POINTS]
draw.line(pts, fill=FG, width=round(STROKE), joint="curve")
# Round caps/joins to match stroke-linecap/linejoin="round".
r = STROKE / 2
for x, y in pts:
    draw.ellipse([x - r, y - r, x + r, y + r], fill=FG)

for size in (16, 32, 48, 128):
    icon = img.resize((size, size), Image.LANCZOS)
    path = os.path.join(OUT, f"icon-{size}.png")
    icon.save(path)
    print(path, icon.size)
