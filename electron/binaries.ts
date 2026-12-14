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

export function resolveFfmpeg(options?: {
  platform?: NodeJS.Platform
  resourcesPath?: string
  roots?: string[]
  exists?: (filePath: string) => boolean
}): string {
  const platform = options?.platform ?? process.platform
  const resourcesPath = options?.resourcesPath ?? (process.resourcesPath || '')
  const roots = options?.roots ?? repoRoots()
  const exists = options?.exists ?? fs.existsSync

  if (platform === 'win32') {
    const candidates = [
      resourcesPath ? path.join(resourcesPath, 'ffmpeg', 'ffmpeg.exe') : '',
      ...roots.map((root) => path.join(root, 'vendor', 'win', 'ffmpeg.exe')),
    ]
    const winFound = pickSpawnableBinary(candidates, exists)
    if (winFound) return winFound
  }
  const found = ffmpegStatic ? unpackAsar(ffmpegStatic as unknown as string) : ''
  if (!found || isInsideAsar(found) || !exists(found)) throw new Error('找不到 ffmpeg 可执行文件')
  return found
}

export function resolveFfprobe(): string {
  const found = unpackAsar(ffprobeStatic.path)
  if (!found || isInsideAsar(found) || !fs.existsSync(found)) throw new Error('找不到 ffprobe 可执行文件')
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
