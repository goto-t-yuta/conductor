#!/usr/bin/env python3
"""
Generates crisp 48x48 pixel-art PNG sprites for ConductorPet ("コンダクターちゃん")
using pure Python stdlib (zlib + struct) so no external dependencies are required.

Outputs:
  Sources/ConductorPetApp/Resources/Sprites/
    idle_0.png .. idle_3.png
    walk_0.png .. walk_3.png
    working_0.png .. working_3.png
    notify_0.png .. notify_3.png
    sleep_0.png .. sleep_3.png
    picked_up_0.png .. picked_up_3.png
    falling_0.png .. falling_3.png
    landing_0.png .. landing_3.png
    menubar_icon.png (36x36 @2x crisp 18x18pt menu bar icon)
    app_icon_512.png (512x512 nearest-neighbor scaled app icon)
"""

from __future__ import annotations

import struct
import sys
import zlib
from pathlib import Path
from typing import Dict, Iterable, List, Tuple

RGBA = Tuple[int, int, int, int]

# --- Tuned anime/chibi pixel-art palette ---
PAL: Dict[str, RGBA] = {
    ".": (0, 0, 0, 0),
    # Selective warm outlines
    "O": (54, 30, 56, 255),       # Main dark plum outline
    "o": (108, 64, 92, 255),      # Soft inner hair/brow accent
    "n": (30, 35, 66, 255),       # Navy outfit dark outline
    # Ground shadow
    "S": (28, 18, 44, 86),        # Soft translucent floor shadow
    "s": (28, 18, 44, 44),        # Outer soft shadow edge
    # Skin & expressions
    "K": (255, 235, 220, 255),    # Fair warm skin base
    "k": (244, 202, 182, 255),    # Soft skin shade (under bangs / neck)
    "B": (255, 152, 178, 255),    # Rosy cheek blush
    "m": (212, 96, 118, 255),     # Mouth line / smile
    "M": (255, 132, 156, 255),    # Happy open mouth pink interior
    # Eyes
    "E": (40, 22, 50, 255),       # Upper eyelash
    "I": (42, 84, 150, 255),      # Deep sapphire upper iris
    "i": (98, 204, 255, 255),     # Bright sky-cyan lower iris
    "W": (255, 255, 255, 255),    # Pure white specular highlight / collar
    # Hair (sakura-milk-tea chestnut)
    "H": (236, 148, 160, 255),    # Main sakura-chestnut hair
    "h": (196, 106, 128, 255),    # Mid hair shading
    "d": (146, 68, 96, 255),      # Deep hair shadow
    "L": (255, 220, 228, 255),    # Glossy angel-ring highlight
    # Ribbons & accents
    "C": (78, 210, 248, 255),     # Conductor cyan hair ribbons & glow
    "c": (36, 144, 200, 255),     # Cyan ribbon shadow
    "R": (255, 88, 134, 255),     # Coral-pink ribbon & alert badge
    "r": (198, 46, 94, 255),      # Coral-pink shadow
    # Outfit (navy conductor uniform + cream blouse)
    "N": (52, 66, 116, 255),      # Navy dress main
    "u": (78, 98, 158, 255),      # Navy dress pleat highlight
    "v": (36, 44, 84, 255),       # Navy dress shadow
    "w": (230, 235, 248, 255),    # Blouse/sock soft shade
    "G": (255, 218, 98, 255),     # Gold button / sparkle star
    "g": (230, 152, 48, 255),     # Gold shadow
    # Shoes
    "P": (92, 44, 74, 255),       # Berry Mary-Jane shoe
    "p": (144, 80, 118, 255),     # Shoe toe highlight
    # Props (laptop, desk cushion, Zzz)
    "A": (222, 230, 244, 255),    # Silver laptop lid light
    "a": (162, 176, 202, 255),    # Silver laptop lid shade / base
    "T": (132, 242, 255, 255),    # Bright glowing cyan screen edge
    "D": (168, 122, 98, 255),     # Cozy mini wooden lap-desk
    "e": (122, 84, 68, 255),      # Lap-desk shadow
    "Z": (124, 154, 246, 255),    # Sleep Zzz fill
    "z": (224, 234, 255, 255),    # Sleep Zzz inner highlight
}


