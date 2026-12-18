#!/usr/bin/env node
/* Generates Android native seasonal/festival launcher icons and splash drawables for all 16
 * calendar-driven GymOn logos in public/gymon-logos/.
 *
 * Outputs inside android/app/src/main/res/:
 *   drawable-nodpi/gymon_logo_<snake_id>.png               all 16 logos copied verbatim
 *   mipmap-anydpi-v26/ic_gymon_<snake_id>{,_round}.xml     adaptive icons for the 15 seasonal logos
 *   mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_gymon_<snake_id>{,_round}.png
 *   values/gymon_icons.xml                                 adaptive background colours (#0c0e12)
 *
 * Usage: node scripts/generate-gymon-icons.mjs
 *        node scripts/generate-gymon-icons.mjs --check */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const RES = 'android/app/src/main/res'

export const CALENDAR_LOGO_IDS = [
  'default',
  'christmas',
  'new-year',
  'valentines-day',
  'independence-day',
  'halloween',
  'eid',
  'mahashivratri',
  'holi',
  'raksha-bandhan',
  'ganesh-chaturthi',
  'navratri',
  'diwali',
  'winter',
  'summer',
  'monsoon',
]

export const SEASONAL_LOGO_IDS = CALENDAR_LOGO_IDS.filter(id => id !== 'default')

export const LEGACY_SIZES = {
  mdpi: 48,
  hdpi: 72,
  xhdpi: 96,
  xxhdpi: 144,
  xxxhdpi: 192,
}

export const ADAPTIVE_BG = '#0c0e12'

export const toSnakeId = id => id.replace(/-/g, '_')

export const toAliasName = id => (
  id === 'default'
    ? 'IconDefault'
    : 'IconGymon' + id.split('-').map(p => p[0].toUpperCase() + p.slice(1)).join('')
)

const adaptiveXml = snake => `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by scripts/generate-gymon-icons.mjs. -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_gymon_${snake}_background" />
    <foreground>
        <inset android:drawable="@drawable/gymon_logo_${snake}" android:inset="16.7%" />
    </foreground>
</adaptive-icon>
`

const colorsXml = () => `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by scripts/generate-gymon-icons.mjs: behind each seasonal launcher icon. -->
<resources>
    <color name="gymon_splash_background">${ADAPTIVE_BG}</color>
${SEASONAL_LOGO_IDS.map(id => `    <color name="ic_gymon_${toSnakeId(id)}_background">${ADAPTIVE_BG}</color>`).join('\n')}
</resources>
`

export function expectedStaticFiles() {
  const out = []
  for (const id of CALENDAR_LOGO_IDS) {
    const snake = toSnakeId(id)
    out.push([
      `${RES}/drawable-nodpi/gymon_logo_${snake}.png`,
      () => readFileSync(join(ROOT, `public/gymon-logos/${id}.png`)),
    ])
  }
  for (const id of SEASONAL_LOGO_IDS) {
    const snake = toSnakeId(id)
    out.push([`${RES}/mipmap-anydpi-v26/ic_gymon_${snake}.xml`, () => Buffer.from(adaptiveXml(snake))])
    out.push([`${RES}/mipmap-anydpi-v26/ic_gymon_${snake}_round.xml`, () => Buffer.from(adaptiveXml(snake))])
  }
  out.push([`${RES}/values/gymon_icons.xml`, () => Buffer.from(colorsXml())])
  return out
}

export function expectedLegacyPngPaths() {
  const out = []
  for (const id of SEASONAL_LOGO_IDS) {
    const snake = toSnakeId(id)
    for (const dpi of Object.keys(LEGACY_SIZES)) {
      out.push(`${RES}/mipmap-${dpi}/ic_gymon_${snake}.png`)
      out.push(`${RES}/mipmap-${dpi}/ic_gymon_${snake}_round.png`)
    }
  }
  return out
}

function renderLegacyPngs({ check = false } = {}) {
  const py = [
    'import json, os, sys',
    'from io import BytesIO',
    'from PIL import Image, ImageDraw',
    'cfg = json.loads(sys.argv[1])',
    'root, res_dir, check = cfg["root"], cfg["res"], cfg["check"]',
    'sizes = cfg["sizes"]',
    'bg_rgb = (12, 14, 18)',
    'masks = {}',
    'for dpi, px in sizes.items():',
    '    m = Image.new("L", (px * 4, px * 4), 0)',
    '    ImageDraw.Draw(m).ellipse((0, 0, px * 4 - 1, px * 4 - 1), fill=255)',
    '    masks[dpi] = m.resize((px, px), Image.Resampling.LANCZOS)',
    'bad = []',
    'for item in cfg["logos"]:',
    '    src_path = os.path.join(root, "public", "gymon-logos", item["id"] + ".png")',
    '    src = Image.open(src_path).convert("RGBA")',
    '    bg = Image.new("RGBA", src.size, bg_rgb + (255,))',
    '    comp = Image.alpha_composite(bg, src).convert("RGB")',
    '    for dpi, px in sizes.items():',
    '        sq = comp.resize((px, px), Image.Resampling.LANCZOS)',
    '        rd = Image.composite(sq.convert("RGBA"), Image.new("RGBA", (px, px), (0, 0, 0, 0)), masks[dpi])',
    '        for suffix, img in [("", sq), ("_round", rd)]:',
    '            rel = os.path.join(res_dir, f"mipmap-{dpi}", f"ic_gymon_{item[\'snake\']}{suffix}.png")',
    '            out_path = os.path.join(root, rel)',
    '            buf = BytesIO()',
    '            img.save(buf, format="PNG", optimize=True)',
    '            data = buf.getvalue()',
    '            if check:',
    '                if not os.path.exists(out_path) or open(out_path, "rb").read() != data:',
    '                    bad.append(rel)',
    '            else:',
    '                os.makedirs(os.path.dirname(out_path), exist_ok=True)',
    '                with open(out_path, "wb") as f:',
    '                    f.write(data)',
    'if bad:',
    '    print("\\n".join(bad), file=sys.stderr)',
    '    sys.exit(1)',
  ].join('\n')

  const payload = JSON.stringify({
    root: ROOT,
    res: RES,
    check,
    sizes: LEGACY_SIZES,
    logos: SEASONAL_LOGO_IDS.map(id => ({ id, snake: toSnakeId(id) })),
  })
  execFileSync('python3', ['-c', py, payload], { stdio: 'inherit' })
}

export function run({ check = false } = {}) {
  const bad = []
  for (const [rel, make] of expectedStaticFiles()) {
    const p = join(ROOT, rel)
    const buf = make()
    if (check) {
      if (!existsSync(p) || !readFileSync(p).equals(buf)) bad.push(rel)
      continue
    }
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, buf)
  }
  if (bad.length) {
    console.error('gymon seasonal icons out of date (run node scripts/generate-gymon-icons.mjs):\n  ' + bad.join('\n  '))
    process.exit(1)
  }
  renderLegacyPngs({ check })
  console.log(check ? 'gymon seasonal icons up to date' : 'gymon seasonal icons written')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  run({ check: process.argv.includes('--check') })
}
