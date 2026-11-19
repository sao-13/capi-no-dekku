"""Build the PWA icons from public/favicon.svg (pure stdlib).

Usage: python -I scripts/make_icons.py public/favicon.svg public/icons

The favicon is a 24x24 grid of <rect> pixels. Each icon is that grid scaled up by a
whole number (nearest neighbour, so the pixels stay crisp) and centred on the canvas.
"""
import os
import struct
import sys
import xml.etree.ElementTree as ET
import zlib

GRID = 24
SVG_NS = '{http://www.w3.org/2000/svg}'
# Light theme --bg in src/styles/tokens.css.
PAPER = (0xf1, 0xec, 0xdf, 255)
# The bulb's four single-pixel rays; the maskable safe zone may clip them.
SPARKLE = (0xe3, 0xb9, 0x3c, 255)


def hex_rgba(value):
    v = value.lstrip('#')
    return (int(v[0:2], 16), int(v[2:4], 16), int(v[4:6], 16), 255)


def read_grid(path):
    grid = [[None] * GRID for _ in range(GRID)]
    for rect in ET.parse(path).getroot().iter(SVG_NS + 'rect'):
        x, y = int(rect.get('x')), int(rect.get('y'))
        w, h = int(rect.get('width')), int(rect.get('height'))
        colour = hex_rgba(rect.get('fill'))
        for yy in range(y, y + h):
            for xx in range(x, x + w):
                grid[yy][xx] = colour
    return grid


def fits_safe_zone(grid, size, scale):
    """Every painted pixel (except the sparkles) has all four outer corners inside the circle of radius 0.4 * size."""
    offset = (size - GRID * scale) // 2
    centre, radius = size / 2, 0.4 * size
    for y in range(GRID):
        for x in range(GRID):
            colour = grid[y][x]
            if colour is None or colour == SPARKLE:
                continue
            for cx in (x, x + 1):
                for cy in (y, y + 1):
                    dx = offset + cx * scale - centre
                    dy = offset + cy * scale - centre
                    if dx * dx + dy * dy > radius * radius:
                        return False
    return True


def maskable_scale(grid, size):
    scale = size // GRID
    while scale > 1 and not fits_safe_zone(grid, size, scale):
        scale -= 1
    return scale


def render(grid, size, scale, background):
    clear = (0, 0, 0, 0)
    px = [[background or clear] * size for _ in range(size)]
    offset = (size - GRID * scale) // 2
    for y in range(GRID):
        for x in range(GRID):
            colour = grid[y][x]
            if colour is None:
                continue
            for yy in range(offset + y * scale, offset + (y + 1) * scale):
                row = px[yy]
                for xx in range(offset + x * scale, offset + (x + 1) * scale):
                    row[xx] = colour
    return px


def write_png(path, px):
    size = len(px)
    raw = b''.join(b'\x00' + b''.join(bytes(p) for p in row) for row in px)

    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)

    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
    with open(path, 'wb') as f:
        f.write(png)


def main():
    if len(sys.argv) != 3:
        sys.exit('usage: make_icons.py <favicon.svg> <out dir>')
    src, out = sys.argv[1], sys.argv[2]
    os.makedirs(out, exist_ok=True)
    grid = read_grid(src)

    icons = [
        ('icon-192.png', 192, 8, None),
        ('icon-512.png', 512, 21, None),
        ('icon-maskable-512.png', 512, maskable_scale(grid, 512), PAPER),
        ('icon-maskable-192.png', 192, maskable_scale(grid, 192), PAPER),
        ('apple-touch-icon.png', 180, 7, PAPER),
    ]
    for name, size, scale, background in icons:
        write_png(os.path.join(out, name), render(grid, size, scale, background))
        print(f'{name}: {size}px, scale {scale}x ({GRID * scale}px)')


if __name__ == '__main__':
    main()
