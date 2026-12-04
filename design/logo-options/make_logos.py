"""Draft logo options for Capi's Deck. Writes logo-1..5.svg and sheet.html next to this file."""
import pathlib, sys

OUT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(__file__).parent

INK = "#3a2a20"
FUR = "#c98a52"
FUR_DK = "#a8693a"
MUZZLE = "#e6b982"
NOSE = "#4a2f22"
PAPER = "#f3ecd8"
BLUE = "#4f7490"
BLUE_LT = "#7fa6c0"
RUST = "#a9553a"
NAVY = "#4d6580"
MUSTARD = "#c9a03e"
SAGE = "#8fa37a"
BLUSH = "#e0907a"
YUZU = "#e3a83a"

SHADOW = f"""<filter id="hs" x="-10%" y="-10%" width="130%" height="130%">
<feFlood flood-color="{INK}"/><feComposite in2="SourceAlpha" operator="in"/><feOffset dx="4" dy="4" result="s"/>
<feMerge><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge></filter>"""

def o(w=4):
    return f'stroke="{INK}" stroke-width="{w}" stroke-linejoin="round" stroke-linecap="round"'


def svg(body, shadow=True):
    defs = f"<defs>{SHADOW}</defs>" if shadow else ""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">{defs}'
            f'<g {"filter=" + chr(34) + "url(#hs)" + chr(34) if shadow else ""}>{body}</g></svg>')


def place(inner, top, s=1.0, cx=64):
    return f'<g transform="translate({cx} {top}) scale({s}) translate(-64 0)">{inner}</g>'


def head(eyes=True, mouth=True, blush=True):
    """Front-facing Capi head in local coords: x 20..108, y 0..72, centred on x=64."""
    parts = [
        # small ears at the top corners, behind the head
        f'<ellipse cx="28" cy="9" rx="8" ry="7" fill="{FUR}" {o()}/>',
        f'<ellipse cx="100" cy="9" rx="8" ry="7" fill="{FUR}" {o()}/>',
        f'<ellipse cx="28" cy="9" rx="3" ry="2.5" fill="{FUR_DK}"/>',
        f'<ellipse cx="100" cy="9" rx="3" ry="2.5" fill="{FUR_DK}"/>',
        # flat-topped, boxy capybara head
        f'<path d="M36 4 L92 4 Q106 4 106 18 L106 54 Q106 74 84 74 L44 74 Q22 74 22 54 L22 18 Q22 4 36 4 Z" fill="{FUR}" {o()}/>',
        # big square snout with two nostrils on top
        f'<rect x="33" y="40" width="62" height="32" rx="15" fill="{MUZZLE}" {o()}/>',
        f'<ellipse cx="54" cy="48" rx="4" ry="2.6" fill="{NOSE}"/>',
        f'<ellipse cx="74" cy="48" rx="4" ry="2.6" fill="{NOSE}"/>',
    ]
    if mouth:
        parts.append(f'<path d="M57 59 Q60.5 64 64 59 Q67.5 64 71 59" fill="none" {o(3)}/>')
    if blush:
        parts += [f'<ellipse cx="29" cy="44" rx="5" ry="3" fill="{BLUSH}"/>',
                  f'<ellipse cx="99" cy="44" rx="5" ry="3" fill="{BLUSH}"/>']
    if eyes:
        parts += [f'<circle cx="45" cy="28" r="4" fill="{INK}"/>',
                  f'<circle cx="83" cy="28" r="4" fill="{INK}"/>',
                  '<circle cx="46.5" cy="26.5" r="1.4" fill="#fff"/>',
                  '<circle cx="84.5" cy="26.5" r="1.4" fill="#fff"/>']
    return "".join(parts)


def round_specs(r=13, y=28, lens_fill=True):
    lf = f'fill="{PAPER}" fill-opacity=".35"' if lens_fill else 'fill="none"'
    return (f'<circle cx="45" cy="{y}" r="{r}" {lf} {o()}/>'
            f'<circle cx="83" cy="{y}" r="{r}" {lf} {o()}/>'
            f'<path d="M{45 + r} {y} Q64 {y - 6} {83 - r} {y}" fill="none" {o()}/>'
            f'<path d="M{45 - r} {y - 2} L22 {y - 6}" {o()}/><path d="M{83 + r} {y - 2} L106 {y - 6}" {o()}/>'
            f'<path d="M{38} {y - 6} l5 -3" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/>'
            f'<path d="M{76} {y - 6} l5 -3" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/>')


