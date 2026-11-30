# Gera os arquivos de marca da Dona Maria Pay em assets/ (logo, ícones, favicon e prévia de link).
# Uso: python3 scripts/brand-assets.py  (precisa de Pillow e das fontes URW base35: C059 e Nimbus Sans)
from PIL import Image, ImageDraw, ImageFont
import os

BG = (4, 6, 2)
INK = (241, 236, 226)
MUTED = (168, 163, 152)
GOLD = (217, 164, 65)
FONTS = '/usr/share/fonts/opentype/urw-base35'
SERIF = f'{FONTS}/C059-Bold.otf'
SANS = f'{FONTS}/NimbusSans-Regular.otf'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets')


def font(path, size):
    return ImageFont.truetype(path, size)


def monogram(size):
    """Quadrado arredondado claro com um M serifado escuro e um ponto dourado."""
    im = Image.new('RGB', (size, size), BG)
    d = ImageDraw.Draw(im)
    pad = round(size * 0.06)
    d.rounded_rectangle([pad, pad, size - pad, size - pad], radius=round(size * 0.22), fill=INK)
    f = font(SERIF, round(size * 0.56))
    l, t, r, b = d.textbbox((0, 0), 'M', font=f)
    x = (size - (r - l)) / 2 - l - size * 0.03
    y = (size - (b - t)) / 2 - t - size * 0.01
    d.text((x, y), 'M', font=f, fill=BG)
    dot = size * 0.05
    cx, cy = x + r + size * 0.06, y + b - dot
    d.ellipse([cx - dot, cy - dot, cx + dot, cy + dot], fill=GOLD)
    return im


def wordmark(height):
    """'Dona Maria Pay' numa linha, devolve imagem RGBA recortada."""
    f1, f2 = font(SERIF, height), font(SANS, round(height * 0.92))
    tmp = Image.new('RGBA', (height * 12, height * 2), (0, 0, 0, 0))
    d = ImageDraw.Draw(tmp)
    x, base = round(height * 0.2), round(height * 1.4)
    d.text((x, base), 'Dona Maria', font=f1, fill=INK, anchor='ls')
    x += d.textlength('Dona Maria', font=f1) + height * 0.22
    d.text((x, base), 'Pay', font=f2, fill=MUTED, anchor='ls')
    return tmp.crop(tmp.getbbox())


def lockup(w, h, word_h, tagline=None, tag_size=0):
    im = Image.new('RGB', (w, h), BG)
    wm = wordmark(word_h)
    m = monogram(round(word_h * 1.25 * 1.18))
    gap = round(word_h * 0.45)
    x = (w - (m.width + gap + wm.width)) // 2
    y = (h - (m.height + (tag_size * 2 if tagline else 0))) // 2
    im.paste(m, (x, y))
    im.paste(wm, (x + m.width + gap, y + (m.height - wm.height) // 2 + round(word_h * 0.04)), wm)
    if tagline:
        ImageDraw.Draw(im).text((w / 2, y + m.height + tag_size * 1.6), tagline, font=font(SANS, tag_size), fill=MUTED, anchor='mt')
    return im


def stacked(w, h, word_h):
    im = Image.new('RGB', (w, h), BG)
    m = monogram(round(word_h * 2.3))
    wm = wordmark(word_h)
    gap = round(word_h * 0.5)
    y = (h - (m.height + gap + wm.height)) // 2
    im.paste(m, ((w - m.width) // 2, y))
    im.paste(wm, ((w - wm.width) // 2, y + m.height + gap), wm)
    return im


os.makedirs(OUT, exist_ok=True)
lockup(1200, 630, 92, tagline='Pix, boleto e carnê por API', tag_size=34).save(f'{OUT}/og.png', optimize=True)
lockup(515, 282, 40).save(f'{OUT}/logo-mark.png', optimize=True)
stacked(582, 594, 64).save(f'{OUT}/logo.png', optimize=True)
stacked(256, 261, 28).save(f'{OUT}/logo-256.png', optimize=True)
for s, name in [(512, 'icon-512.png'), (192, 'icon-192.png'), (180, 'apple-touch-icon.png')]:
    monogram(s).save(f'{OUT}/{name}', optimize=True)
monogram(256).save(f'{OUT}/favicon.ico', sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
print('ok')
