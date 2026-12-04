"""Build the PWA icons from public/favicon.svg by rendering it in headless Chrome.

Usage: python -I scripts/make_icons.py public/favicon.svg public/icons

The favicon is a smooth vector drawing, so each icon is a screenshot of it drawn at the
right size. Set CHROME to the browser's path if it isn't in the usual Windows place.
"""
import base64
import os
import struct
import subprocess
import sys
import tempfile

CHROME = os.environ.get('CHROME', r'C:\Program Files\Google\Chrome\Application\chrome.exe')
# Light theme --bg in src/styles/tokens.css.
PAPER = '#f1ecdf'

# (file, size, share of the canvas the 128-unit drawing covers, background)
# Maskable icons keep the art inside the safe circle (radius 0.4 of the canvas): the
# drawing's farthest corner sits 0.58 of its width from the centre, so 0.66 fits.
ICONS = [
    ('icon-192.png', 192, 1.0, None),
    ('icon-512.png', 512, 1.0, None),
    ('icon-maskable-192.png', 192, 0.66, PAPER),
    ('icon-maskable-512.png', 512, 0.66, PAPER),
    ('apple-touch-icon.png', 180, 0.86, PAPER),
]


def png_size(path):
    with open(path, 'rb') as f:
        head = f.read(24)
    return struct.unpack('>II', head[16:24])


def main():
    if len(sys.argv) != 3:
        sys.exit('usage: make_icons.py <favicon.svg> <out dir>')
    src, out = sys.argv[1], os.path.abspath(sys.argv[2])
    os.makedirs(out, exist_ok=True)
    with open(src, 'rb') as f:
        data = 'data:image/svg+xml;base64,' + base64.b64encode(f.read()).decode('ascii')

    with tempfile.TemporaryDirectory() as tmp:
        for name, size, share, background in ICONS:
            art = round(size * share)
            offset = (size - art) // 2
            page = os.path.join(tmp, 'icon.html')
            with open(page, 'w', encoding='utf-8') as f:
                f.write(
                    '<!DOCTYPE html><html><body style="margin:0;overflow:hidden;'
                    f'background:{background or "transparent"}">'
                    f'<img src="{data}" style="position:absolute;left:{offset}px;top:{offset}px;'
                    f'width:{art}px;height:{art}px"></body></html>'
                )
            target = os.path.join(out, name)
            subprocess.run(
                [CHROME, '--headless=new', '--hide-scrollbars', '--disable-gpu',
                 '--default-background-color=00000000', f'--window-size={size},{size}',
                 '--force-device-scale-factor=1', f'--screenshot={target}', 'file:///' + page.replace(os.sep, '/')],
                check=True, capture_output=True,
            )
            w, h = png_size(target)
            if (w, h) != (size, size):
                sys.exit(f'{name}: expected {size}x{size}, got {w}x{h}')
            print(f'{name}: {size}px, art {art}px')


if __name__ == '__main__':
    main()
