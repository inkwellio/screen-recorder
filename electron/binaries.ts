import fs from 'fs'
import path from 'path'
import ffmpegStatic from 'ffmpeg-static'
import ffprobeStatic from 'ffprobe-static'

export function unpackAsar(binaryPath: string): string {
  if (binaryPath.includes('app.asar')) return binaryPath.replace('app.asar', 'app.asar.unpacked')
  return binaryPath
}

export function resolveFfmpeg(): string {
  const found = unpackAsar(ffmpegStatic as unknown as string)
  if (!found || !fs.existsSync(found)) throw new Error('找不到 ffmpeg-static 可执行文件')
  return found
}

export function resolveFfprobe(): string {
  const found = unpackAsar(ffprobeStatic.path)
  if (!found || !fs.existsSync(found)) throw new Error('找不到 ffprobe 可执行文件')
  return found
}

export function resolveAudioHelper(resourcesPath: string, appPath: string): string | null {
  const candidates = [
    path.join(resourcesPath, 'audio', 'qinglu-audio.exe'),
    path.join(appPath, 'native', 'audio', 'qinglu-audio.exe'),
    path.join(__dirname, '../../native/audio/qinglu-audio.exe'),
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null
}
