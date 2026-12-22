"""Draw the Northstar Momentum avatar: a four-point star over a rising line.

Pure standard library. Writes a 512x512 PNG with zlib-compressed scanlines,
so the profile picture is reproducible from the repository alone.
"""
import math
import struct
import zlib

SIZE = 512
BG = (10, 18, 38)        # deep navy
STAR = (250, 204, 92)    # warm gold
LINE = (94, 234, 212)    # teal


def inside_star(x, y):
    # Four-point star: radius shrinks sharply away from the axes.
    dx = (x - SIZE / 2) / (SIZE / 2)
    dy = (y - SIZE / 2 + 40) / (SIZE / 2)
    r = math.hypot(dx, dy)
    angle = math.atan2(dy, dx)
    edge = 0.62 * (0.22 + 0.78 * abs(math.cos(2 * angle)) ** 3)
    return r < edge


def near_line(x, y):
    # A rising momentum line across the lower third, with a soft glow.
    t = x / SIZE
    curve = SIZE * (0.86 - 0.30 * t - 0.05 * math.sin(t * 9.0))
    return abs(y - curve) < 7


def main():
    rows = []
    for y in range(SIZE):
        row = bytearray([0])  # PNG filter type 0 for this scanline
        for x in range(SIZE):
            if inside_star(x, y):
                row += bytes(STAR)
            elif near_line(x, y):
                row += bytes(LINE)
            else:
                # Gentle vertical gradient so the disc does not look flat.
                shade = int(14 * y / SIZE)
                row += bytes((BG[0], BG[1] + shade // 2, BG[2] + shade))
        rows.append(bytes(row))
    raw = b"".join(rows)

    def chunk(kind, data):
        return (struct.pack(">I", len(data)) + kind + data
                + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF))

    png = (b"\x89PNG\r\n\x1a\n"
           + chunk(b"IHDR", struct.pack(">IIBBBBB", SIZE, SIZE, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(raw, 9))
           + chunk(b"IEND", b""))
    with open("avatar.png", "wb") as fh:
        fh.write(png)
    print(f"avatar.png {len(png)} bytes")


if __name__ == "__main__":
    main()