# 1  Bookworm: the current idea redrawn smooth. Big round specs, nose in an open blue book.
def logo1():
    body = f'<rect x="26" y="78" width="76" height="40" rx="18" fill="{FUR}" {o()}/>'
    h = place(head() + round_specs(), 12)
    book = (
        f'<path d="M12 94 L64 100 L116 94 L116 120 L64 126 L12 120 Z" fill="{BLUE}" {o()}/>'
        f'<path d="M17 88 Q40 83 64 92 L64 119 Q40 111 17 115 Z" fill="{PAPER}" {o()}/>'
        f'<path d="M111 88 Q88 83 64 92 L64 119 Q88 111 111 115 Z" fill="{PAPER}" {o()}/>'
        f'<path d="M24 95 Q40 92 56 98 M24 102 Q40 99 56 105 M72 98 Q88 92 104 95 M72 105 Q88 99 104 102" '
        f'fill="none" stroke="{BLUE_LT}" stroke-width="3" stroke-linecap="round"/>'
        # paws gripping the page edges
        f'<ellipse cx="20" cy="99" rx="7" ry="9" fill="{FUR}" {o()}/>'
        f'<ellipse cx="108" cy="99" rx="7" ry="9" fill="{FUR}" {o()}/>'
    )
    return svg(body + h + book)


# 2  Scholar: mortarboard with a tassel, half-moon reading specs, pencil behind the ear.
def logo2():
    body = f'<path d="M30 124 Q30 94 64 92 Q98 94 98 124 Z" fill="{FUR}" {o()}/>'
    collar = (f'<path d="M48 94 L64 108 L80 94" fill="{PAPER}" {o()}/>'
              f'<path d="M64 108 L64 124" {o(3)}/>')
    h = place(head() + round_specs(r=12), 30, 0.95)
    cap = (f'<path d="M40 30 L40 42 Q64 50 88 42 L88 30 Z" fill="{NAVY}" {o()}/>'
           f'<path d="M64 8 L114 24 L64 40 L14 24 Z" fill="{NAVY}" {o()}/>'
           f'<path d="M64 24 L104 30 L104 50" fill="none" stroke="{MUSTARD}" stroke-width="3.5" stroke-linecap="round"/>'
           f'<rect x="99" y="48" width="10" height="12" rx="2" fill="{MUSTARD}" {o(3)}/>'
           f'<circle cx="64" cy="24" r="4" fill="{MUSTARD}" {o(3)}/>')
    return svg(body + collar + h + cap)


# 3  Flashcard: big specs, bow tie, holding up a card with a gold star. Ties the mark to "Deck".
def logo3():
    body = f'<rect x="30" y="72" width="68" height="50" rx="22" fill="{FUR}" {o()}/>'
    h = place(head() + round_specs(r=14), 6, 0.92)
    bow = (f'<path d="M64 76 L48 68 L48 86 Z" fill="{RUST}" {o()}/>'
           f'<path d="M64 76 L80 68 L80 86 Z" fill="{RUST}" {o()}/>'
           f'<rect x="59" y="71" width="10" height="10" rx="3" fill="{RUST}" {o()}/>')
    card = (f'<g transform="rotate(-8 78 104)">'
            f'<rect x="50" y="84" width="58" height="38" rx="4" fill="{PAPER}" {o()}/>'
            f'<path d="M50 96 L108 96" stroke="{NAVY}" stroke-width="3"/>'
            f'<rect x="52" y="86" width="54" height="8" fill="{NAVY}"/>'
            f'<path d="M79 100 L82.5 107 L90 108 L84.5 113 L86 120 L79 116.5 L72 120 L73.5 113 L68 108 L75.5 107 Z" '
            f'fill="{MUSTARD}" {o(3)}/></g>')
    paws = (f'<ellipse cx="54" cy="104" rx="7" ry="8" fill="{FUR}" {o()}/>'
            f'<ellipse cx="104" cy="98" rx="7" ry="8" fill="{FUR}" {o()}/>')
    return svg(body + h + bow + card + paws)


