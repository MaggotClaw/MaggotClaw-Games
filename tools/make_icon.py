"""Instar icon: dark neon tile (same family as Blueprint Keeper / Unlock / The Dog Pack / JobTalk) --
a cyan neon open book with a magenta neon grub (an instar) curled on its pages and a green bookmark.
Drawn at 1024 -> icon-1024.png; then `npx tauri icon icon-1024.png` makes every size Tauri needs.
Run from the project root:  py -3 tools/make_icon.py"""
import os
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S = 1024
CY, MG, GR, BG = (0, 229, 255, 255), (255, 43, 214, 255), (57, 255, 159, 255), (7, 8, 13, 255)


def glow(base, draw_fn, color, blur):
    layer = Image.new('RGBA', base.size, (0, 0, 0, 0))
    draw_fn(ImageDraw.Draw(layer), color)
    g = layer.filter(ImageFilter.GaussianBlur(blur))
    base.alpha_composite(g); base.alpha_composite(g)
    base.alpha_composite(layer)


img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle((24, 24, S - 24, S - 24), 170, fill=BG)
for y in range(60, S - 60, 22):                       # scanlines
    d.line((70, y, S - 70, y), fill=(12, 22, 32, 255), width=3)
glow(img, lambda dr, c: dr.rounded_rectangle((24, 24, S - 24, S - 24), 170, outline=c, width=20), CY, 18)

# cyan open book: two pages meeting at a spine
cx, top, bot = S // 2, 300, 780
def book(dr, c):
    dr.polygon([(cx, top + 40), (cx - 330, top - 10), (cx - 330, bot - 50), (cx, bot)], outline=c, width=24, fill=(4, 30, 38, 255))
    dr.polygon([(cx, top + 40), (cx + 330, top - 10), (cx + 330, bot - 50), (cx, bot)], outline=c, width=24, fill=(4, 30, 38, 255))
    dr.line((cx, top + 40, cx, bot), fill=c, width=20)
glow(img, book, CY, 20)
d = ImageDraw.Draw(img)
for i in range(4):                                     # text lines on the left page
    y = top + 90 + i * 70
    d.line((cx - 270, y - 18 + i * 4, cx - 60, y + 14 + i * 4), fill=(110, 240, 255, 255), width=10)

# green bookmark ribbon hanging from the right page
bx = cx + 220
def ribbon(dr, c):
    dr.polygon([(bx - 45, top - 2), (bx + 45, top - 14), (bx + 45, top + 300), (bx, top + 250), (bx - 45, top + 312)], outline=c, width=16, fill=(6, 40, 30, 255))
glow(img, ribbon, GR, 14)

# magenta grub (instar) curled on the right page: a C of body segments with a head
segs = [(cx + 120, 600, 46), (cx + 80, 540, 50), (cx + 90, 470, 52), (cx + 145, 420, 50), (cx + 215, 420, 46), (cx + 262, 465, 40)]
def grub(dr, c):
    for x, y, r in segs:
        dr.ellipse((x - r, y - r, x + r, y + r), outline=c, width=14, fill=(40, 6, 36, 255))
glow(img, grub, MG, 18)
d = ImageDraw.Draw(img)
hx, hy, hr = segs[0]
d.ellipse((hx - 14, hy - 10, hx + 2, hy + 6), fill=(255, 150, 235, 255))   # eye

img.save(os.path.join(ROOT, 'icon-1024.png'))
print('icon ok')
