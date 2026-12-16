#!/usr/bin/env python3
# Generates the PiScope PWA icons (charcoal tile, blue progress ring, lens dot) with PIL.
# Re-run after changing the art: python3 tools/make_icons.py
import os

from PIL import Image, ImageDraw

CHARCOAL = (43, 43, 43, 255)
BLUE = (53, 150, 219, 255)
TRACK = (255, 255, 255, 55)

OUT = os.path.join(os.path.dirname(__file__), "..", "app", "static", "icons")


def draw_icon(size, maskable=False):
    s = size * 4
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    if maskable:
        d.rectangle([0, 0, s, s], fill=CHARCOAL)
    else:
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=CHARCOAL)

    inset = s * (0.31 if maskable else 0.25)
    box = [inset, inset, s - inset, s - inset]
    stroke = int(s * 0.075)
    d.ellipse(box, outline=TRACK, width=stroke)
    d.arc(box, start=-90, end=200, fill=BLUE, width=stroke)

    cx, cy = s / 2, s / 2
    lens = s * 0.085
    d.ellipse([cx - lens, cy - lens, cx + lens, cy + lens], fill=BLUE)

    return img.resize((size, size), Image.LANCZOS)


def save(img, name):
    path = os.path.join(OUT, name)
    img.save(path)
    print("wrote", os.path.relpath(path), img.size, img.mode)


def main():
    os.makedirs(OUT, exist_ok=True)
    save(draw_icon(192), "icon-192.png")
    save(draw_icon(512), "icon-512.png")
    save(draw_icon(512, maskable=True), "icon-maskable-512.png")
    save(draw_icon(180, maskable=True).convert("RGB"), "apple-touch-icon.png")
    save(draw_icon(32), "favicon.png")


if __name__ == "__main__":
    main()
