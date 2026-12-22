const fs = require('fs')
const path = require('path')

/** electron-builder Arch enum: 0 ia32, 1 x64, 3 arm64. */
function archName(arch) {
  if (arch === 3 || arch === 'arm64') return 'arm64'
  if (arch === 0 || arch === 'ia32') return 'ia32'
  return 'x64'
}

function walk(dir, visit) {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, visit)
    else visit(full)
  }
}

function chmodIfExists(file) {
  if (fs.existsSync(file)) fs.chmodSync(file, 0o755)
}

function resourcesDir(context) {
  const appOutDir = context.appOutDir
  if (context.electronPlatformName === 'darwin') {
    const appName = context.packager.appInfo.productFilename
    return path.join(appOutDir, `${appName}.app`, 'Contents', 'Resources')
  }
  return path.join(appOutDir, 'resources')
}

function pruneFfprobe(resources, platform, arch) {
  const root = path.join(resources, 'app.asar.unpacked', 'node_modules', 'ffprobe-static', 'bin')
  if (!fs.existsSync(root)) return
  const keepPlatform = platform === 'win32' ? 'win32' : platform === 'darwin' ? 'darwin' : 'linux'
  for (const plat of fs.readdirSync(root)) {
    const platDir = path.join(root, plat)
    if (!fs.statSync(platDir).isDirectory()) continue
    if (plat !== keepPlatform) {
      fs.rmSync(platDir, { recursive: true, force: true })
      continue
    }
    for (const item of fs.readdirSync(platDir)) {
      if (item !== arch) fs.rmSync(path.join(platDir, item), { recursive: true, force: true })
    }
  }
}

function assertNoForeignBinaries(resources, platform) {
  const offenders = []
  walk(resources, (file) => {
    const base = path.basename(file).toLowerCase()
    if (platform !== 'win32' && base.endsWith('.exe')) offenders.push(file)
    if (platform === 'win32' && (base === 'ffmpeg' || base === 'ffprobe') && !file.includes(`${path.sep}win32${path.sep}`)) {
      offenders.push(file)
    }
  })
  if (offenders.length) {
    throw new Error(`Packaged app contains binaries for another platform:\n${offenders.join('\n')}`)
  }
}

exports.default = async function afterPack(context) {
  const platform = context.electronPlatformName
  const arch = archName(context.arch)
  const resources = resourcesDir(context)
  pruneFfprobe(resources, platform, arch)

  const unpacked = path.join(resources, 'app.asar.unpacked', 'node_modules')
  chmodIfExists(path.join(unpacked, 'ffmpeg-static', platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'))
  const ffprobeName = platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
  const ffprobePlatform = platform === 'win32' ? 'win32' : platform === 'darwin' ? 'darwin' : 'linux'
  chmodIfExists(path.join(unpacked, 'ffprobe-static', 'bin', ffprobePlatform, arch, ffprobeName))
  if (platform === 'win32') chmodIfExists(path.join(resources, 'ffmpeg', 'ffmpeg.exe'))

  assertNoForeignBinaries(resources, platform)
}
