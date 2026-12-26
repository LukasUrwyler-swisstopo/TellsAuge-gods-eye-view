"""Ladebild und Icons von Tell's Auge aus dem Bild des Telldenkmals
(branding/tell-statue.png).

- Ladebildschirm: das Bild als ASCII-Art über den ganzen Bildschirm, im Stil
  von Lukas' Vorlage: der helle Stein dahinter aus dichten Zeichen, die
  dunkle Bronze der Statue bleibt schwarz. Eingesetzt in index.html zwischen
  <!-- tell-ascii:start --> und <!-- tell-ascii:end -->; die Rastergrösse geht
  als --cols/--rows an das CSS (controls.css), das die Zeichen so gross macht,
  dass sie den Bildschirm füllen.
- Farbe der Zeichen (public/tell-ascii-colors.png): das Bild im Raster der
  Zeichen, ein Pixel je Zeichen, aufgehellt, damit die dünnen Glyphen auf dem
  dunklen Grund die Farbe des Bilds zeigen. Das CSS legt es als Hintergrund
  unter den Text und schneidet es auf die Glyphen zu (background-clip: text).
- Über dem Kopf wird Stein ergänzt (PAD_TOP): dort steht
  der Titel "TELL’S AUGE" (TITLE_X/TITLE_Y, in controls.css übernommen).
- Titelleiste (public/tell-icon.png): der Kopf, quadratisch.
- Browser-Icons (public/icons/*) und Icon der Verknüpfung "Tell's Auge" zur
  bat/TellsAuge.bat (ico/TellsAuge.ico): das Bild branding/app-icon.png. Ein heller,
  farbloser Hintergrund ohne echte Transparenz (z.B. ein eingebranntes
  Schachbrett) wird von den Rändern her transparent; das Motiv wird knapp
  zugeschnitten und quadratisch gesetzt. Fehlt das Bild, bleiben die
  vorhandenen Icons.

Verfahren: Graustufen, Kontrast über die Perzentile 2 % / 98 % gestreckt,
Gamma; hell → dichtes Zeichen, unter TH_BLANK leer. Zellen fast quadratisch
(letter-spacing im CSS), darum Zeilen = Spalten · Höhe / Breite. Farbe: das
Bild auf das Raster gemittelt (BOX), im HSV-Raum Helligkeit angehoben
(V' = COLOR_V_MIN + (1 − COLOR_V_MIN) · V) und Sättigung leicht verstärkt.

Aufruf (Systempython mit Pillow):
    python scripts/build-tell-logo.py [--columns 200] [--preview]
    python scripts/build-tell-logo.py --shortcut   (nur die Verknüpfung neu,
        z.B. nach dem Umbenennen oder Verschieben des Projektordners)
"""

from __future__ import annotations  # Typangaben mit Image ohne geladenes Pillow

import argparse
import html
import logging
import re
from pathlib import Path

import os
import subprocess

# Pillow nur für Logo und Icons; --shortcut (Verknuepfung-erneuern.bat) läuft
# auch ohne, z.B. direkt nach dem Klonen.
try:
    from PIL import Image, ImageDraw, ImageOps
except ImportError:
    Image = ImageDraw = ImageOps = None

log = logging.getLogger("tell-logo")

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "branding" / "tell-statue.png"
APP_ICON = ROOT / "branding" / "app-icon.png"
COLORS = ROOT / "public" / "tell-ascii-colors.png"  # Farbe je Zeichen (controls.css)
PROJECT = ROOT.parent  # Projektordner TellsAuge/ (bat/, ico/, main/ …)
INDEX = ROOT / "index.html"
# Von leer nach dicht; ohne <, > und &, damit das HTML schlicht bleibt.
RAMP = " .'`^\",:;Il!i~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW8%B@$"
# Kopfausschnitt (Bildpixel) für die Icons: links, oben, rechts, unten.
HEAD_BOX = (405, 20, 745, 360)
PAD_TOP = 0.2  # Platz über dem Kopf, Anteil der Bildhöhe
STONE_WIDTH = 380  # Stein ohne Statue am linken oberen Bildrand (Pixel)
TH_BLANK = 0.16  # dunkler als das bleibt leer (Statue schwarz)
CELL_ASPECT = 1.0  # Zellbreite / Zellhöhe (mit letter-spacing)
HEAD_X = 575  # Mitte des Kopfs (Bildpixel) für die Lage des Titels
COLOR_V_MIN = 0.5  # Mindesthelligkeit der Zeichenfarbe (HSV-V, 0…1)
COLOR_SAT = 1.45  # Verstärkung der Sättigung


def padded(image: Image.Image) -> Image.Image:
    """
    Oben Stein ergänzen, damit über dem Kopf Platz ist: der Stein links oben
    (ohne Statue, STONE_WIDTH Pixel breit), senkrecht gespiegelt, damit er an
    den oberen Bildrand anschliesst, und abwechselnd gespiegelt nebeneinander.
    """
    rgb = image.convert("RGB")
    pad = round(rgb.height * PAD_TOP)
    stone = rgb.crop((0, 0, STONE_WIDTH, pad)).transpose(Image.FLIP_TOP_BOTTOM)
    band = Image.new("RGB", (rgb.width, pad))
    x, flip = 0, False
    while x < rgb.width:
        band.paste(stone.transpose(Image.FLIP_LEFT_RIGHT) if flip else stone, (x, 0))
        x += stone.width
        flip = not flip
    out = Image.new("RGB", (rgb.width, rgb.height + pad))
    out.paste(band, (0, 0))
    out.paste(rgb, (0, pad))
    return out


