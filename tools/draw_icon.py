"""Draws Instar's MagGlow 1 master icon-1024.png (owner approved 2026-12-04): a cyan open book on the house tile,
with the spine and the spark of an idea above it in pink. Then run  py -3 tools/make_icon.py  for every size.
Run from the project root:  py -3 tools/draw_icon.py"""
import os
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S, K = 1024, 4
CY, MG, BG, FILL = (0, 229, 255, 255), (255, 43, 214, 255), (10, 14, 22, 255), (6, 58, 68, 255)


def P(x, y):
    return (x * K, y * K)


def glow(base, fn, color, blur=10):
    layer = Image.new('RGBA', base.size, (0, 0, 0, 0))
    fn(ImageDraw.Draw(layer), color)
    base.alpha_composite(layer.filter(ImageFilter.GaussianBlur(blur)))
    base.alpha_composite(layer)


def book(d, c):
    left = [P(128, 92), P(84, 74), P(48, 80), P(48, 196), P(84, 190), P(128, 208)]
    right = [P(128, 92), P(172, 74), P(208, 80), P(208, 196), P(172, 190), P(128, 208)]
    for page in (left, right):
        d.polygon(page, fill=FILL)
        d.line(page + [page[0]], fill=c, width=8 * K, joint='curve')
    for y in (108, 128, 148, 168):
        d.line([P(64, y), P(108, y + 6)], fill=c, width=5 * K)
        d.line([P(148, y + 6), P(192, y)], fill=c, width=5 * K)


def spark(d, c):
    d.line([P(128, 92), P(128, 206)], fill=c, width=6 * K)
    d.ellipse([*P(117, 44), *P(139, 66)], fill=c)
    for a, b in (((100, 46), (92, 38)), ((156, 46), (164, 38)), ((128, 34), (128, 26))):
        d.line([P(*a), P(*b)], fill=c, width=5 * K)


img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
ImageDraw.Draw(img).rounded_rectangle([40, 40, S - 40, S - 40], radius=184, fill=BG)
glow(img, lambda d, c: d.rounded_rectangle([40, 40, S - 40, S - 40], radius=184, outline=c, width=24), CY, 18)
glow(img, book, CY)
glow(img, spark, MG, 12)
img.save(os.path.join(ROOT, 'icon-1024.png'))
print('icon-1024.png ok')
