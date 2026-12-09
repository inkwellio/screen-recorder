import fs from 'fs'
import path from 'path'
import ffmpegStatic from 'ffmpeg-static'
import ffprobeStatic from 'ffprobe-static'

export function unpackAsar(binaryPath: string): string {
  if (binaryPath.includes('app.asar')) return binaryPath.replace('app.asar', 'app.asar.unpacked')
  return binaryPath
}

export function resolveFfmpeg(): string {
  if (process.platform === 'win32') {
    const candidates = [
      path.join(__dirname, '../../vendor/win/ffmpeg.exe'),
      path.join(process.resourcesPath || '', 'ffmpeg', 'ffmpeg.exe'),
    ]
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) return candidate
    }
  }
  const found = unpackAsar(ffmpegStatic as unknown as string)
  if (!found || !fs.existsSync(found)) throw new Error('找不到 ffmpeg 可执行文件')
  return found
}

export function resolveFfprobe(): string {
  const found = unpackAsar(ffprobeStatic.path)
  if (!found || !fs.existsSync(found)) throw new Error('找不到 ffprobe 可执行文件')
  return found
}

export function resolveAudioHelper(resourcesPath: string, appPath: string): string | null {
  const candidates = [
    path.join(resourcesPath, 'audio', 'lightrec-audio.exe'),
    path.join(appPath, 'native', 'audio', 'lightrec-audio.exe'),
    path.join(__dirname, '../../native/audio/lightrec-audio.exe'),
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null
}
