import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { PumpHandle } from './audio-feed'
import { canRemuxFaststart, freeDiskBytes } from './disk'
import { buildConcatArgs, buildRecordArgs, concatList, type RecordRequest } from './plan'
import { runCommand, stopProcess } from './proc'

export class LiveEncode {
  proc: ChildProcess | null = null
  stderr = ''
  private exitPromise: Promise<number | null> = Promise.resolve(null)
  private stopping = false

  async start(
    ffmpeg: string,
    request: RecordRequest,
    pump: PumpHandle | null,
    log: (line: string) => void,
    options?: { startupTimeoutMs?: number; onUnexpectedExit?: (code: number | null, stderr: string) => void },
  ): Promise<void> {
    const args = buildRecordArgs(request)
    log(`ffmpeg ${args.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ')}`)
    const stdio = pump ? pump.stdio() : (['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'])
    this.stopping = false
    this.stderr = ''
    const proc = spawn(ffmpeg, args, { stdio, windowsHide: true })
    this.proc = proc
    pump?.arm(proc)

    let started = false
    let markStarted: () => void = () => undefined
    const startedPromise = new Promise<'started'>((resolve) => {
      markStarted = () => {
        if (started) return
        started = true
        resolve('started')
      }
    })

    proc.stderr?.on('data', (buf: Buffer) => {
      const chunk = buf.toString()
      this.stderr = (this.stderr + chunk).slice(-12000)
      if (!started && /\bframe=\s*[1-9]\d*/.test(this.stderr)) {
        markStarted()
      }
    })
    proc.stdout?.on('data', () => {
      /* fragment muxer stays quiet; keep the pipe drained */
    })
    this.exitPromise = new Promise((resolve) => {
      let settled = false
      const finish = (code: number | null) => {
        if (settled) return
        settled = true
        resolve(code)
        if (started && !this.stopping) {
          options?.onUnexpectedExit?.(code, this.stderr)
        }
      }
      proc.once('error', (err) => {
        this.stderr = (this.stderr + `\n${err.message}`).slice(-12000)
        finish(-1)
      })
      proc.once('exit', (code) => finish(code))
    })

    const timeoutMs = options?.startupTimeoutMs ?? 5000
    let timer: NodeJS.Timeout | undefined
    const timeoutPromise = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs)
    })

    try {
      const outcome = await Promise.race([
        this.exitPromise.then((code) => ({ kind: 'exited' as const, code })),
        startedPromise.then(() => ({ kind: 'started' as const })),
        timeoutPromise.then(() => ({ kind: 'timeout' as const })),
      ])
      if (outcome.kind === 'exited') {
        throw new Error(compactError(this.stderr) || `ffmpeg 退出 ${outcome.code ?? 'null'}`)
      }
      if (outcome.kind === 'timeout') {
        await this.stop()
        const detail = compactError(this.stderr)
        throw new Error(detail ? `录制启动超时，未收到画面帧\n${detail}` : '录制启动超时，未收到画面帧')
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async stop(): Promise<void> {
    this.stopping = true
    await stopProcess(this.proc)
    this.proc = null
  }
}

export interface RemuxResult {
  mode: 'faststart' | 'rename' | 'concat'
  renamedFrom?: string
}

export async function remuxPreview(
  ffmpeg: string,
  segments: string[],
  previewPath: string,
  options?: { freeBytes?: number | null; headroomBytes?: number },
): Promise<RemuxResult> {
  fs.mkdirSync(path.dirname(previewPath), { recursive: true })
  if (!segments.length) throw new Error('没有可封装的录制片段')
  const valid = segments.filter((file) => fs.existsSync(file) && fs.statSync(file).size > 0)
  if (!valid.length) throw new Error('录制片段为空，未能写入视频数据')
  if (valid.length === 1) {
    const segSize = fs.statSync(valid[0]).size
    const freeBytes = options?.freeBytes !== undefined ? options.freeBytes : freeDiskBytes(path.dirname(previewPath))
    if (!canRemuxFaststart(segSize, freeBytes, options?.headroomBytes)) {
      fs.rmSync(previewPath, { force: true })
      fs.renameSync(valid[0], previewPath)
      return { mode: 'rename', renamedFrom: valid[0] }
    }
    const copied = await runCommand(
      ffmpeg,
      ['-hide_banner', '-y', '-i', valid[0], '-map', '0', '-c', 'copy', '-movflags', '+faststart', previewPath],
      120000,
    )
    if (copied.code !== 0) {
      fs.rmSync(previewPath, { force: true })
      if (fs.existsSync(valid[0]) && /No space left on device|ENOSPC/i.test(copied.stderr)) {
        fs.renameSync(valid[0], previewPath)
        return { mode: 'rename', renamedFrom: valid[0] }
      }
      throw new Error(compactError(copied.stderr) || '封装录制片段失败')
    }
    return { mode: 'faststart' }
  }
  const listFile = path.join(path.dirname(previewPath), 'concat.txt')
  fs.writeFileSync(listFile, concatList(valid))
  const merged = await runCommand(ffmpeg, buildConcatArgs(listFile, previewPath), 180000)
  if (merged.code !== 0) {
    fs.rmSync(previewPath, { force: true })
    throw new Error(compactError(merged.stderr) || '拼接录制片段失败')
  }
  return { mode: 'concat' }
}

export function compactError(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('ffmpeg version') && !line.startsWith('built with') && !line.startsWith('configuration:'))
  return lines.slice(-8).join('\n')
}