def glyph_colors(rgb: Image.Image, columns: int, rows: int) -> Image.Image:
    """Farbe je Zeichen: Bild auf das Raster gemittelt, aufgehellt, Sättigung verstärkt."""
    h, s, v = rgb.resize((columns, rows), Image.BOX).convert("HSV").split()
    s = s.point(lambda x: min(255, round(x * COLOR_SAT)))
    v = v.point(lambda x: round(255 * COLOR_V_MIN + (1 - COLOR_V_MIN) * x))
    return Image.merge("HSV", (h, s, v)).convert("RGB")


def screen_art(image: Image.Image, columns: int) -> tuple[str, int, Image.Image]:
    rgb = padded(image)
    rows = max(1, round(columns * rgb.height / rgb.width * CELL_ASPECT))
    small = ImageOps.grayscale(rgb).resize((columns, rows), Image.LANCZOS)
    pixels = list(small.get_flattened_data() if hasattr(small, "get_flattened_data") else small.getdata())
    ordered = sorted(pixels)
    low = ordered[int(len(ordered) * 0.02)]
    high = ordered[int(len(ordered) * 0.98)]
    span = max(1, high - low)
    lines = []
    for r in range(rows):
        chars = []
        for c in range(columns):
            t = min(1.0, max(0.0, (pixels[r * columns + c] - low) / span)) ** 1.15
            chars.append(" " if t < TH_BLANK else RAMP[round(t * (len(RAMP) - 1))])
        # Volle Zeilenlänge (kein rstrip): das <pre> ist dann genau
        # Spalten × Zellbreite breit, und das Farbbild (100 % × 100 %) liegt
        # mit jeder Monospace-Schrift deckungsgleich auf den Zeichen.
        lines.append("".join(chars))
    return "\n".join(lines), rows, glyph_colors(rgb, columns, rows)


def write_colors(colors: Image.Image) -> None:
    COLORS.parent.mkdir(parents=True, exist_ok=True)
    # 256er-Palette: bei einem Pixel je Zeichen nicht sichtbar, Datei ~⅓ so gross.
    colors.quantize(256).save(COLORS, optimize=True)
    log.info("Farbe %s (%d × %d)", COLORS.relative_to(ROOT), *colors.size)


def write_title_icon(image: Image.Image) -> None:
    head = image.convert("RGB").crop(HEAD_BOX)
    path = ROOT / "public" / "tell-icon.png"
    head.resize((64, 64), Image.LANCZOS).save(path, optimize=True)
    log.info("Icon %s (Titelleiste)", path.relative_to(ROOT))


def knock_out_backdrop(rgba: Image.Image) -> Image.Image:
    """
    Hellen, farblosen Grund (Weiss, Hellgrau, eingebranntes Schachbrett) von
    den Bildrändern her transparent machen, solange das Bild keine eigene
    Transparenz hat. Eine dunkle Kontur des Motivs hält die Füllung auf.
    """
    if rgba.getextrema()[3][0] < 255:
        return rgba  # hat schon Transparenz
    width, height = rgba.size
    px = rgba.load()
    mask = Image.new("L", (width, height))
    mp = mask.load()
    for y in range(height):
        for x in range(width):
            r, g, b, _ = px[x, y]
            mp[x, y] = 255 if min(r, g, b) > 190 and max(r, g, b) - min(r, g, b) < 14 else 0
    for x in range(width):
        for y in (0, height - 1):
            if mp[x, y] == 255:
                ImageDraw.floodfill(mask, (x, y), 128)
    for y in range(height):
        for x in (0, width - 1):
            if mp[x, y] == 255:
                ImageDraw.floodfill(mask, (x, y), 128)
    out = rgba.copy()
    out.putalpha(mask.point(lambda v: 0 if v == 128 else 255))
    return out


