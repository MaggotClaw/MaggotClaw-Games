"""Instar icon generator. The master picture is icon-1024.png (MagGlow 1, owner approved 2026-12-04, drawn by tools/draw_icon.py,
1024x1024, not drawn here). This script only reads it and rewrites every icon file under src-tauri/icons
at the same names and sizes (png, ico, icns, android mipmaps, ios AppIcons).
Run from the project root:  py -3 tools/make_icon.py [path-to-other-master.png]"""
import os, sys
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS = os.path.join(ROOT, 'src-tauri', 'icons')
MASTER = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'icon-1024.png')

m = Image.open(MASTER).convert('RGBA')
assert m.size == (1024, 1024), 'master must be 1024x1024'


def sized(n):
    return m.resize((n, n), Image.LANCZOS)


def put(rel, img):
    p = os.path.join(ICONS, *rel.split('/'))
    os.makedirs(os.path.dirname(p), exist_ok=True)
    img.save(p)


# plain PNGs (same name = same size as before)
for name, n in {'32x32.png': 32, '64x64.png': 64, '128x128.png': 128, '128x128@2x.png': 256, 'icon.png': 512,
                'StoreLogo.png': 50, 'Square30x30Logo.png': 30, 'Square44x44Logo.png': 44,
                'Square71x71Logo.png': 71, 'Square89x89Logo.png': 89, 'Square107x107Logo.png': 107,
                'Square142x142Logo.png': 142, 'Square150x150Logo.png': 150, 'Square284x284Logo.png': 284,
                'Square310x310Logo.png': 310}.items():
    put(name, sized(n))

# windows ico
m.save(os.path.join(ICONS, 'icon.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (256, 256)])
# macos icns
m.save(os.path.join(ICONS, 'icon.icns'))

# android: launcher (icon at 5/6 of the tile), round (circle), foreground (full size)
for d, launcher, fg in [('mdpi', 48, 108), ('hdpi', 49, 162), ('xhdpi', 96, 216), ('xxhdpi', 144, 324), ('xxxhdpi', 192, 432)]:
    inset = round(launcher / 12)
    tile = Image.new('RGBA', (launcher, launcher), (0, 0, 0, 0))
    tile.alpha_composite(sized(launcher - 2 * inset), (inset, inset))
    put(f'android/mipmap-{d}/ic_launcher.png', tile)
    r = Image.new('RGBA', (launcher, launcher), (0, 0, 0, 0))
    ri = round(launcher / 24)
    inner = sized(launcher - 2 * ri)
    mask = Image.new('L', inner.size, 0)
    ImageDraw.Draw(mask).ellipse((0, 0, inner.size[0] - 1, inner.size[1] - 1), fill=255)
    inner.putalpha(Image.composite(inner.getchannel('A'), Image.new('L', inner.size, 0), mask))
    r.alpha_composite(inner, (ri, ri))
    put(f'android/mipmap-{d}/ic_launcher_round.png', r)
    put(f'android/mipmap-{d}/ic_launcher_foreground.png', sized(fg))

# ios: flat on white (no transparency allowed)
ios = {'20x20@1x': 20, '20x20@2x': 40, '20x20@2x-1': 40, '20x20@3x': 60, '29x29@1x': 29, '29x29@2x': 58,
       '29x29@2x-1': 58, '29x29@3x': 87, '40x40@1x': 40, '40x40@2x': 80, '40x40@2x-1': 80, '40x40@3x': 120,
       '60x60@2x': 120, '60x60@3x': 180, '76x76@1x': 76, '76x76@2x': 152, '83.5x83.5@2x': 167, '512@2x': 1024}
for k, n in ios.items():
    bg = Image.new('RGBA', (n, n), (255, 255, 255, 255))
    bg.alpha_composite(sized(n))
    put(f'ios/AppIcon-{k}.png', bg)
print('icon ok')