class Canvas:
    def __init__(self, width: int = 48, height: int = 48) -> None:
        self.width = width
        self.height = height
        self.pixels: List[List[RGBA]] = [
            [(0, 0, 0, 0) for _ in range(width)] for _ in range(height)
        ]

    def set(self, x: int, y: int, color: str | RGBA) -> None:
        if 0 <= x < self.width and 0 <= y < self.height:
            rgba = PAL[color] if isinstance(color, str) else color
            if rgba[3] == 0:
                return
            if rgba[3] == 255 or self.pixels[y][x][3] == 0:
                self.pixels[y][x] = rgba
            else:
                sr, sg, sb, sa = rgba
                dr, dg, db, da = self.pixels[y][x]
                a = sa / 255.0
                ia = 1.0 - a
                out_a = min(255, int(sa + da * ia))
                if out_a > 0:
                    r = int((sr * a + dr * (da / 255.0) * ia) / (out_a / 255.0))
                    g = int((sg * a + dg * (da / 255.0) * ia) / (out_a / 255.0))
                    b = int((sb * a + db * (da / 255.0) * ia) / (out_a / 255.0))
                    self.pixels[y][x] = (r, g, b, out_a)

    def hline(self, x1: int, x2: int, y: int, color: str | RGBA) -> None:
        for x in range(min(x1, x2), max(x1, x2) + 1):
            self.set(x, y, color)

    def stamp(self, ox: int, oy: int, rows: Iterable[str]) -> None:
        for dy, row in enumerate(rows):
            for dx, ch in enumerate(row):
                if ch != "." and ch != " ":
                    self.set(ox + dx, oy + dy, PAL[ch])

    def scaled(self, factor: int) -> "Canvas":
        out = Canvas(self.width * factor, self.height * factor)
        for y in range(self.height):
            for x in range(self.width):
                px = self.pixels[y][x]
                if px[3] > 0:
                    for dy in range(factor):
                        for dx in range(factor):
                            out.pixels[y * factor + dy][x * factor + dx] = px
        return out

    def to_png_bytes(self) -> bytes:
        raw = bytearray()
        for row in self.pixels:
            raw.append(0)
            for r, g, b, a in row:
                raw.extend((r, g, b, a))

        def chunk(tag: bytes, data: bytes) -> bytes:
            crc = zlib.crc32(tag + data) & 0xFFFFFFFF
            return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

        ihdr = struct.pack(">IIBBBBB", self.width, self.height, 8, 6, 0, 0, 0)
        idat = zlib.compress(bytes(raw), level=9)
        return (
            b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", idat)
            + chunk(b"IEND", b"")
        )

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(self.to_png_bytes())


# ---------------------------------------------------------------------------
# Refined Chibi Girl Layers (48x48)
# ---------------------------------------------------------------------------

def draw_shadow(c: Canvas, cx: int = 24, y: int = 44, radius: int = 9) -> None:
    c.hline(cx - radius + 2, cx + radius - 2, y, "S")
    c.set(cx - radius + 1, y, "s")
    c.set(cx + radius - 1, y, "s")
    c.hline(cx - radius + 4, cx + radius - 4, y + 1, "s")