# 4  Book stack: side-on capybara loaf lounging on three books, reading specs, yuzu on head.
def logo4(eye="shiny"):
    books = (
        f'<rect x="14" y="108" width="96" height="14" rx="2" fill="{SAGE}" {o()}/>'
        f'<rect x="22" y="94" width="88" height="14" rx="2" fill="{RUST}" {o()}/>'
        f'<rect x="10" y="80" width="92" height="14" rx="2" fill="{BLUE}" {o()}/>'
        f'<path d="M92 84 L92 90 M96 112 L96 118 M28 98 L28 104" stroke="{PAPER}" stroke-width="3" stroke-linecap="round"/>'
    )
    loaf = (
        f'<path d="M14 80 Q12 48 42 46 L70 46 Q84 46 86 58 L86 80 Z" fill="{FUR}" {o()}/>'
        # little front paws over the edge
        f'<ellipse cx="82" cy="82" rx="7" ry="5" fill="{FUR}" {o()}/>'
    )
    HEAD = "M50 36 Q50 15 70 15 L104 17 Q124 19 124 40 L124 50 Q124 66 108 66 L68 66 Q50 66 50 50 Z"
    eyes = {
        # big round eye with two catchlights
        "shiny": (f'<circle cx="76" cy="31" r="5.2" fill="{INK}"/>'
                  f'<circle cx="77.9" cy="29.1" r="1.9" fill="#fff"/><circle cx="74.3" cy="33" r="0.9" fill="#fff"/>'),
        # happy closed eye, an upturned arc
        "happy": f'<path d="M70.5 33.5 Q76 25.5 81.5 33.5" fill="none" {o(3.5)}/>',
        # content, relaxed closed eye
        "calm": f'<path d="M70.5 29.5 Q76 36 81.5 29.5" fill="none" {o(3.5)}/>',
    }[eye]
    head_side = (
        f''
        # long, rounded box of a head with a blunt snout
        f'<path d="{HEAD}" fill="{FUR}"/>'
        f'<path d="{HEAD}" fill="none" {o()}/>'
        # soft nostril and a little smile at the front
        f'<ellipse cx="117.5" cy="30" rx="2.4" ry="1.7" fill="{NOSE}" transform="rotate(20 117.5 30)"/>'
        f'<path d="M106 53 Q111 59.5 117 54" fill="none" {o(3)}/>'
        # tiny round ear behind the eye
        f'<ellipse cx="57" cy="19" rx="6.5" ry="5.5" fill="{FUR}" {o()}/><ellipse cx="57" cy="19.5" rx="2.4" ry="2" fill="{FUR_DK}"/>'
        # reading specs: lens tint under the eye, rim over it
        f'<circle cx="76" cy="31" r="10.5" fill="{PAPER}" fill-opacity=".45"/>'
        + eyes +
        f'<circle cx="76" cy="31" r="10.5" fill="none" {o()}/>'
        f'<path d="M65.5 30 L52 27" {o()}/>'
        f'<ellipse cx="92" cy="46" rx="6.5" ry="4" fill="{BLUSH}"/>'
    )
    yuzu = (f'<circle cx="86" cy="10" r="9" fill="{YUZU}" {o()}/>'
            f'<path d="M86 1 Q92 -3 96 2 Q90 5 86 1 Z" fill="{SAGE}" {o(3)}/>')
    return svg(f'<g transform="translate(64 64) scale(0.88) translate(-70 -61)">{books + loaf + head_side + yuzu}</g>')


