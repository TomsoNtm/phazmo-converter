"""
SoundDrop Multi-Size Windows .ico & Tauri Icon Pipeline v4 (Vibrant Flagship Presence)
- 128x128 & 256x256: Rich teal-to-amber obsidian studio gradient tile + bold, luminous,
  high-saturation ASCII CD (electric tangerine #ff8c38, pure white #ffffff, rich cyan-teal #3ec2c8)
  with subtle neon-studio bloom so it stands out alongside Steam, Spotify, and Discord.
- 16x16..64x64: Balanced medium-vibrant teal + fiery tangerine + pure white tilted (+21 deg) 3D CD
  on the exact same rich teal-obsidian tile — eye-catching without harsh neon glare.
"""
import io
import math
import os
import struct
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = r"c:\Users\tom\Downloads\soundcloud"
ICONS_DIR = os.path.join(ROOT, "src-tauri", "icons")
PREVIEW_SHEET = r"C:\Users\tom\.gemini\antigravity\brain\e9d2a144-51d2-4621-a09d-184ea1164e14\multisize_icon_preview.png"


def load_bold_mono(size: int):
    for path in [
        r"C:\Windows\Fonts\CascadiaMono.ttf",
        r"C:\Windows\Fonts\consolab.ttf",
        r"C:\Windows\Fonts\courbd.ttf",
    ]:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                pass
    return ImageFont.load_default()