def draw_flowing_twintails(
    c: Canvas,
    hx: int,
    hy: int,
    sway: int = 0,
    flare: int = 0,
) -> None:
    """
    Draws fluffy anime twin-tails tied high with cyan ribbons that flare
    outward and cascade gracefully down past her shoulders!
    """
    # Back hair behind neck
    for dy, w in enumerate([12, 14, 14, 12]):
        y = hy + 12 + dy
        c.hline(hx - w // 2, hx + w // 2, y, "d")

    # Left flowing twin-tail (ribbon anchored snug to temple; tail flares gently below)
    left_ribbon = [
        "..OOO.",
        ".OCCcO",
        ".OCcOO",
    ]
    left_locks = [
        ".OOHHhO",
        ".OLHHhO",
        "OOHHhdO",
        "OLHHhdO",
        "OHHhdO.",
        "OHhhdO.",
        "OhhdOO.",
        ".OddO..",
        "..OOO..",
    ]
    c.stamp(hx - 12 + min(0, sway), hy + 5, left_ribbon)
    c.stamp(hx - 13 + sway - min(1, flare), hy + 8, left_locks)

    # Right flowing twin-tail (ribbon anchored snug to temple; zero floating gap!)
    right_ribbon = [
        ".OOO..",
        "OCCcO.",
        "OOcCO.",
    ]
    right_locks = [
        "OHHHhOO",
        "OLHHHhO",
        "OHHHhdO",
        "OHLHhdO",
        ".OHHhdO",
        ".OHhhdO",
        ".OOhddO",
        "..OddO.",
        "..OOO..",
    ]
    c.stamp(hx + 7 + max(0, sway), hy + 5, right_ribbon)
    c.stamp(hx + 7 + sway + min(1, flare), hy + 8, right_locks)


def draw_head(
    c: Canvas,
    hx: int,
    hy: int,
    eyes: str = "open",         # open | blink | wink | focus | sleep
    mouth: str = "smile",       # smile | happy | focus | sleep | mumble
    ahoge_mode: str = "normal", # normal | perk | droop | sway
    screen_glow: bool = False,
) -> None:
    """
    19px-wide rounded chibi head with M-shaped bangs, glossy angel-ring
    highlight, cheek side-locks, rosy blush, and expressive anime eyes.
    """
    # Cute ahoge curl on top
    if ahoge_mode == "perk":
        c.stamp(hx - 1, hy - 4, [
            ".OO.",
            "OHHO",
            ".OHO",
            "..OO",
        ])
    elif ahoge_mode == "droop":
        c.stamp(hx - 1, hy - 2, [
            ".OOOO",
            "OHhhO",
        ])
    elif ahoge_mode == "sway":
        c.stamp(hx, hy - 3, [
            "..OO.",
            ".OHHO",
            ".OHO.",
        ])
    else:
        c.stamp(hx - 1, hy - 3, [
            "..OO.",
            ".OHHO",
            ".OHO.",
        ])

    # Sculpted head with soft M-bangs and no harsh outline dots on forehead
    head_rows = [
        ".....OOOOOOOOO.....",  # 0: crown
        "...OOOHHHHHHHOOO...",  # 1
        "..OOHHHHHHHHHHhOO..",  # 2
        ".OOHLLLHHHHLLLhhOO.",  # 3: glossy angel-ring
        ".OOHHLLLHLLHHHHhOO.",  # 4
        ".OHHHHHHHHHHHHHhdO.",  # 5
        ".OHHHhHHhHHhHHHhdO.",  # 6: M-bangs roots
        ".OHHhkKKhHhkKKhHdO.",  # 7: tapered M-bangs tips + soft skin shadow
        ".OHhkKKKKhKKKKkhdO.",  # 8: center bangs wisp dipping gently
        ".OHoKKKKKKKKKKKoHO.",  # 9: upper eye row
        ".OHoKKKKKKKKKKKoHO.",  # 10
        ".OHoKKKKKKKKKKKoHO.",  # 11
        ".OHdKKKKKKKKKKKdHO.",  # 12: lower eye row
        ".OHdKBBKKKKKBBKdHO.",  # 13: rosy cheeks
        ".OHdKKKKKKKKKKKdHO.",  # 14: mouth row
        ".OOdOkKKKKKKKkOdOO.",  # 15: soft rounded cheek curve
        "..OO.OOkkkkkOO.OO..",  # 16: chin shadow + side-lock tips
        ".......OOOOO.......",  # 17: chin outline
    ]
    c.stamp(hx - 9, hy, head_rows)

    # Soft framing cheek locks
    c.stamp(hx - 8, hy + 13, [
        "OHO",
        "OhO",
        "OdO",
        ".O.",
    ])
    c.stamp(hx + 6, hy + 13, [
        "OhO",
        "OhO",
        "OdO",
        ".O.",
    ])

    # Eyes at y = hy + 9..12
    ey = hy + 9
    if eyes == "open":
        c.stamp(hx - 6, ey, [
            "EEEE",
            ".WII",
            ".Iii",
            ".iii",
        ])
        c.stamp(hx + 2, ey, [
            "EEEE",
            "WII.",
            "Iii.",
            "iii.",
        ])
    elif eyes == "focus":
        c.set(hx - 3, ey - 1, "o")
        c.set(hx + 2, ey - 1, "o")
        c.stamp(hx - 6, ey, [
            ".EEE",
            ".WTI",
            ".Iii",
            ".iii",
        ])
        c.stamp(hx + 2, ey, [
            "EEE.",
            "WTI.",
            "Iii.",
            "iii.",
        ])
    elif eyes == "wink":
        # Cheerful '>' wink on left, sparkly open eye on right
        c.stamp(hx - 6, ey + 1, [
            ".EE.",
            "..EE",
            ".EE.",
        ])
        c.stamp(hx + 2, ey, [
            "EEEE",
            "WII.",
            "Iii.",
            "iii.",
        ])
    elif eyes == "blink":
        # Happy curved '^ ^' smile-blink lashes
        c.stamp(hx - 6, ey + 1, [
            ".EE.",
            "E..E",
        ])
        c.stamp(hx + 2, ey + 1, [
            ".EE.",
            "E..E",
        ])
    elif eyes == "sleep":
        # Calm resting closed lashes
        c.stamp(hx - 6, ey + 2, [
            "E..E",
            ".EE.",
        ])
        c.stamp(hx + 2, ey + 2, [
            "E..E",
            ".EE.",
        ])
    elif eyes == "pinched":
        # Cute flustered-playful '> <' squeezed chibi eyes + extra rosy blush
        c.stamp(hx - 6, ey + 1, [
            ".EE.",
            "..EE",
            ".EE.",
        ])
        c.stamp(hx + 2, ey + 1, [
            ".EE.",
            "EE..",
            ".EE.",
        ])
        c.set(hx - 6, hy + 13, "B")
        c.set(hx + 5, hy + 13, "B")
    elif eyes == "surprised":
        # Wide sparkly surprised eyes while floating/dangling
        c.set(hx - 4, ey - 1, "o")
        c.set(hx + 3, ey - 1, "o")
        c.stamp(hx - 6, ey, [
            ".EE.",
            "EWIE",
            "EIiT",
            ".ii.",
        ])
        c.stamp(hx + 2, ey, [
            ".EE.",
            "EIWE",
            "TiIE",
            ".ii.",
        ])

    # Mouth at y = hy + 14 (clean anime pixel mouths without heavy dark beard outline)
    my = hy + 14
    if mouth == "smile":
        c.set(hx - 1, my, "m")
        c.set(hx, my, "m")
    elif mouth == "happy":
        # Cute bright pink open chibi smile!
        c.set(hx - 1, my - 1, "m")
        c.set(hx, my - 1, "m")
        c.set(hx - 1, my, "M")
        c.set(hx, my, "M")
    elif mouth == "focus":
        c.set(hx - 1, my, "m")
        c.set(hx, my, "m")
    elif mouth == "sleep":
        c.set(hx, my, "m")
    elif mouth == "mumble":
        c.set(hx, my, "M")
    elif mouth == "flustered":
        # Cute wavy cat-like 'w' flustered chibi mouth
        c.set(hx - 2, my, "m")
        c.set(hx - 1, my - 1, "m")
        c.set(hx, my, "M")
        c.set(hx + 1, my - 1, "m")
    elif mouth == "surprised":
        # Tiny cute 'o' mouth during floaty fall
        c.set(hx - 1, my - 1, "m")
        c.set(hx, my - 1, "m")
        c.set(hx - 1, my, "M")
        c.set(hx, my, "m")

    if screen_glow:
        c.set(hx - 5, hy + 14, (175, 244, 255, 95))
        c.set(hx - 4, hy + 15, (175, 244, 255, 80))


def draw_standing_body(
    c: Canvas,
    bx: int,
    by: int,
    skirt_sway: int = 0,
    left_leg_dx: int = 0,
    left_leg_dy: int = 0,
    right_leg_dx: int = 0,
    right_leg_dy: int = 0,
    left_arm: str = "down",
    right_arm: str = "down",
) -> None:
    # Neck
    c.hline(bx - 1, bx + 1, by, "k")

    # Sailor/conductor bodice + coral ribbon + gold button
    torso = [
        "..nWWWWWWn..",
        ".nNuWRRWuNn.",
        ".nNNRrRNuNn.",
        ".nNNr.rNuNn.",
        "..nNNNNuGn..",
        "..nvvNNvvn..",
    ]
    c.stamp(bx - 6, by + 1, torso)

    # Pleated navy A-line skirt with crisp white trim
    sx = bx + skirt_sway
    skirt = [
        "..nNNNNNNn..",
        ".nNuNNuNNun.",
        ".nNuNNuNNun.",
        "nNNvNNvNNuNn",
        "nWWWWWWWWWWn",
        ".nnnnnnnnnn.",
    ]
    c.stamp(sx - 6, by + 7, skirt)

    # Cute compact chibi legs (kept close together for genuine tottering walk!)
    llx = bx - 3 + left_leg_dx
    lly = by + 13 + left_leg_dy
    c.stamp(llx - 1, lly, [
        "OKkO",
        "OWwO",
        "OWwO",
        "OPpO",
        "OPPO",
    ])

    rlx = bx + 2 + right_leg_dx
    rly = by + 13 + right_leg_dy
    c.stamp(rlx - 1, rly, [
        "OKkO",
        "OWwO",
        "OWwO",
        "OPpO",
        "OPPO",
    ])

    # Left arm
    if left_arm == "down":
        c.stamp(bx - 8, by + 2, [
            ".nN",
            "nNN",
            "nNn",
            "nWn",
            "OKO",
            ".O.",
        ])
    elif left_arm == "swing_fwd":
        c.stamp(bx - 9, by + 2, [
            "..nN",
            ".nNN",
            "nNN.",
            "nWn.",
            "OKO.",
        ])
    elif left_arm == "swing_back":
        c.stamp(bx - 7, by + 3, [
            "nN",
            "nN",
            "nW",
            "OK",
        ])
    elif left_arm == "wave_up":
        c.stamp(bx - 10, by - 2, [
            "OKO.",
            "OWn.",
            ".nNn",
            "..nN",
            "..nN",
        ])
    elif left_arm == "wave_mid":
        c.stamp(bx - 11, by - 1, [
            "OKO..",
            ".nWn.",
            "..nNn",
            "...nN",
        ])

    # Right arm
    if right_arm == "down":
        c.stamp(bx + 5, by + 2, [
            "Nu.",
            "NuN",
            "nNn",
            "nWn",
            "OKO",
            ".O.",
        ])
    elif right_arm == "swing_fwd":
        c.stamp(bx + 4, by + 2, [
            "Nu..",
            "NNn.",
            ".NNn",
            ".nWn",
            ".OKO",
        ])
    elif right_arm == "swing_back":
        c.stamp(bx + 5, by + 3, [
            "Nu",
            "Nn",
            "Wn",
            "KO",
        ])
    elif right_arm == "hip":
        c.stamp(bx + 5, by + 2, [
            "Nu..",
            "NuNn",
            ".nNn",
            "OKO.",
        ])
    elif right_arm == "wave_up":
        c.stamp(bx + 5, by - 2, [
            ".OKO",
            ".nWO",
            "nNn.",
            "Nu..",
            "Nu..",
        ])
    elif right_arm == "wave_mid":
        c.stamp(bx + 5, by - 1, [
            "..OKO",
            ".nWn.",
            "nNn..",
            "Nu...",
        ])


# ---------------------------------------------------------------------------
# 5 Required Animation States (4 frames each)
# ---------------------------------------------------------------------------

def build_idle_frames() -> List[Canvas]:
    frames: List[Canvas] = []
    configs = [
        (0, 0, 0, "open",  "normal"),
        (1, 0, 1, "open",  "sway"),
        (1, 0, 0, "blink", "normal"),
        (0, -1, 0, "open", "normal"),
    ]
    for dy, sway, flare, eyes, ahoge in configs:
        c = Canvas(48, 48)
        draw_shadow(c, cx=24, y=44, radius=9)
        hx, hy = 24, 8 + dy
        draw_flowing_twintails(c, hx, hy, sway=sway, flare=flare)
        draw_standing_body(c, bx=24, by=26 + dy)
        draw_head(c, hx, hy, eyes=eyes, mouth="smile", ahoge_mode=ahoge)
        frames.append(c)
    return frames


def build_walk_frames() -> List[Canvas]:
    """Cute tottering chibi walk (legs alternate neatly without wide splits)."""
    frames: List[Canvas] = []
    # (body_dy, l_dx, l_dy, r_dx, r_dy, l_arm, r_arm, tail_sway, tail_flare, skirt_sway, ahoge)
    steps = [
        ( 0, -1, -1,  1,  0, "swing_back", "swing_fwd", 1, 1,  0, "sway"),
        (-1,  0,  0,  0, -1, "down",       "down",      1, 0,  0, "perk"),
        ( 0,  0,  0, -1, -1, "swing_fwd",  "swing_back", 1, 1,  1, "sway"),
        (-1,  0, -1,  0,  0, "down",       "down",      1, 0,  0, "normal"),
    ]
    for dy, ldx, ldy, rdx, rdy, larm, rarm, tsway, tflare, ssway, ahoge in steps:
        c = Canvas(48, 48)
        draw_shadow(c, cx=24, y=44, radius=9)
        hx, hy = 24, 8 + dy
        draw_flowing_twintails(c, hx, hy, sway=tsway, flare=tflare)
        draw_standing_body(
            c,
            bx=24,
            by=26 + dy,
            skirt_sway=ssway,
            left_leg_dx=ldx,
            left_leg_dy=ldy,
            right_leg_dx=rdx,
            right_leg_dy=rdy,
            left_arm=larm,
            right_arm=rarm,
        )
        draw_head(c, hx, hy, eyes="open", mouth="smile", ahoge_mode=ahoge)
        frames.append(c)
    return frames


def build_working_frames() -> List[Canvas]:
    """
    Cozy seated laptop work pose: mini wooden lap-desk right in front of her,
    connected arms typing on the keyboard, silver laptop with glowing cyan edge
    & cute emblem, plus floating pixel activity sparkles!
    """
    frames: List[Canvas] = []
    for idx in range(4):
        c = Canvas(48, 48)
        draw_shadow(c, cx=24, y=44, radius=13)

        bob = 1 if idx == 2 else 0
        hx, hy = 26, 10 + bob
        draw_flowing_twintails(c, hx, hy, sway=1 if idx % 2 else 0, flare=1)

        # Seated bodice & skirt behind desk
        by = 28 + bob
        torso_sit = [
            "..nWWWWWWn..",
            ".nNuWRRWuNn.",
            ".nNNRrRNuNn.",
            ".nNNr.rNuNn.",
            ".nNNNNNNuGn.",
            "nNuNNuNNuNNn",
            "nNuNNuNNuNNn",
            "nWWWWWWWWWWn",
            ".nnnnnnnnnn.",
        ]
        c.stamp(hx - 6, by, torso_sit)

        # Connected knees/socks/shoes tucked neatly right under skirt hem (no gap!)
        c.stamp(hx - 1, 36 + bob, [
            "OKkO.OKkO",
            "OWwO.OWwO",
            "OWwO.OWwO",
            "OPpO.OPpO",
            "OPPO.OPPO",
        ])

        # Connected sleeves reaching forward toward keyboard
        l_arm_y = 32 if (idx % 2 == 0) else 33
        r_arm_y = 33 if (idx % 2 == 0) else 32
        c.stamp(18, l_arm_y, [
            ".nNN",
            "nWn.",
            "OKO.",
        ])
        c.stamp(22, r_arm_y, [
            "..nNN",
            ".nWn.",
            ".OKO.",
        ])

        # Head leaning gently over screen
        eyes_mode = "blink" if idx == 3 else "focus"
        draw_head(
            c,
            hx,
            hy,
            eyes=eyes_mode,
            mouth="smile" if idx == 2 else "focus",
            ahoge_mode="perk" if idx == 2 else "normal",
            screen_glow=True,
        )

        # Cozy mini wooden desk + silver laptop directly in front (x = 9..26, y = 32..43)
        laptop_and_desk = [
            ".OOOOOOOOOO......",
            ".OAAAAAAAaTO.....",
            ".OAAACAaAaTO.....",
            ".OAAACCAaATO.....",
            ".OAAAAAAAaTO.....",
            "..OAAAAAAaO......",
            "..OOOOOOOOOOOOOO.",
            ".ODDDDDDDDDDDDDeO",
            ".OeeeeeeeeeeeeeeO",
            "..OO..........OO.",
            "..OO..........OO.",
        ]
        c.stamp(9, 32, laptop_and_desk)

        # Crisp outlined floating pixel code/sparkle icons above laptop
        if idx == 0:
            c.stamp(9, 25, [
                ".O.",
                "OCO",
                ".O.",
            ])
        elif idx == 1:
            c.stamp(8, 23, [
                "..O..",
                ".OCO.",
                "OCTCO",
                ".OCO.",
                "..O..",
            ])
        elif idx == 2:
            c.stamp(10, 21, [
                ".O...",
                "OGO..",
                ".O.O.",
                "..OCO",
                "...O.",
            ])
        else:
            c.stamp(9, 24, [
                "..O..",
                ".OGO.",
                "..O..",
            ])

        frames.append(c)
    return frames


def build_notify_frames() -> List[Canvas]:
    """
    'Pikon!' alert animation: cheerful hop + wave + high-contrast coral-red
    notification badge with crisp white '!' mark and golden sparkle!
    """
    frames: List[Canvas] = []
    poses = [
        (-2, "wave_up",  "open", "happy",  0, True),
        (-3, "wave_mid", "open", "happy", -1, True),
        (-1, "wave_up",  "open", "smile",  0, False),
        ( 0, "wave_mid", "wink", "happy",  1, False),
    ]
    for jump_dy, l_arm, eyes, mouth, badge_dy, rays in poses:
        c = Canvas(48, 48)
        shadow_r = 7 if jump_dy <= -2 else 9
        draw_shadow(c, cx=22, y=44, radius=shadow_r)

        hx, hy = 22, 8 + jump_dy
        draw_flowing_twintails(c, hx, hy, sway=0, flare=2 if jump_dy < 0 else 1)
        draw_standing_body(
            c,
            bx=22,
            by=26 + jump_dy,
            left_leg_dy=-1 if jump_dy < 0 else 0,
            right_leg_dy=-1 if jump_dy <= -2 else 0,
            left_arm=l_arm,
            right_arm="hip",
        )
        draw_head(c, hx, hy, eyes=eyes, mouth=mouth, ahoge_mode="perk")

        # High-contrast coral-pink badge with crisp white '!' + speech pointer
        bx, by = 36, 4 + badge_dy
        badge = [
            "..OOOOOO..",
            ".ORRRRRRO.",
            "ORRRWWRRRO",
            "ORRRWWRRRO",
            "ORRRWWRRRO",
            "ORRRRRRRRO",
            "ORrrWWrRRO",
            ".OrrrrrrO.",
            ".OOrrrrOO.",
            ".O.OOOO...",
        ]
        c.stamp(bx, by, badge)
        if rays:
            c.set(bx - 2, by + 1, "G")
            c.set(bx + 10, by + 1, "G")
            c.set(bx + 4, by - 2, "G")

        frames.append(c)
    return frames


def build_sleep_frames() -> List[Canvas]:
    """
    Cozy Dock nap animation with outlined Zzz bubbles visible on both light
    and dark desktop wallpapers.
    """
    frames: List[Canvas] = []
    small_z = [
        "OOOOOO",
        "OzzzzO",
        "..OzZO",
        ".OzZOO",
        "OZZZZO",
        "OOOOOO",
    ]
    big_z = [
        "OOOOOOO",
        "OzzzzzO",
        "..OOzZO",
        ".OOzZOO",
        "OOzZOO.",
        "OZZZZZO",
        "OOOOOOO",
    ]

    for idx in range(4):
        c = Canvas(48, 48)
        draw_shadow(c, cx=24, y=44, radius=11)

        breath = 1 if idx in (1, 2) else 0
        hx, hy = 24, 13 + breath
        draw_flowing_twintails(c, hx, hy, sway=0, flare=0)

        by = 31 + breath
        seated = [
            "..nWWWWWWn..",
            ".nNuWRRWuNn.",
            ".nNNRrRNuNn.",
            ".nNuNNNNuNn.",
            "nNNuNNuNNuNn",
            "nNuNNuNNuNNn",
            "nWWWWWWWWWWn",
            ".nnnnnnnnnn.",
        ]
        c.stamp(hx - 6, by, seated)
        c.stamp(hx - 7, 38 + breath, [
            "OKO......OKO",
            "OWO......OWO",
            "OPpO....OPpO",
            "OPPO....OPPO",
        ])
        c.stamp(hx - 3, by + 4, [
            "OKO..OKO",
        ])

        draw_head(
            c,
            hx,
            hy,
            eyes="sleep",
            mouth="mumble" if idx == 2 else "sleep",
            ahoge_mode="droop",
        )

        if idx == 0:
            c.stamp(35, 13, small_z)
        elif idx == 1:
            c.stamp(34, 15, small_z)
            c.stamp(39, 7, big_z)
        elif idx == 2:
            c.stamp(35, 12, small_z)
            c.stamp(40, 4, big_z)
        else:
            c.stamp(39, 5, small_z)

        frames.append(c)
    return frames


def draw_upward_floating_twintails(
    c: Canvas,
    hx: int,
    hy: int,
    lift: int = 0,
) -> None:
    """
    Draws twin-tails streaming upward with gentle air resistance while she
    floats downward after being released.
    """
    for dy, w in enumerate([12, 13, 12]):
        y = hy + 12 + dy
        c.hline(hx - w // 2, hx + w // 2, y, "d")

    left_ribbon = [
        "..OOO.",
        ".OCCcO",
        ".OCcOO",
    ]
    left_up_locks = [
        ".OOO...",
        "OLHhO..",
        "OLHHhO.",
        "OHHHhdO",
        ".OHHHhd",
        "..OHhhO",
        "...OOO.",
    ]
    c.stamp(hx - 12, hy + 5, left_ribbon)
    c.stamp(hx - 16, hy + 1 - lift, left_up_locks)

    right_ribbon = [
        ".OOO..",
        "OCCcO.",
        "OOcCO.",
    ]
    right_up_locks = [
        "...OOO.",
        "..OHhLO",
        ".OHHHLO",
        "OdhHHHO",
        "dhHHHO.",
        "OhhHO..",
        ".OOO...",
    ]
    c.stamp(hx + 7, hy + 5, right_ribbon)
    c.stamp(hx + 10, hy + 1 - lift, right_up_locks)


def build_picked_up_frames() -> List[Canvas]:
    """
    Pinched & dangling ('つまみ上げ / ジタバタ') animation:
    Held gently from above so she dangles in mid-air without a baked floor
    shadow, kicking her little legs and flailing her arms with cute '> <'
    and surprised-blushing expressions!
    """
    frames: List[Canvas] = []
    # (bx, by, l_dx, l_dy, r_dx, r_dy, l_arm, r_arm, tail_sway, skirt_sway, eyes, mouth, ahoge)
    poses = [
        (23, 25, -1, -2,  1,  1, "wave_up",  "wave_mid",  1, -1, "pinched",   "flustered", "perk"),
        (24, 24,  0,  1,  1, -2, "wave_mid", "wave_up",   0,  0, "surprised", "happy",     "sway"),
        (25, 25, -1,  0,  1, -2, "wave_up",  "wave_mid", -1,  1, "pinched",   "flustered", "perk"),
        (24, 24, -1, -2,  0,  1, "wave_mid", "wave_up",   0,  0, "pinched",   "happy",     "sway"),
    ]
    for idx, (bx, by, ldx, ldy, rdx, rdy, larm, rarm, tsway, ssway, eyes, mouth, ahoge) in enumerate(poses):
        c = Canvas(48, 48)
        hx, hy = bx, by - 18
        draw_flowing_twintails(c, hx, hy, sway=tsway, flare=2)
        draw_standing_body(
            c,
            bx=bx,
            by=by,
            skirt_sway=ssway,
            left_leg_dx=ldx,
            left_leg_dy=ldy,
            right_leg_dx=rdx,
            right_leg_dy=rdy,
            left_arm=larm,
            right_arm=rarm,
        )
        draw_head(c, hx, hy, eyes=eyes, mouth=mouth, ahoge_mode=ahoge)

        # Subtle pixel motion/flutter lines around her wiggling limbs & head
        if idx % 2 == 0:
            c.set(hx - 13, hy + 2, "C")
            c.set(hx - 14, hy + 3, "T")
            c.set(bx + 9, by + 15, "C")
        else:
            c.set(hx + 13, hy + 2, "C")
            c.set(hx + 14, hy + 3, "T")
            c.set(bx - 9, by + 15, "C")

        frames.append(c)
    return frames


def build_falling_frames() -> List[Canvas]:
    """
    Floaty gravity descent ('ふわっと落下') animation:
    Twin-tails stream upward, A-line pleated skirt billows softly like a
    little parachute, and arms balance outward.
    """
    frames: List[Canvas] = []
    configs = [
        (0, 0, "wave_mid",  "wave_mid",  "surprised", "surprised"),
        (1, 1, "swing_fwd", "swing_fwd", "surprised", "surprised"),
        (0, 1, "wave_mid",  "wave_mid",  "open",      "surprised"),
        (1, 0, "swing_fwd", "swing_fwd", "surprised", "smile"),
    ]
    for idx, (bob, lift, larm, rarm, eyes, mouth) in enumerate(configs):
        c = Canvas(48, 48)
        hx, hy = 24, 7 + bob
        by = 25 + bob
        draw_upward_floating_twintails(c, hx, hy, lift=lift)
        draw_standing_body(
            c,
            bx=24,
            by=by,
            skirt_sway=0,
            left_leg_dx=0,
            left_leg_dy=-1 + (idx % 2),
            right_leg_dx=0,
            right_leg_dy=-(idx % 2),
            left_arm=larm,
            right_arm=rarm,
        )
        # Billowing parachute skirt flare on outer hem
        c.stamp(17, by + 9, [
            "nN",
            "nW",
            ".n",
        ])
        c.stamp(30, by + 9, [
            "un",
            "Wn",
            "n.",
        ])
        draw_head(c, hx, hy, eyes=eyes, mouth=mouth, ahoge_mode="perk")

        # Gentle downward air-stream sparkles above
        if idx in (0, 2):
            c.set(14, 6, "T")
            c.set(34, 8, "C")
        else:
            c.set(15, 8, "C")
            c.set(33, 5, "T")

        frames.append(c)
    return frames


def build_landing_frames() -> List[Canvas]:
    """
    Soft touchdown & happy recovery ('着地リアクション') animation:
    Cushioned knee-bend crouch with pixel dust/star puffs -> cheerful wave!
    """
    frames: List[Canvas] = []
    # (dy, shadow_r, l_arm, r_arm, eyes, mouth, ahoge, flare)
    steps = [
        ( 2, 11, "swing_fwd", "swing_fwd", "pinched", "flustered", "droop",  2),
        ( 1, 10, "down",      "down",      "open",    "smile",     "normal", 1),
        (-1,  8, "wave_up",   "hip",       "wink",    "happy",     "perk",   1),
        ( 0,  9, "down",      "down",      "open",    "smile",     "normal", 0),
    ]
    for idx, (dy, shadow_r, larm, rarm, eyes, mouth, ahoge, flare) in enumerate(steps):
        c = Canvas(48, 48)
        draw_shadow(c, cx=24, y=44, radius=shadow_r)
        hx, hy = 24, 8 + dy
        by = 26 + dy
        draw_flowing_twintails(c, hx, hy, sway=0, flare=flare)
        draw_standing_body(
            c,
            bx=24,
            by=by,
            left_leg_dy=-1 if dy > 0 else 0,
            right_leg_dy=-1 if dy > 0 else 0,
            left_arm=larm,
            right_arm=rarm,
        )
        draw_head(c, hx, hy, eyes=eyes, mouth=mouth, ahoge_mode=ahoge)

        # Touchdown puff & celebratory star sparkle
        if idx == 0:
            c.stamp(11, 42, [
                ".W.",
                "WsW",
            ])
            c.stamp(34, 42, [
                ".W.",
                "WsW",
            ])
        elif idx == 1:
            c.set(10, 41, "W")
            c.set(37, 41, "W")
            c.set(12, 20, "G")
        elif idx == 2:
            c.stamp(9, 17, [
                ".O.",
                "OGO",
                ".O.",
            ])
            c.set(36, 14, "G")

        frames.append(c)
    return frames


def build_menubar_icon() -> Canvas:
    """Crisp 18x18 pixel face with flowing twin-tails -> 36x36 @2x Retina."""
    c = Canvas(18, 18)
    icon = [
        ".......OO.........",
        "......OHHO........",
        "....OOOOOOOO......",
        "...OHHHHHHHhO.....",
        "..OHLLHHHHLLhO....",
        ".OCCOHHHHHHhOCCO..",
        "OHHhOHkKKKKkHOHHhO",
        "OHdOOKIEKKIEKOOdHO",
        ".OO.OKiKKKKiKO.OO.",
        "....OKBKKKKBKO....",
        "....OKKKmmKKKO....",
        ".....OOkkkkOO.....",
        ".......OOOO.......",
        ".....nWWRRWWn.....",
        "....nNNNNNNNNn....",
        "....nWWWWWWWWn....",
    ]
    c.stamp(0, 1, icon)
    return c.scaled(2)


def build_contact_sheet(groups: Dict[str, List[Canvas]], scale: int = 3) -> Canvas:
    states = [
        "idle",
        "walk",
        "working",
        "notify",
        "sleep",
        "picked_up",
        "falling",
        "landing",
    ]
    cell = 48 * scale
    pad = 12
    cols = 4
    rows = len(states)
    sheet = Canvas(cols * (cell + pad) + pad, rows * (cell + pad) + pad)
    bg_a = (245, 243, 252, 255)
    bg_b = (234, 230, 246, 255)
    for y in range(sheet.height):
        for x in range(sheet.width):
            sheet.pixels[y][x] = bg_a if ((x // 12 + y // 12) % 2 == 0) else bg_b

    for r, st in enumerate(states):
        for col, frame in enumerate(groups[st]):
            sc = frame.scaled(scale)
            ox = pad + col * (cell + pad)
            oy = pad + r * (cell + pad)
            for yy in range(sc.height):
                for xx in range(sc.width):
                    px = sc.pixels[yy][xx]
                    if px[3] > 0:
                        sheet.set(ox + xx, oy + yy, px)
    return sheet


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    out_dir = root / "native" / "desktop-pet" / "Sources" / "ConductorPetApp" / "Resources" / "Sprites"
    out_dir.mkdir(parents=True, exist_ok=True)

    groups: Dict[str, List[Canvas]] = {
        "idle": build_idle_frames(),
        "walk": build_walk_frames(),
        "working": build_working_frames(),
        "notify": build_notify_frames(),
        "sleep": build_sleep_frames(),
        "picked_up": build_picked_up_frames(),
        "falling": build_falling_frames(),
        "landing": build_landing_frames(),
    }

    for state, frames in groups.items():
        for i, frame in enumerate(frames):
            frame.save(out_dir / f"{state}_{i}.png")

    build_menubar_icon().save(out_dir / "menubar_icon.png")

    app_icon = Canvas(512, 512)
    hero = groups["notify"][0].scaled(10)
    ox = (512 - hero.width) // 2
    oy = (512 - hero.height) // 2
    for y in range(hero.height):
        for x in range(hero.width):
            if hero.pixels[y][x][3] > 0:
                app_icon.pixels[oy + y][ox + x] = hero.pixels[y][x]
    app_icon.save(out_dir / "app_icon_512.png")

    if "--contact-sheet" in sys.argv:
        idx = sys.argv.index("--contact-sheet")
        sheet_path = Path(sys.argv[idx + 1])
        build_contact_sheet(groups, scale=3).save(sheet_path)
        print(f"Saved contact sheet: {sheet_path}")

    print(f"Generated {sum(len(v) for v in groups.values())} sprite frames + icons in {out_dir}")


if __name__ == "__main__":
    main()
