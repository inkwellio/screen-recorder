import fs from 'fs'
import path from 'path'
import ffmpegStatic from 'ffmpeg-static'
import ffprobeStatic from 'ffprobe-static'

export function isInsideAsar(filePath: string): boolean {
  return /\.asar([/\\]|$)/i.test(filePath)
}

export function unpackAsar(binaryPath: string): string {
  return binaryPath.replace(/app\.asar(?=[/\\]|$)/i, 'app.asar.unpacked')
}

export function pickSpawnableBinary(
  candidates: Array<string | null | undefined>,
  exists: (filePath: string) => boolean = fs.existsSync,
): string | null {
  for (const candidate of candidates) {
    if (candidate && !isInsideAsar(candidate) && exists(candidate)) return candidate
  }
  return null
}

/**
 * Directories that may hold the repo's vendor/ folder: next to the compiled
 * output (dist-electron/electron → ../..) or next to the sources (electron → ..).
 */
function repoRoots(): string[] {
  return [path.join(__dirname, '../..'), path.join(__dirname, '..')]
}

function ffmpegStaticName(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
}

function unpackedModuleBinary(resourcesPath: string, moduleName: string, relative: string): string {
  return resourcesPath ? path.join(resourcesPath, 'app.asar.unpacked', 'node_modules', moduleName, relative) : ''
}

export function resolveFfmpeg(options?: {
  platform?: NodeJS.Platform
  resourcesPath?: string
  roots?: string[]
  exists?: (filePath: string) => boolean
  ffmpegStaticPath?: string | null
}): string {
  const platform = options?.platform ?? process.platform
  const resourcesPath = options?.resourcesPath ?? (process.resourcesPath || '')
  const roots = options?.roots ?? repoRoots()
  const exists = options?.exists ?? fs.existsSync
  const staticPath = options?.ffmpegStaticPath !== undefined ? options.ffmpegStaticPath : (ffmpegStatic as unknown as string | null)

  const candidates: string[] = []
  if (platform === 'win32') {
    candidates.push(
      resourcesPath ? path.join(resourcesPath, 'ffmpeg', 'ffmpeg.exe') : '',
      ...roots.map((root) => path.join(root, 'vendor', 'win', 'ffmpeg.exe')),
    )
  }
  if (staticPath) candidates.push(unpackAsar(staticPath))
  candidates.push(unpackedModuleBinary(resourcesPath, 'ffmpeg-static', ffmpegStaticName(platform)))
  const found = pickSpawnableBinary(candidates, exists)
  if (!found) throw new Error('找不到 ffmpeg 可执行文件')
  return found
}

export function resolveFfprobe(options?: {
  platform?: NodeJS.Platform
  arch?: string
  resourcesPath?: string
  exists?: (filePath: string) => boolean
  ffprobeStaticPath?: string | null
}): string {
  const platform = options?.platform ?? process.platform
  const arch = options?.arch ?? process.arch
  const resourcesPath = options?.resourcesPath ?? (process.resourcesPath || '')
  const exists = options?.exists ?? fs.existsSync
  const staticPath = options?.ffprobeStaticPath !== undefined ? options.ffprobeStaticPath : ffprobeStatic.path
  const binary = platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
  const folder = platform === 'win32' ? 'win32' : platform === 'darwin' ? 'darwin' : 'linux'
  const candidates = [
    staticPath ? unpackAsar(staticPath) : '',
    unpackedModuleBinary(resourcesPath, 'ffprobe-static', path.join('bin', folder, arch, binary)),
  ]
  const found = pickSpawnableBinary(candidates, exists)
  if (!found) throw new Error('找不到 ffprobe 可执行文件')
  return found
}

export function resolveAudioHelper(
  resourcesPath: string,
  appPath: string,
  exists: (filePath: string) => boolean = fs.existsSync,
): string | null {
  const candidates = [
    resourcesPath ? path.join(resourcesPath, 'audio', 'lightrec-audio.exe') : '',
    appPath ? path.join(appPath, 'native', 'audio', 'lightrec-audio.exe') : '',
    ...repoRoots().map((root) => path.join(root, 'native', 'audio', 'lightrec-audio.exe')),
  ]
  return pickSpawnableBinary(candidates, exists)
}
