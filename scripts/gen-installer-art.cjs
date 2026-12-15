// Renders the NSIS installer artwork (paper theme) with Electron as 24-bit BMPs, one per display
// scaling level, into build/installer-art/ together with art.nsh, which picks the right one at runtime.
// Run: npm run installer-art  (CommonJS: Electron runs this file directly)
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const self = __filename
const root = path.resolve(__dirname, '..')
const buildDir = path.join(root, 'build')

// Started with plain node: re-run this file inside Electron, which does the rendering.
if (!process.versions.electron) {
  const run = spawnSync(require('electron'), [self], { stdio: 'inherit' })
  process.exit(run.status ?? 1)
}

const { app, BrowserWindow } = require('electron')

const PAPER = '#f7f4ec'
const INK = '#2a251e'
const MUTED = '#6a6356'
const FAINT = '#9c9483'
const VERMILION = '#c8412f'
const DOTS = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='6' height='6'%3E%3Crect x='2' y='0' width='2' height='2' fill='%23ebe6da'/%3E%3C/svg%3E\")"
// Inlined: a page loaded from a data: URL may not read file:// images.
const ICON = `data:image/png;base64,${fs.readFileSync(path.join(buildDir, 'icon.png')).toString('base64')}`
const FONT = '"Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif'

// Installer image controls measured at 100% scaling (Microsoft YaHei UI 9pt dialogs). They grow with
// the display scaling, so every image is rendered once per scaling level and the installer shows
// the one that fits at 1:1 (build/installer.nsh). Stretching a bitmap is what made it blurry.
const SIDEBAR = { width: 191, height: 410 }
const HEADER = { width: 175, height: 74 }
const SCALES = [100, 125, 150, 175, 200, 250, 300]
// Extra pixels on the right and bottom, so a control a pixel or two larger than predicted is still
// covered; the installer clips the image back to the control's size.
const SLACK = 4

const page = (body, style) => `<!doctype html><html><head><meta charset="utf-8"><style>
  * { margin: 0; box-sizing: border-box; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: ${PAPER}; font-family: ${FONT}; color: ${INK}; -webkit-font-smoothing: antialiased; }
  ${style}
</style></head><body>${body}</body></html>`

/** Dot grid drawn in whole device pixels so it stays sharp at every scale. */
function dots(k) {
  const cell = Math.round(6 * k)
  const dot = Math.max(2, Math.round(2 * k))
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${cell}' height='${cell}'><rect x='${Math.round(2 * k)}' y='0' width='${dot}' height='${dot}' fill='%23ebe6da'/></svg>`
  return `background-image: url("data:image/svg+xml,${svg.replace(/</g, '%3C').replace(/>/g, '%3E')}"); background-size: ${cell}px ${cell}px;`
}

/** k = scale factor; sizes are written in device pixels so nothing is resampled. */
const sidebar = (tagline, k) => {
  const px = (n) => `${Math.round(n * k)}px`
  return page(
    `<div class="wrap">
       <img src="${ICON}" alt="">
       <div class="name">LightRec</div>
       <div class="sub">轻量录屏</div>
       <i class="bar"></i>
       <div class="foot">${tagline}</div>
     </div>`,
    `body { ${dots(k)} }
     .wrap { position: absolute; left: 0; top: 0; width: ${px(SIDEBAR.width)}; height: ${px(SIDEBAR.height)}; display: flex; flex-direction: column; align-items: center; padding-top: ${px(104)}; }
     img { width: ${px(72)}; height: ${px(72)}; border-radius: ${px(16)}; box-shadow: 0 ${px(4)} ${px(12)} rgba(60, 44, 20, 0.18); }
     .name { margin-top: ${px(20)}; font-size: ${px(23)}; line-height: 1.2; font-weight: 700; letter-spacing: 0.01em; }
     .sub { margin-top: ${px(5)}; font-size: ${px(14)}; line-height: 1.3; color: ${MUTED}; letter-spacing: 0.2em; }
     .bar { margin-top: ${px(16)}; width: ${px(24)}; height: ${px(3)}; border-radius: ${px(2)}; background: ${VERMILION}; }
     .foot { position: absolute; bottom: ${px(24)}; font-size: ${px(12)}; color: ${FAINT}; letter-spacing: 0.05em; }`,
  )
}

const header = (k) => {
  const px = (n) => `${Math.round(n * k)}px`
  return page(
    `<div class="wrap"><img src="${ICON}" alt=""></div>`,
    `.wrap { position: absolute; left: 0; top: 0; width: ${px(HEADER.width)}; height: ${px(HEADER.height)}; display: flex; align-items: center; justify-content: flex-end; padding-right: ${px(16)}; }
     img { width: ${px(44)}; height: ${px(44)}; border-radius: ${px(10)}; box-shadow: 0 ${px(2)} ${px(6)} rgba(60, 44, 20, 0.16); }`,
  )
}