def square(image: Image.Image, margin: float = 0.04) -> Image.Image:
    """Motiv freistellen, knapp zuschneiden und quadratisch setzen (RGBA)."""
    rgba = knock_out_backdrop(image.convert("RGBA"))
    box = rgba.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox() or (0, 0, *rgba.size)
    motif = rgba.crop(box)
    side = round(max(motif.size) * (1 + 2 * margin))
    out = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    out.paste(motif, ((side - motif.width) // 2, (side - motif.height) // 2), motif)
    return out


def write_app_icons(image: Image.Image) -> None:
    icon = square(image)
    icons = ROOT / "public" / "icons"
    icons.mkdir(parents=True, exist_ok=True)
    for size in (32, 180, 192, 512):
        icon.resize((size, size), Image.LANCZOS).save(icons / f"icon-{size}.png", optimize=True)
        log.info("Icon public/icons/icon-%d.png", size)
    # "maskable": das Icon in der sicheren Mitte (80 %) auf dem Grund der App.
    maskable = Image.new("RGBA", (512, 512), (10, 10, 15, 255))
    inner = round(512 * 0.8)
    small = icon.resize((inner, inner), Image.LANCZOS)
    maskable.paste(small, ((512 - inner) // 2, (512 - inner) // 2), small)
    maskable.convert("RGB").save(icons / "icon-512-maskable.png", optimize=True)
    # Im Ordner ico/; die frühere Datei im Projektordner entfällt.
    ico = PROJECT / "ico" / "TellsAuge.ico"
    ico.parent.mkdir(exist_ok=True)
    icon.resize((256, 256), Image.LANCZOS).save(ico, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    log.info("Icon %s", ico)
    (PROJECT / "TellsAuge.ico").unlink(missing_ok=True)
    write_shortcut(ico)


def write_shortcut(ico: Path) -> None:
    """Verknüpfung "Tell's Auge" zur TellsAuge.bat mit dem App-Icon (Windows)."""
    if os.name != "nt":
        log.info("Verknüpfung nur unter Windows")
        return
    link = PROJECT / "Tell's Auge.lnk"
    target = PROJECT / "bat" / "TellsAuge.bat"
    quote = lambda value: str(value).replace("'", "''")
    script = (
        "$s = (New-Object -ComObject WScript.Shell).CreateShortcut('" + quote(link) + "'); "
        "$s.TargetPath = '" + quote(target) + "'; "
        "$s.WorkingDirectory = '" + quote(PROJECT) + "'; "
        "$s.IconLocation = '" + quote(ico) + ",0'; "
        "$s.Description = 'Tell''s Auge starten'; "
        "$s.Save()"
    )
    try:
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script], check=True, capture_output=True, timeout=60)
        log.info("Verknüpfung %s", link)
    except (OSError, subprocess.SubprocessError) as error:
        log.warning("Verknüpfung nicht erstellt: %s", error)
        return
    # Der Explorer merkt sich Icons; ohne Auffrischen zeigt er noch das alte.
    try:
        subprocess.run(["ie4uinit.exe", "-show"], check=False, capture_output=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        log.info("Icon-Speicher nicht aufgefrischt: Ordner mit F5 aktualisieren")


def embed(text: str, columns: int, rows: int, title_x: float, title_y: float) -> None:
    source = INDEX.read_text(encoding="utf-8")
    pattern = re.compile(r"(<!-- tell-ascii:start -->).*?(<!-- tell-ascii:end -->)", re.S)
    if not pattern.search(source):
        raise SystemExit("index.html: Marken <!-- tell-ascii:start/end --> fehlen")
    stage = re.compile(r'<div class="loader-stage"[^>]*>')
    if not stage.search(source):
        raise SystemExit('index.html: <div class="loader-stage"> fehlt')
    style = f"--cols:{columns};--rows:{rows};--title-x:{title_x:.1f}%;--title-y:{title_y:.1f}%"
    source = stage.sub(f'<div class="loader-stage" style="{style}">', source, count=1)
    block = f'<pre class="loader-ascii" aria-hidden="true" translate="no">{html.escape(text, quote=False)}</pre>'
    INDEX.write_text(pattern.sub(lambda m: f"{m.group(1)}{block}{m.group(2)}", source), encoding="utf-8", newline="\n")
    log.info("index.html: ASCII-Art %d × %d Zeichen eingesetzt", columns, rows)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--columns", type=int, default=200)
    parser.add_argument("--preview", action="store_true", help="nur ausgeben, nichts schreiben")
    parser.add_argument("--shortcut", action="store_true", help="nur die Verknüpfung \"Tell's Auge\" neu anlegen")
    args = parser.parse_args()
    if args.shortcut:
        ico = PROJECT / "ico" / "TellsAuge.ico"
        if not ico.exists():
            raise SystemExit(f"Icon fehlt: {ico}")
        write_shortcut(ico)
        return
    if Image is None:
        raise SystemExit("Pillow fehlt: py -3 -m pip install pillow")
    try:
        image = Image.open(SOURCE)
        image.load()
    except OSError as error:
        raise SystemExit(f"Bild nicht lesbar: {SOURCE} ({error})")
    text, rows, colors = screen_art(image, args.columns)
    if args.preview:
        print(text)
        return
    # Titel mittig über dem Kopf, in der Mitte des Platzes darüber.
    pad = PAD_TOP * image.height
    title_x = 100 * HEAD_X / image.width
    title_y = 100 * (pad * 0.55) / (image.height + pad)
    embed(text, args.columns, rows, title_x, title_y)
    write_colors(colors)
    write_title_icon(image)
    if APP_ICON.exists():
        try:
            icon = Image.open(APP_ICON)
            icon.load()
        except OSError as error:
            raise SystemExit(f"Bild nicht lesbar: {APP_ICON} ({error})")
        write_app_icons(icon)
    else:
        log.warning("%s fehlt: Browser-Icons und TellsAuge.ico bleiben unverändert", APP_ICON.relative_to(ROOT))


if __name__ == "__main__":
    main()
