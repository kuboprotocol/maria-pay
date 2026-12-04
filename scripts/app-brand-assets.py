# Gera os ícones e a tela de abertura do app do lojista (web /app e Android) com a marca Dona Maria Pay:
# retrato redondo da Dona Maria em fundo escuro (#040602) e, na abertura, o nome "Dona Maria" + "Pay".
# Origem: assets/brand/dona-maria-badge-1024.png (arte original em 1024 px, fundo transparente).
# Uso: python3 scripts/app-brand-assets.py  (precisa de Pillow e das fontes URW base35: C059 e Nimbus Sans)
from PIL import Image, ImageDraw, ImageFont
import os

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
BG = (4, 6, 2)
INK = (241, 236, 226)
MUTED = (168, 163, 152)
FONTS = '/usr/share/fonts/opentype/urw-base35'
SERIF = f'{FONTS}/C059-Bold.otf'
SANS = f'{FONTS}/NimbusSans-Regular.otf'
BADGE = Image.open(os.path.join(ROOT, 'assets', 'brand', 'dona-maria-badge-1024.png')).convert('RGBA')
RES = os.path.join(ROOT, 'packages', 'android', 'android', 'app', 'src', 'main', 'res')
ICONS = os.path.join(ROOT, 'assets', 'app', 'icons')


def badge(d):
    return BADGE.resize((d, d), Image.LANCZOS)


def on_canvas(size, frac, bg=BG, shape='square'):
    """Retrato centralizado ocupando `frac` do lado, sobre fundo escuro (quadrado, arredondado, círculo ou nenhum)."""
    im = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    if bg is not None:
        if shape == 'circle':
            ImageDraw.Draw(im).ellipse([0, 0, size - 1, size - 1], fill=bg + (255,))
        elif shape == 'rounded':
            ImageDraw.Draw(im).rounded_rectangle([0, 0, size - 1, size - 1], radius=round(size * 0.22), fill=bg + (255,))
        else:
            im.paste(bg + (255,), (0, 0, size, size))
    d = round(size * frac)
    o = (size - d) // 2
    im.alpha_composite(badge(d), (o, o))
    return im


def wordmark(height):
    f1, f2 = ImageFont.truetype(SERIF, height), ImageFont.truetype(SANS, round(height * 0.92))
    tmp = Image.new('RGBA', (height * 12, height * 2), (0, 0, 0, 0))
    dr = ImageDraw.Draw(tmp)
    x, base = round(height * 0.2), round(height * 1.4)
    dr.text((x, base), 'Dona Maria', font=f1, fill=INK, anchor='ls')
    x += dr.textlength('Dona Maria', font=f1) + height * 0.22
    dr.text((x, base), 'Pay', font=f2, fill=MUTED, anchor='ls')
    return tmp.crop(tmp.getbbox())


def splash(w, h):
    im = Image.new('RGBA', (w, h), BG + (255,))
    s = min(w, h)
    word_h = max(14, round(s * 0.075))
    wm = wordmark(word_h)
    if wm.width > w * 0.8:
        wm = wm.resize((round(w * 0.8), round(wm.height * w * 0.8 / wm.width)), Image.LANCZOS)
    d = round(s * 0.26)
    gap = round(word_h * 0.6)
    y = (h - (d + gap + wm.height)) // 2
    im.alpha_composite(badge(d), ((w - d) // 2, y))
    im.alpha_composite(wm, ((w - wm.width) // 2, y + d + gap))
    return im.convert('RGB')


# Android: ícone legado (quadrado arredondado escuro), redondo e camada da frente do ícone adaptativo.
for dpi, px in {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}.items():
    on_canvas(px, 0.86, shape='rounded').save(f'{RES}/mipmap-{dpi}/ic_launcher.png', optimize=True)
    on_canvas(px, 0.90, shape='circle').save(f'{RES}/mipmap-{dpi}/ic_launcher_round.png', optimize=True)
    fg = round(px * 108 / 48)
    # zona segura do ícone adaptativo: círculo de 66 dp em 108 dp -> retrato com 62/108 do lado
    on_canvas(fg, 62 / 108, bg=None).save(f'{RES}/mipmap-{dpi}/ic_launcher_foreground.png', optimize=True)

# Android: tela de abertura em todos os tamanhos que já existiam.
for name in sorted(os.listdir(RES)):
    p = os.path.join(RES, name, 'splash.png')
    if name.startswith('drawable') and os.path.exists(p):
        w, h = Image.open(p).size
        splash(w, h).save(p, optimize=True)

# Web /app (PWA): ícones e favicon.
on_canvas(512, 0.92).convert('RGB').save(f'{ICONS}/icon-512.png', optimize=True)
on_canvas(192, 0.92).convert('RGB').save(f'{ICONS}/icon-192.png', optimize=True)
on_canvas(180, 0.92).convert('RGB').save(f'{ICONS}/apple-touch-icon.png', optimize=True)
on_canvas(512, 0.62).convert('RGB').save(f'{ICONS}/icon-maskable-512.png', optimize=True)
on_canvas(64, 1.0, bg=None).save(f'{ICONS}/favicon.png', optimize=True)
# Retrato sozinho (fundo transparente) para o topo e a tela de entrar do app.
badge(256).save(f'{ICONS}/badge-256.png', optimize=True)
print('ok')