def make_vibrant_studio_bg(size: int) -> Image.Image:
    """Clean, pure neutral dark charcoal background — zero corner color washes."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 255))
    px = img.load()
    c1 = (24, 25, 29)
    c2 = (11, 12, 15)
    for y in range(size):
        t = y / (size - 1)
        r = int(c1[0] + (c2[0] - c1[0]) * t)
        g = int(c1[1] + (c2[1] - c1[1]) * t)
        b = int(c1[2] + (c2[2] - c1[2]) * t)
        for x in range(size):
            px[x, y] = (r, g, b, 255)
    return img


def build_vibrant_ascii_master(size: int = 512) -> Image.Image:
    bg = make_vibrant_studio_bg(size)

    disc = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(disc)
    cx, cy = size * 0.5, size * 0.5
    tilt_rad = math.radians(21.0)
    cos_t, sin_t = math.cos(tilt_rad), math.sin(tilt_rad)
    rx = size * 0.435
    ry = rx * 0.74

    # Slightly bolder, chunkier grid (25 cols) so every character has vibrant presence
    cell_x = size / 25.5
    cell_y = cell_x * 1.15
    font = load_bold_mono(int(cell_y * 1.02))

    cols = int(size / cell_x) + 1
    rows = int(size / cell_y) + 1
    ramp_hi = ["@", "%", "#", "*"]
    ramp_mid = ["#", "*", "+", "="]
    ramp_lo = ["=", "+", ":", "."]

    for row in range(rows):
        py = (row + 0.5) * cell_y
        dy = py - cy
        for col_i in range(cols):
            px = (col_i + 0.5) * cell_x
            dx = px - cx
            lx = dx * cos_t - dy * sin_t
            ly = dx * sin_t + dy * cos_t
            r = math.hypot(lx / rx, ly / ry)
            if r > 1.0 or r < 0.20:
                continue

            ang = math.atan2(dy, dx)
            sheen = (0.5 + 0.5 * math.cos(2.0 * ang)) ** 2.0
            groove = 0.5 + 0.5 * math.sin(r * 22.0)
            is_rim = r > 0.87
            is_hub = r < 0.31

            if is_rim and sheen < 0.55:
                ch = "+" if sheen > 0.26 else "="
                col = (255, 146, 56, 255)
            elif sheen > 0.62:
                idx = min(3, int((1.0 - sheen) * 7.0 + groove * 1.3))
                ch = ramp_hi[idx]
                col = (255, 250, 245, 255)  # pure crisp white-ivory highlights
            elif sheen > 0.32 or is_hub:
                idx = min(3, int((0.62 - sheen) * 9.0 + groove * 1.2))
                ch = ramp_mid[max(0, idx)]
                col = (255, 138, 48, 255)  # electric tangerine-amber
            else:
                idx = min(3, int((0.32 - sheen) * 9.0 + groove * 1.1))
                ch = ramp_lo[max(0, idx)]
                # Vivid, clean cyan-teal grooves (clearly visible & vibrant!)
                col = (66, 204, 212, int(215 + sheen * 120))

            draw.text((px, py), ch, font=font, fill=col, anchor="mm")

    # Subtle luminous bloom behind the ASCII glyphs so the disc glows like a flagship icon
    bloom = disc.filter(ImageFilter.GaussianBlur(6))
    bloom_alpha = bloom.split()[3].point(lambda a: int(a * 0.42))
    bloom.putalpha(bloom_alpha)
    comp = Image.alpha_composite(bg, bloom)
    comp = Image.alpha_composite(comp, disc)

    # Crisp dark circular center hole with vibrant tangerine inner ring
    hd = ImageDraw.Draw(comp)
    hole_r = int(size * 0.068)
    hd.ellipse([cx - hole_r, cy - hole_r, cx + hole_r, cy + hole_r], fill=(12, 16, 20, 255))
    hd.ellipse([cx - hole_r, cy - hole_r, cx + hole_r, cy + hole_r], outline=(255, 142, 52, 220), width=3)

    # Subtle neutral metallic rim (zero colored glow around box)
    rim = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    rd = ImageDraw.Draw(rim)
    rd.rounded_rectangle([7, 7, size - 8, size - 8], radius=108, outline=(120, 124, 134, 95), width=3)
    comp = Image.alpha_composite(comp, rim)

    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([6, 6, size - 6, size - 6], radius=108, fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(comp, (0, 0), mask)
    return out


def build_tilted_3d_small(target_size: int) -> Image.Image:
    """
    Balanced medium-vibrant teal + fiery tangerine + crisp white tilted (+21 deg) 3D CD
    on the exact same rich teal-to-amber studio tile.
    """
    ss = 6
    s = target_size * ss
    m = max(1, int(s * 0.03))
    rad = int(s * 0.24)

    img = make_vibrant_studio_bg(s)

    disc = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    px = disc.load()
    cx, cy = s * 0.5, s * 0.5
    tilt_rad = math.radians(21.0)
    cos_t, sin_t = math.cos(tilt_rad), math.sin(tilt_rad)
    rx = s * 0.425
    ry = rx * 0.74

    for y in range(s):
        dy = y - cy
        for x in range(s):
            dx = x - cx
            lx = dx * cos_t - dy * sin_t
            ly = dx * sin_t + dy * cos_t
            r = math.hypot(lx / rx, ly / ry)
            if r > 1.0:
                continue

            if r < 0.20:
                px[x, y] = (12, 16, 20, 255)
                continue
            if r < 0.32:
                # Vibrant tangerine center hub
                px[x, y] = (255, 138, 48, 255)
                continue

            ang = math.atan2(dy, dx)
            sheen = (0.5 + 0.5 * math.cos(2.0 * ang)) ** 2.2
            groove = 0.91 + 0.09 * math.sin(r * 24.0)

            if sheen > 0.64:
                cr = int(min(255, 252 * groove))
                cg = int(min(255, 246 * groove))
                cb = int(min(255, 240 * groove))
            elif sheen > 0.34:
                t = (sheen - 0.34) / 0.30
                cr = int((244 + 10 * t) * groove)
                cg = int((132 + 64 * t) * groove)
                cb = int((46 + 98 * t) * groove)
            else:
                # Golden middle: rich, tasteful cyan-teal (vibrant & clear, not harsh neon!)
                t = sheen / 0.34
                cr = int((36 + 34 * t) * groove)
                cg = int((104 + 44 * t) * groove)
                cb = int((114 + 42 * t) * groove)

            if r > 0.92:
                cr = min(255, cr + 30)
                cg = min(255, cg + 22)
                cb = min(255, cb + 14)

            px[x, y] = (cr, cg, cb, 255)

    img = Image.alpha_composite(img, disc)

    rim = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    rd = ImageDraw.Draw(rim)
    rd.rounded_rectangle([m, m, s - m - 1, s - m - 1], radius=rad, outline=(120, 124, 134, 95), width=max(2, ss))
    img = Image.alpha_composite(img, rim)

    mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(mask).rounded_rectangle([m, m, s - m - 1, s - m - 1], radius=rad, fill=255)
    out = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)

    return out.resize((target_size, target_size), Image.Resampling.LANCZOS)


def write_multisize_ico(frames: list[Image.Image], out_path: str):
    png_blobs = []
    for im in frames:
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        png_blobs.append((im.width, im.height, buf.getvalue()))

    count = len(png_blobs)
    header = struct.pack("<HHH", 0, 1, count)
    offset = 6 + 16 * count
    entries = bytearray()
    data = bytearray()

    for w, h, blob in png_blobs:
        bw = 0 if w >= 256 else w
        bh = 0 if h >= 256 else h
        entries += struct.pack("<BBBBHHII", bw, bh, 0, 0, 1, 32, len(blob), offset)
        data += blob
        offset += len(blob)

    with open(out_path, "wb") as f:
        f.write(header)
        f.write(entries)
        f.write(data)


def main():
    os.makedirs(ICONS_DIR, exist_ok=True)
    ascii_master = build_vibrant_ascii_master(512)

    f16 = build_tilted_3d_small(16)
    f24 = build_tilted_3d_small(24)
    f32 = build_tilted_3d_small(32)
    f48 = build_tilted_3d_small(48)
    f64 = build_tilted_3d_small(64)
    f128 = ascii_master.resize((128, 128), Image.Resampling.LANCZOS)
    f256 = ascii_master.resize((256, 256), Image.Resampling.LANCZOS)

    f32.save(os.path.join(ICONS_DIR, "32x32.png"), "PNG")
    f128.save(os.path.join(ICONS_DIR, "128x128.png"), "PNG")
    f256.save(os.path.join(ICONS_DIR, "128x128@2x.png"), "PNG")

    ico_path = os.path.join(ICONS_DIR, "icon.ico")
    write_multisize_ico([f16, f24, f32, f48, f64, f128, f256], ico_path)

    sheet = Image.new("RGBA", (620, 320), (12, 12, 16, 255))
    sheet.paste(f256, (24, 32), f256)
    sd = ImageDraw.Draw(sheet)
    sd.rounded_rectangle([304, 48, 592, 136], radius=14, fill=(24, 25, 30, 255), outline=(60, 62, 70, 255))
    sheet.paste(f64, (324, 60), f64)
    sheet.paste(f48, (408, 68), f48)
    sheet.paste(f32, (476, 76), f32)
    sheet.paste(f24, (526, 80), f24)
    sheet.paste(f16, (564, 84), f16)
    sheet.paste(f32.resize((128, 128), Image.Resampling.NEAREST), (324, 160), f32.resize((128, 128), Image.Resampling.NEAREST))
    sheet.paste(f16.resize((64, 64), Image.Resampling.NEAREST), (476, 192), f16.resize((64, 64), Image.Resampling.NEAREST))
    sheet.save(PREVIEW_SHEET, "PNG")
    print(f"V4 VIBRANT ICONS BUILT: {ico_path} ({os.path.getsize(ico_path)} bytes)")


if __name__ == "__main__":
    main()