/** 24-bit bottom-up BMP from a BGRA buffer (what NSIS's MUI expects). */
function writeBmp(file, width, height, bgra) {
  const rowSize = Math.ceil((width * 3) / 4) * 4
  const imageSize = rowSize * height
  const out = Buffer.alloc(54 + imageSize)
  out.write('BM', 0)
  out.writeUInt32LE(54 + imageSize, 2)
  out.writeUInt32LE(54, 10)
  out.writeUInt32LE(40, 14)
  out.writeInt32LE(width, 18)
  out.writeInt32LE(height, 22)
  out.writeUInt16LE(1, 26)
  out.writeUInt16LE(24, 28)
  out.writeUInt32LE(imageSize, 34)
  out.writeInt32LE(2835, 38)
  out.writeInt32LE(2835, 42)
  for (let y = 0; y < height; y += 1) {
    const src = y * width * 4
    const dst = 54 + (height - 1 - y) * rowSize
    for (let x = 0; x < width; x += 1) {
      out[dst + x * 3] = bgra[src + x * 4]
      out[dst + x * 3 + 1] = bgra[src + x * 4 + 1]
      out[dst + x * 3 + 2] = bgra[src + x * 4 + 2]
    }
  }
  fs.writeFileSync(file, out)
}

async function render(html, width, height, file) {
  const win = new BrowserWindow({ width, height, useContentSize: true, show: false, frame: false, enableLargerThanScreen: true, webPreferences: { offscreen: true } })
  win.setContentSize(width, height)
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  await new Promise((resolve) => setTimeout(resolve, 300))
  const image = await win.webContents.capturePage()
  const size = image.getSize()
  win.destroy()
  // Never resample: a size mismatch means the capture is not 1:1 and the image would be soft.
  if (size.width !== width || size.height !== height) throw new Error(`${file}: captured ${size.width}x${size.height}, expected ${width}x${height}`)
  writeBmp(file, width, height, image.toBitmap())
}

const artDir = path.join(buildDir, 'installer-art')
const KINDS = [
  { kind: 'sidebar', base: SIDEBAR, html: (k) => sidebar('专为 YouTube 创作者', k) },
  { kind: 'unsidebar', base: SIDEBAR, html: (k) => sidebar('感谢使用', k) },
  { kind: 'header', base: HEADER, html: header },
]

/** NSIS: extracts the image for kind K that covers a $R1 x $R2 control to $PLUGINSDIR\lr-K.bmp. */
function nsisPicker() {
  const lines = [
    '; Generated by scripts/gen-installer-art.cjs (npm run installer-art). Do not edit.',
    '; In: $R1 = control width, $R2 = control height (physical pixels). Out: $PLUGINSDIR\\lr-<kind>.bmp',
    '; __FILEDIR__ is expanded where a macro is used, so this folder is captured once, here.',
    '!define LIGHTREC_ART_DIR "${__FILEDIR__}"',
  ]
  for (const { kind, base } of KINDS) {
    lines.push('', `!macro LIGHTREC_ART_${kind.toUpperCase()}`)
    SCALES.forEach((scale, i) => {
      const w = Math.round((base.width * scale) / 100) + SLACK
      const h = Math.round((base.height * scale) / 100) + SLACK
      const file = 'File "/oname=$PLUGINSDIR\\lr-' + kind + '.bmp" "${LIGHTREC_ART_DIR}\\' + kind + '-' + scale + '.bmp"'
      if (i === SCALES.length - 1) lines.push('  ${Else}', '    ' + file, '  ${EndIf}')
      else lines.push('  ' + (i === 0 ? '${If}' : '${ElseIf}') + ' $R1 <= ' + w, '  ${AndIf} $R2 <= ' + h, '    ' + file)
    })
    lines.push('!macroend')
  }
  return '﻿' + lines.join('\r\n') + '\r\n'
}

app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  try {
    fs.mkdirSync(artDir, { recursive: true })
    for (const { kind, base, html } of KINDS) {
      for (const scale of SCALES) {
        const k = scale / 100
        const w = Math.round(base.width * k) + SLACK
        const h = Math.round(base.height * k) + SLACK
        await render(html(k), w, h, path.join(artDir, `${kind}-${scale}.bmp`))
      }
      // The 100% image is also electron-builder's configured default (shown until it is swapped).
      const fallback = { sidebar: 'installerSidebar.bmp', unsidebar: 'uninstallerSidebar.bmp', header: 'installerHeader.bmp' }[kind]
      fs.copyFileSync(path.join(artDir, `${kind}-100.bmp`), path.join(buildDir, fallback))
      console.log(`wrote ${kind}: ${SCALES.map((s) => s + '%').join(' ')}`)
    }
    fs.writeFileSync(path.join(artDir, 'art.nsh'), nsisPicker())
    console.log('wrote build/installer-art/art.nsh')
    app.exit(0)
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
})
