#!/usr/bin/env python3
"""Generate extension icons (PNG) without external dependencies.

Draws a rounded square with a white "flashcard" (rounded rect) and a plus
sign, hinting at "add card". Uses 4x supersampling for smooth edges.
"""
import struct
import zlib
from pathlib import Path

ICONS_DIR = Path(__file__).resolve().parent.parent / "icons"


def draw(size: int) -> bytes:
    ss = 4  # supersampling factor
    w = h = size * ss
    px = bytearray(w * h * 4)

    bg = (13, 92, 176)   # brand blue
    card = (255, 255, 255)
    accent = (255, 214, 90)  # amber line on the card

    def put(x, y, r, g, b, a=255):
        if 0 <= x < w and 0 <= y < h:
            i = (y * w + x) * 4
            # alpha blending
            if px[i + 3] == 0:
                px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a
            else:
                sa = a / 255
                da = px[i + 3] / 255
                oa = sa + da * (1 - sa)
                if oa > 0:
                    for c, v in ((0, r), (1, g), (2, b)):
                        px[i + c] = int((v * sa + px[i + c] * da * (1 - sa)) / oa)
                px[i + 3] = int(oa * 255)

    def in_rounded_rect(x, y, x0, y0, x1, y1, rad):
        if x < x0 or x > x1 or y < y0 or y > y1:
            return False
        cx = min(max(x, x0 + rad), x1 - rad)
        cy = min(max(y, y0 + rad), y1 - rad)
        return (x - cx) ** 2 + (y - cy) ** 2 <= rad * rad

    m = int(w * 0.04)  # outer margin
    rad = int(w * 0.22)

    # Card geometry (inner white flashcard, slightly rotated look via offset)
    cx0, cy0 = int(w * 0.20), int(h * 0.22)
    cx1, cy1 = int(w * 0.80), int(h * 0.78)
    crad = int(w * 0.10)

    # Plus sign geometry (bottom-right corner badge)
    pr = int(w * 0.17)              # plus arm half-thickness
    pcr = int(w * 0.05)             # plus center
    pcx, pcy = int(w * 0.80), int(h * 0.78)

    def in_plus(x, y):
        return (pcx - pr <= x <= pcx + pr and pcy - pr * 2.2 <= y <= pcy + pr * 2.2) or \
               (pcx - pr * 2.2 <= x <= pcx + pr * 2.2 and pcy - pr <= y <= pcy + pr)

    card_line1_y = int(h * 0.36)
    card_line2_y = int(h * 0.48)

    for y in range(h):
        for x in range(w):
            if in_rounded_rect(x, y, m, m, w - m, h - m, rad):
                if in_rounded_rect(x, y, cx0, cy0, cx1, cy1, crad):
                    # on the card: amber text lines, then the plus over it
                    if in_plus(x, y):
                        put(x, y, *bg)
                    elif card_line1_y - 2 <= y <= card_line1_y + 2 or \
                         card_line2_y - 2 <= y <= card_line2_y + 2:
                        if cx0 + int(w * 0.08) <= x <= cx1 - int(w * 0.30):
                            put(x, y, *accent)
                        else:
                            put(x, y, *card)
                    else:
                        put(x, y, *card)
                else:
                    put(x, y, *bg)

    # downsample
    out = bytearray(size * size * 4)
    for y in range(size):
        for x in range(size):
            r = g = b = a = 0
            n = ss * ss
            for sy in range(ss):
                for sx in range(ss):
                    i = ((y * ss + sy) * w + (x * ss + sx)) * 4
                    r += px[i]; g += px[i + 1]; b += px[i + 2]; a += px[i + 3]
            o = (y * size + x) * 4
            out[o] = r // n; out[o + 1] = g // n; out[o + 2] = b // n; out[o + 3] = a // n
    return bytes(out)


def png(width: int, height: int, rgba: bytes) -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    raw = b"".join(b"\x00" + rgba[y * width * 4:(y + 1) * width * 4] for y in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) +
            chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def main():
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    for size in (16, 32, 48, 128):
        data = png(size, size, draw(size))
        (ICONS_DIR / f"icon{size}.png").write_bytes(data)
        print(f"wrote icons/icon{size}.png ({len(data)} bytes)")


if __name__ == "__main__":
    main()
