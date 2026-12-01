"""Draws the Lightwork logo and wordmark routes as SVG.

Usage: python3 marks.py <out-dir>

Every letter is a stroked skeleton on one grid: baseline 200,
x-height 100, ascender 30, descender 260. A route picks a letter
set, a stroke and the spacing between letter shapes.
"""
import sys

OUT = sys.argv[1]
ORANGE, PINK, GOLD = "#FF5A1F", "#F2B3A8", "#F4B731"
WORD = "lightwork"


def exposure_letters(x):
    """Round monoline letters. name -> (path, width, left side, right side)."""
    return {
        "l": (f"M{x} 30 V200", 0, "s", "s"),
        "i": (f"M{x} 100 V200", 0, "s", "s"),
        "g": (f"M{x+50} 100 A50 50 0 1 0 {x+50.01} 100 "
              f"M{x+100} 100 V212 A48 48 0 0 1 {x+52} 260 "
              f"A56 44 0 0 1 {x+8} 240", 100, "r", "s"),
        "h": (f"M{x} 30 V200 M{x} 146 A46 46 0 0 1 {x+92} 146 V200",
              92, "s", "s"),
        "t": (f"M{x+22} 44 V170 A30 30 0 0 0 {x+52} 200 H{x+62} "
              f"M{x} 100 H{x+60}", 62, "o", "o"),
        "w": (f"M{x} 100 L{x+34} 200 L{x+68} 112 L{x+102} 200 L{x+136} 100",
              136, "d", "d"),
        "o": (f"M{x+50} 100 A50 50 0 1 0 {x+50.01} 100", 100, "r", "r"),
        "r": (f"M{x} 100 V200 M{x} 148 A48 48 0 0 1 {x+48} 100 H{x+58}",
              58, "s", "o"),
        "k": (f"M{x} 30 V200 M{x+70} 100 L{x} 168 M{x+26} 143 L{x+76} 200",
              76, "s", "d"),
    }


def current_letters(x):
    """Heavier letters whose diagonals are replaced by the trail's curve."""
    base = exposure_letters(x)
    base["w"] = (f"M{x} 100 V166 A34 34 0 0 0 {x+68} 166 V100 "
                 f"M{x+68} 166 A34 34 0 0 0 {x+136} 166 V100",
                 136, "s", "s")
    base["k"] = (f"M{x} 30 V200 "
                 f"M{x+78} 100 C{x+42} 100 {x+40} 152 {x+4} 152 "
                 f"M{x+82} 200 C{x+44} 200 {x+40} 152 {x+4} 152",
                 82, "s", "o")
    base["t"] = (f"M{x+22} 44 V168 A32 32 0 0 0 {x+54} 200 H{x+66} "
                 f"M{x} 100 H{x+64}", 66, "o", "o")
    return base


def trace_letters(x):
    """Routed letters: verticals, horizontals and 45 degree corners."""
    c = 30
    return {
        "l": (f"M{x} 30 V200", 0, "s", "s"),
        "i": (f"M{x} 100 V200", 0, "s", "s"),
        "g": (f"M{x+c} 100 H{x+100-c} L{x+100} {100+c} V{200-c} "
              f"L{x+100-c} 200 H{x+c} L{x} {200-c} V{100+c} Z "
              f"M{x+100} 100 V232 L{x+72} 260 H{x+12}", 100, "r", "s"),
        "h": (f"M{x} 30 V200 M{x} 140 L{x+40} 100 H{x+62} L{x+92} 130 V200",
              92, "s", "s"),
        "t": (f"M{x+22} 44 V172 L{x+50} 200 H{x+64} M{x} 100 H{x+62}",
              64, "o", "o"),
        "w": (f"M{x} 100 V170 L{x+30} 200 H{x+38} L{x+68} 170 V100 "
              f"M{x+68} 170 L{x+98} 200 H{x+106} L{x+136} 170 V100",
              136, "s", "s"),
        "o": (f"M{x+c} 100 H{x+100-c} L{x+100} {100+c} V{200-c} "
              f"L{x+100-c} 200 H{x+c} L{x} {200-c} V{100+c} Z",
              100, "r", "r"),
        "r": (f"M{x} 100 V200 M{x} 140 L{x+40} 100 H{x+62}", 62, "s", "o"),
        "k": (f"M{x} 30 V200 M{x} 150 H{x+24} "
              f"M{x+72} 100 L{x+22} 150 L{x+72} 200", 72, "s", "d"),
    }


