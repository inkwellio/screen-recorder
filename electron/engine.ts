import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { PumpHandle } from './audio-feed'
import { buildConcatArgs, buildRecordArgs, concatList, type RecordRequest } from './plan'
import { runCommand, stopProcess } from './proc'

export class LiveEncode {
  proc: ChildProcess | null = null
  stderr = ''
  private exitPromise: Promise<number | null> = Promise.resolve(null)

  async start(ffmpeg: string, request: RecordRequest, pump: PumpHandle | null, log: (line: string) => void): Promise<void> {
    const args = buildRecordArgs(request)
    log(`ffmpeg ${args.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ')}`)
    const stdio = pump ? pump.stdio() : (['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'])
    const proc = spawn(ffmpeg, args, { stdio, windowsHide: true })
    this.proc = proc
    pump?.arm(proc)
    proc.stderr?.on('data', (buf: Buffer) => {
      this.stderr = (this.stderr + buf.toString()).slice(-12000)
    })
    proc.stdout?.on('data', () => {
      /* fragment muxer stays quiet; keep the pipe drained */
    })
    this.exitPromise = new Promise((resolve) => {
      proc.once('exit', (code) => resolve(code))
    })
    const early = await Promise.race([
      this.exitPromise.then((code) => ({ failed: true as const, code })),
      new Promise<{ failed: false }>((resolve) => setTimeout(() => resolve({ failed: false }), 1100)),
    ])
    if (early.failed) throw new Error(compactError(this.stderr) || `ffmpeg 退出 ${early.code ?? 'null'}`)
  }

  async stop(): Promise<void> {
    await stopProcess(this.proc)
    this.proc = null
  }
}

export async function remuxPreview(ffmpeg: string, segments: string[], previewPath: string): Promise<void> {
  fs.mkdirSync(path.dirname(previewPath), { recursive: true })
  if (!segments.length) throw new Error('没有可封装的录制片段')
  if (segments.length === 1) {
    const copied = await runCommand(
      ffmpeg,
      ['-hide_banner', '-y', '-i', segments[0], '-c', 'copy', '-movflags', '+faststart', previewPath],
      120000,
    )
    if (copied.code !== 0) fs.copyFileSync(segments[0], previewPath)
    return
  }
  const listFile = path.join(path.dirname(previewPath), 'concat.txt')
  fs.writeFileSync(listFile, concatList(segments))
  const merged = await runCommand(ffmpeg, buildConcatArgs(listFile, previewPath), 180000)
  if (merged.code !== 0) throw new Error(compactError(merged.stderr) || '拼接录制片段失败')
}

export function compactError(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('ffmpeg version') && !line.startsWith('built with') && !line.startsWith('configuration:'))
  return lines.slice(-8).join('\n')
}
