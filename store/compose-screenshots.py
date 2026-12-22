#!/usr/bin/env python3
"""Compose the 1280x800 Chrome Web Store side-panel screenshot.

Pastes the raw 420x800 side-panel capture (store/raw-sidepanel.png,
produced by tests/extension-e2e.mjs) onto a Signal-theme canvas with
title copy. The full-page store screenshot is captured directly at
1280x800 by the e2e and needs no composition.

Run: python3 store/compose-screenshots.py
"""
import os
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
W, H = 1280, 800
BG = (10, 13, 10)
FG = (232, 245, 238)
MUTED = (150, 170, 158)
SIGNAL = (61, 255, 160)
BORDER = (38, 54, 44)

FONT_DIR = "/usr/share/fonts/truetype/dejavu"
bold = lambda size: ImageFont.truetype(os.path.join(FONT_DIR, "DejaVuSans-Bold.ttf"), size)
regular = lambda size: ImageFont.truetype(os.path.join(FONT_DIR, "DejaVuSans.ttf"), size)

canvas = Image.new("RGB", (W, H), BG)
draw = ImageDraw.Draw(canvas)

# Side panel capture on the right, full height.
panel = Image.open(os.path.join(HERE, "raw-sidepanel.png")).convert("RGB")
assert panel.size == (420, 800), panel.size
canvas.paste(panel, (W - 420, 0))
draw.line([(W - 421, 0), (W - 421, H)], fill=BORDER, width=2)

# Icon + title block on the left.
icon = Image.open(os.path.join(ROOT, "extension", "icons", "icon-128.png")).convert("RGBA")
icon = icon.resize((96, 96), Image.LANCZOS)
canvas.paste(icon, (72, 120), icon)

x = 72
draw.text((x, 248), "MCP Inspector", font=bold(56), fill=FG)
draw.text((x, 322), "Postman for MCP servers —", font=regular(30), fill=MUTED)
draw.text((x, 362), "in Chrome's side panel.", font=regular(30), fill=MUTED)

bullets = [
    "Connect directly — no proxy, no CORS",
    "Localhost servers just work",
    "Tools, resources, prompts with schema forms",
    "OAuth sign-in, JSON-RPC log, history",
]
y = 456
for line in bullets:
    draw.ellipse([x + 2, y + 11, x + 12, y + 21], fill=SIGNAL)
    draw.text((x + 28, y), line, font=regular(24), fill=FG)
    y += 46

out = os.path.join(HERE, "screenshot-sidepanel-1280x800.png")
canvas.save(out)
print(out, canvas.size)