def gap(a, b, base):
    """Space between two letter shapes: straight sides need the most."""
    f = {"s": 1.0, "r": 0.74, "o": 0.52, "d": 0.5}
    return base * (f[a] + f[b]) / 2


def word(letters, base, x0=0):
    """Lays out the word. Returns {letter: (path, x)} and the end x."""
    x, out, prev = x0, {}, None
    for ch in WORD:
        d, w, left, right = letters(0)[ch]
        if prev:
            x += gap(prev, left, base)
        x = round(x, 1)
        out[ch] = (letters(x)[ch][0], x)
        x += w
        prev = right
    return out, x


def stroke(d, color, s, cap="round", join="round", extra=""):
    return (f'<path d="{d}" stroke="{color}" stroke-width="{s}" '
            f'stroke-linecap="{cap}" stroke-linejoin="{join}" {extra}/>')


def save(name, w, h, body, x=0, y=0):
    with open(f"{OUT}/{name}.svg", "w") as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" '
                f'viewBox="{x} {y} {w} {h}" width="{w}" height="{h}" '
                f'fill="none">{body}</svg>\n')


def exposure(ink):
    """Light monoline. The k's leg runs on as a fading wake."""
    s = 11
    letters, end = word(exposure_letters, 40)
    body = "".join(stroke(d, ink, s) for d, _ in letters.values())
    body += f'<circle cx="{letters["i"][1]}" cy="62" r="8.5" fill="{ink}"/>'
    body += ('<defs><linearGradient id="wake" gradientUnits="userSpaceOnUse" '
             f'x1="{end}" x2="{end+300}" y1="0" y2="0">'
             f'<stop offset="0" stop-color="{ink}"/>'
             f'<stop offset="1" stop-color="{ink}" stop-opacity="0"/>'
             '</linearGradient></defs>')
    body += (f'<path d="M{end} 200 H{end+300}" stroke="url(#wake)" '
             f'stroke-width="{s}" stroke-linecap="round"/>')
    return body, end + 300


def trace(ink):
    """Routed letters with a pad for the i's dot."""
    s = 15
    letters, end = word(trace_letters, 44)
    body = "".join(stroke(d, ink, s, "butt", "miter")
                   for d, _ in letters.values())
    body += f'<circle cx="{letters["i"][1]}" cy="58" r="13" fill="{ink}"/>'
    return body, end


def current(ink):
    """Heavier line, the logo's weight, with curved w and k."""
    s = 16
    letters, end = word(current_letters, 46)
    body = "".join(stroke(d, ink, s) for d, _ in letters.values())
    body += f'<circle cx="{letters["i"][1]}" cy="58" r="11.5" fill="{ink}"/>'
    return body, end


def paint(color, i):
    """A trail's colour: solid, or a blend from its far end to the merge."""
    if isinstance(color, str):
        return color, ""
    stops = "".join(f'<stop offset="{n / (len(color) - 1)}" stop-color="{c}"/>'
                    for n, c in enumerate(color))
    return f"url(#t{i})", (f'<linearGradient id="t{i}" x1="36" x2="136" y1="0" '
                           f'y2="0" gradientUnits="userSpaceOnUse">{stops}'
                           '</linearGradient>')


