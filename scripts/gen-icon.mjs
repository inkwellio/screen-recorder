import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const buildDir = path.join(root, 'build')
const srcPng = path.join(buildDir, 'icon.png')
const outIco = path.join(buildDir, 'icon.ico')
const publicIconPng = path.join(root, 'public', 'icon.png')

if (!fs.existsSync(srcPng)) {
  console.error(`Missing ${srcPng}. Generate or restore build/icon.png before running npm run icons.`)
  process.exit(1)
}

const pyScript = `
import os, sys
from PIL import Image

src, out_ico, pub_png = sys.argv[1:4]
im = Image.open(src).convert("RGBA")
sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
im.save(out_ico, format="ICO", sizes=sizes)
os.makedirs(os.path.dirname(pub_png), exist_ok=True)
im.resize((128, 128), Image.Resampling.LANCZOS).save(pub_png, format="PNG")
`

let syncedWithPillow = false
for (const cmd of [
  { bin: 'python', prefix: [] },
  { bin: 'py', prefix: ['-3'] },
]) {
  const res = spawnSync(cmd.bin, [...cmd.prefix, '-c', pyScript, srcPng, outIco, publicIconPng], {
    encoding: 'utf8',
  })
  if (res.status === 0) {
    syncedWithPillow = true
    break
  }
}

if (syncedWithPillow) {
  console.log('synced build/icon.ico (16..256) and public/icon.png from build/icon.png')
} else {
  // Fallback: wrap build/icon.png as a PNG-compressed single-entry ICO without touching build/icon.png.
  const image = fs.readFileSync(srcPng)
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(1, 4)
  const entry = Buffer.alloc(16)
  entry[0] = 0
  entry[1] = 0
  entry[2] = 0
  entry[3] = 0
  entry.writeUInt16LE(1, 4)
  entry.writeUInt16LE(32, 6)
  entry.writeUInt32LE(image.length, 8)
  entry.writeUInt32LE(22, 12)
  fs.writeFileSync(outIco, Buffer.concat([header, entry, image]))
  console.log('Pillow unavailable; wrapped build/icon.png into single-entry build/icon.ico')
}
