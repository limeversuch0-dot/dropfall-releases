#!/usr/bin/env python3
"""Generates the Dropfall app icons (original artwork, no third-party assets)."""
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "assets", "icons")
os.makedirs(OUT, exist_ok=True)


def write_png(path, w, h, rows):
    raw = b"".join(b"\x00" + bytes(row) for row in rows)
    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)


def in_letter(u, v):
    # Blocky "DF" monogram.
    if 0.19 <= u <= 0.285 and 0.27 <= v <= 0.73:
        return True  # D stem
    if 0.19 <= u <= 0.50 and 0.27 <= v <= 0.365:
        return True  # D top
    if 0.19 <= u <= 0.50 and 0.635 <= v <= 0.73:
        return True  # D bottom
    if 0.435 <= u <= 0.52 and 0.34 <= v <= 0.66:
        return True  # D right
    if 0.57 <= u <= 0.665 and 0.27 <= v <= 0.73:
        return True  # F stem
    if 0.57 <= u <= 0.85 and 0.27 <= v <= 0.365:
        return True  # F top
    if 0.57 <= u <= 0.79 and 0.475 <= v <= 0.565:
        return True  # F middle
    return False


def mix(a, b, t):
    return a + (b - a) * t


def make_icon(size):
    rows = []
    for y in range(size):
        row = bytearray()
        v = (y + 0.5) / size
        for x in range(size):
            u = (x + 0.5) / size
            t = max(0.0, min(1.0, u * 0.42 + v * 0.78 - 0.06))
            # Orange -> amber diagonal gradient.
            r = mix(255, 255, t)
            g = mix(186, 110, t)
            b = mix(80, 30, t)
            # Soft top-left highlight and bottom-right vignette.
            hl = max(0.0, 1.0 - ((u - 0.22) ** 2 + (v - 0.16) ** 2) / 0.24)
            r = mix(r, 255, 0.22 * hl)
            g = mix(g, 236, 0.22 * hl)
            b = mix(b, 190, 0.22 * hl)
            d = ((u - 0.82) ** 2 + (v - 0.86) ** 2) / 0.2
            dark = max(0.0, min(1.0, d))
            r = mix(r, 190, 0.28 * dark)
            g = mix(g, 70, 0.28 * dark)
            b = mix(b, 14, 0.28 * dark)
            # Letter shadow then letters.
            if in_letter(u - 0.022, v - 0.026):
                r, g, b = mix(r, 120, 0.38), mix(g, 44, 0.38), mix(b, 10, 0.38)
            if in_letter(u, v):
                r, g, b = 22, 16, 42
            row += bytes((int(max(0, min(255, r))), int(max(0, min(255, g))), int(max(0, min(255, b))), 255))
        rows.append(row)
    return rows


for size, name in ((192, "icon-192.png"), (512, "icon-512.png")):
    write_png(os.path.join(OUT, name), size, size, make_icon(size))
    print("wrote", os.path.join(OUT, name))

svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffba50"/><stop offset="1" stop-color="#ff6e1e"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="96" fill="url(#g)"/>
  <g fill="#16102a" font-family="Arial Black, Arial, sans-serif" font-weight="900" font-size="250" letter-spacing="-12">
    <text x="92" y="356">DF</text>
  </g>
</svg>
"""
with open(os.path.join(OUT, "icon.svg"), "w") as f:
    f.write(svg)
print("wrote", os.path.join(OUT, "icon.svg"))