def curves(ink, colors):
    """Curves ease into one line. Drawn on a 240 box, any number of trails."""
    body, n = "", len(colors)
    for i, c in enumerate(colors):
        y = 60 + 120 * i / (n - 1)
        fill, grad = paint(c, i)
        d = f"M36 {y} C92 {y} 96 120 136 120"
        body += grad + stroke("M36 120 H136" if y == 120 else d, fill,
                              15 if n == 3 else 10)
    return body + stroke("M134 120 H204", ink, 22)


def routes(ink, colors):
    """Traces routed at 45 degrees into a bus that ends in a pad."""
    body = ""
    for d, c in zip(("M30 60 H76 L130 114", "M30 120 H130",
                     "M30 180 H76 L130 126"), colors):
        body += stroke(d, c, 15, "butt", "miter")
    body += stroke("M124 120 H176", ink, 22, "butt")
    return body + f'<circle cx="190" cy="120" r="21" fill="{ink}"/>'


def rays(ink, colors):
    """Three straight rays meet at a point: a prism run backwards."""
    body = ""
    for d, c in zip(("M36 56 L136 120", "M36 120 H136", "M36 184 L136 120"),
                    colors):
        body += stroke(d, c, 15, "butt", "miter")
    return body + stroke("M128 120 H206", ink, 22, "butt")


def lockup(mark, wordmark, ink, colors, scale, name):
    """Mark on the left, its line level with the middle of the x-height."""
    wbody, end = wordmark(ink)
    size = 240 * scale
    dx = size + 34
    body = (f'<g transform="translate(0 {150 - 120*scale}) scale({scale})">'
            f'{mark(ink, colors)}</g>'
            f'<g transform="translate({dx} 0)">{wbody}</g>')
    save(name, round(dx + end + 30), 290, body, 0, 0)


TRI = (ORANGE, PINK, GOLD)
# Colourings of the logo that belong to no product.
SCHEMES = {
    "spectrum": (("#FF375F", "#FF9F0A"), ("#FFD60A", "#30D158"),
                 ("#0A84FF", "#BF5AF2")),
    "rgb": ("#FF453A", "#32D74B", "#3D7BFF"),
    "cmy": ("#FF2E93", "#FFD60A", "#32D4E6"),
    "rainbow5": ("#FF453A", "#FFD60A", "#32D74B", "#3D7BFF", "#BF5AF2"),
}
for tag, ink in (("", "#FFFFFF"), ("-light", "#000000")):
    for fn in (exposure, trace, current):
        body, end = fn(ink)
        save(f"wordmark/{fn.__name__}{tag}", round(end + 60), 290, body, -30)
    for fn in (curves, routes, rays):
        save(f"logo/{fn.__name__}{tag}", 240, 240, fn(ink, TRI))
        save(f"logo/{fn.__name__}-mono{tag}", 240, 240, fn(ink, (ink,) * 3))
    lockup(curves, current, ink, TRI, 0.92, f"wordmark/lockup-current{tag}")
    lockup(curves, exposure, ink, TRI, 0.92, f"wordmark/lockup-exposure{tag}")
    lockup(routes, trace, ink, TRI, 0.92, f"wordmark/lockup-trace{tag}")
    for name, colors in SCHEMES.items():
        save(f"logo/curves-{name}{tag}", 240, 240, curves(ink, colors))
        lockup(curves, current, ink, colors, 0.92,
               f"wordmark/lockup-current-{name}{tag}")


def grid(ink, line):
    """The Current wordmark over the lines it was drawn on."""
    body, end = current(ink)
    letters, _ = word(current_letters, 46)
    rules = "".join(f'<path d="M-60 {y} H{end+60}" stroke="{line}" '
                    'stroke-width="1.5"/>' for y in (30, 100, 150, 200, 260))
    ticks = "".join(f'<path d="M{x} 6 V284" stroke="{line}" stroke-width="1" '
                    'stroke-dasharray="3 7"/>' for _, x in letters.values())
    save("wordmark/current-grid", round(end + 120), 290, rules + ticks + body,
         -60)


grid("#FFFFFF", "#7A7A7A")