# 5  Window: a classic-Mac window tile in the note-bar navy, Capi peeking up with a pencil in his teeth.
def logo5():
    tile = (f'<rect x="10" y="12" width="104" height="104" rx="8" fill="{PAPER}" {o()}/>'
            f'<path d="M12 14 L112 14 L112 36 L12 36 Z" fill="{NAVY}"/>'
            f'<path d="M10 36 L114 36" {o()}/>'
            f'<path d="M40 21 L104 21 M40 25 L104 25 M40 29 L104 29" stroke="{PAPER}" stroke-width="2" opacity=".6"/>'
            f'<rect x="19" y="19" width="13" height="12" fill="{PAPER}" {o(3)}/>')
    clip = '<clipPath id="win"><rect x="12" y="38" width="100" height="76" rx="6"/></clipPath>'
    pencil = (f'<rect x="30" y="56" width="58" height="9" fill="{MUSTARD}" {o()}/>'
              f'<path d="M88 56 L100 60.5 L88 65 Z" fill="{MUZZLE}" {o()}/>'
              f'<path d="M96 59 L100 60.5 L96 62 Z" fill="{INK}"/>'
              f'<rect x="22" y="56" width="9" height="9" fill="{BLUSH}" {o()}/>')
    peek = (f'<g clip-path="url(#win)">'
            f'<rect x="12" y="98" width="100" height="18" fill="{BLUE_LT}"/>'
            f'<path d="M12 98 L112 98" stroke="{BLUE}" stroke-width="3"/>'
            + place(head(mouth=False) + round_specs(r=12), 46, 0.86) + '</g>')
    # pencil drawn over the muzzle area, inside the clip too
    peek_pencil = f'<g clip-path="url(#win)"><g transform="translate(4 46) scale(0.86) translate(10 4)">{pencil}</g></g>'
    return svg(f'<defs>{clip}</defs>' + tile + peek + peek_pencil + f'<rect x="10" y="12" width="104" height="104" rx="8" fill="none" {o()}/>')


LOGOS = [
    ("Bookworm", "The current idea, redrawn smooth: round specs, reading the blue book.", logo1),
    ("Scholar", "Mortarboard with a gold tassel, round specs and a little shirt collar.", logo2),
    ("Flashcard", "Big specs and a bow tie, proudly holding up a starred card.", logo3),
    ("Book stack", "Side-on capybara loaf on three books, with a yuzu on his head.", logo4),
    ("Window", "A classic-Mac window tile, Capi peeking up with a pencil in his teeth.", logo5),
]

for i, (_, _, fn) in enumerate(LOGOS, 1):
    (OUT / f"logo-{i}.svg").write_text(fn(), encoding="utf-8")
for eye in ("shiny", "happy", "calm"):
    (OUT / f"logo-4-{eye}.svg").write_text(logo4(eye), encoding="utf-8")

rows = []
for i, (name, pitch, _) in enumerate(LOGOS, 1):
    sizes = "".join(f'<img src="logo-{i}.svg" width="{s}" height="{s}">' for s in (16, 32, 64))
    rows.append(f"""<div class="row">
  <div class="big"><img src="logo-{i}.svg" width="192" height="192"></div>
  <div class="meta"><h2>{i}. {name}</h2><p>{pitch}</p>
    <div class="sizes light">{sizes}</div><div class="sizes dark">{sizes}</div>
    <div class="lockup"><img src="logo-{i}.svg" width="56" height="56"><span>Capi’s Deck<small>capiのデッキ</small></span></div>
    <div class="tab"><img src="logo-{i}.svg" width="16" height="16"><span>Today · Capi’s Deck</span></div></div>
</div>""")

(OUT / "sheet.html").write_text(f"""<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body{{margin:0;padding:24px 32px;background:#f1ecdf;font-family:Georgia,serif;color:#2b2620}}
h1{{margin:0 0 16px;font-size:28px}}
.row{{display:flex;gap:24px;align-items:center;padding:12px 0;border-top:2px solid #3a2a20}}
.big{{background:#fff8ea;border:2px solid #3a2a20;padding:8px;line-height:0}}
.meta h2{{margin:0 0 4px;font-size:22px}} .meta p{{margin:0 0 10px;font-size:15px}}
.sizes{{display:inline-flex;gap:16px;align-items:end;padding:10px 14px;border:2px solid #3a2a20;margin-right:12px}}
.lockup{{display:inline-flex;align-items:center;gap:10px;vertical-align:middle;margin-right:12px}}
.lockup span{{font-size:26px;font-weight:600;line-height:1}} .lockup small{{display:block;font-size:15px;font-weight:400;margin-top:4px}}
.tab{{display:inline-flex;align-items:center;gap:8px;vertical-align:middle;background:#dfe3e8;border-radius:8px 8px 0 0;padding:8px 14px;font:13px system-ui;color:#222}}
.light{{background:#f1ecdf}} .dark{{background:#1f1b16}}
</style></head><body><h1>Capi's Deck logo options</h1>{''.join(rows)}</body></html>""", encoding="utf-8")
print("wrote", OUT)
