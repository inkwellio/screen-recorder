import fs from 'fs'
import path from 'path'
import type { LogCategory, LogLevel } from '../shared/types'

export const LOG_MAX_BYTES = 5 * 1024 * 1024
export const LOG_MAX_ARCHIVES = 5

export interface FfmpegStats {
  frames?: number
  fps?: number
  bitrateKbps?: number
  dupFrames?: number
  dropFrames?: number
  speed?: number
}

function lastMatch(text: string, pattern: RegExp): number | undefined {
  let matched: number | undefined
  for (const m of text.matchAll(pattern)) {
    const num = Number(m[1])
    if (Number.isFinite(num)) matched = num
  }
  return matched
}

/** Extracts final encoding stats (frames, fps, bitrate, dup/drop, speed) from FFmpeg stderr. */
export function parseFfmpegStats(stderr: string): FfmpegStats {
  if (!stderr) return {}
  const stats: FfmpegStats = {}
  const frames = lastMatch(stderr, /\bframe=\s*(\d+)/g)
  const fps = lastMatch(stderr, /\bfps=\s*([\d.]+)/g)
  const bitrateKbps = lastMatch(stderr, /\bbitrate=\s*([\d.]+)\s*kbits\/s/g)
  const dupFrames = lastMatch(stderr, /\bdup=\s*(\d+)/g)
  const dropFrames = lastMatch(stderr, /\bdrop=\s*(\d+)/g)
  const speed = lastMatch(stderr, /\bspeed=\s*([\d.]+)x/g)
  if (frames !== undefined) stats.frames = frames
  if (fps !== undefined) stats.fps = fps
  if (bitrateKbps !== undefined) stats.bitrateKbps = bitrateKbps
  if (dupFrames !== undefined) stats.dupFrames = dupFrames
  if (dropFrames !== undefined) stats.dropFrames = dropFrames
  if (speed !== undefined) stats.speed = speed
  return stats
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return '"[unserializable]"'
  }
}

class FileSink {
  private bytesWritten = 0
  private pending: string[] = []
  private drainPromise: Promise<void> | null = null

  constructor(
    private readonly filePath: string,
    private readonly maxBytes: number,
    private readonly maxArchives: number,
  ) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    try {
      this.bytesWritten = fs.statSync(filePath).size
    } catch {
      this.bytesWritten = 0
    }
  }

  private archivePath(n: number): string {
    const ext = path.extname(this.filePath)
    const base = this.filePath.slice(0, this.filePath.length - ext.length)
    return `${base}.${n}${ext}`
  }

  private rotateIfNeeded(incomingBytes: number): void {
    if (this.bytesWritten <= 0 || this.bytesWritten + incomingBytes <= this.maxBytes) return
    try {
      fs.rmSync(this.archivePath(this.maxArchives), { force: true })
      for (let i = this.maxArchives - 1; i >= 1; i -= 1) {
        const src = this.archivePath(i)
        if (fs.existsSync(src)) fs.renameSync(src, this.archivePath(i + 1))
      }
      if (fs.existsSync(this.filePath)) fs.renameSync(this.filePath, this.archivePath(1))
      this.bytesWritten = 0
    } catch {
      /* keep logging even if rotation hits a transient OS lock */
    }
  }

  append(chunk: string): void {
    this.pending.push(chunk)
    if (!this.drainPromise) {
      this.drainPromise = this.drain().finally(() => {
        this.drainPromise = null
        if (this.pending.length) this.append('')
      })
    }
  }

  private async drain(): Promise<void> {
    while (this.pending.length) {
      const batch = this.pending.splice(0).join('')
      if (!batch) continue
      const bytes = Buffer.byteLength(batch, 'utf8')
      this.rotateIfNeeded(bytes)
      try {
        await fs.promises.appendFile(this.filePath, batch, 'utf8')
        this.bytesWritten += bytes
      } catch {
        /* logging must never crash the app */
      }
    }
  }

  async flush(): Promise<void> {
    while (this.drainPromise || this.pending.length) {
      if (this.drainPromise) await this.drainPromise
      else break
    }
  }

  flushSync(): void {
    if (!this.pending.length) return
    const batch = this.pending.splice(0).join('')
    if (!batch) return
    const bytes = Buffer.byteLength(batch, 'utf8')
    this.rotateIfNeeded(bytes)
    try {
      fs.appendFileSync(this.filePath, batch, 'utf8')
      this.bytesWritten += bytes
    } catch {
      /* ignore */
    }
  }
}

export interface AppLogger {
  dir: string
  textFile: string
  eventsFile: string
  runId: string
  log: (line: string, level?: LogLevel) => void
  event: (category: LogCategory, event: string, data?: Record<string, unknown>, level?: LogLevel) => void
  flush: () => Promise<void>
  flushSync: () => void
}

export function createLogger(
  dir: string,
  options?: { maxBytes?: number; maxArchives?: number; mirrorConsole?: boolean; runId?: string },
): AppLogger {
  const resolvedDir = path.resolve(dir)
  const textFile = path.join(resolvedDir, 'lightrec.log')
  const eventsFile = path.join(resolvedDir, 'events.jsonl')
  const maxBytes = options?.maxBytes ?? LOG_MAX_BYTES
  const maxArchives = options?.maxArchives ?? LOG_MAX_ARCHIVES
  const mirrorConsole = options?.mirrorConsole ?? true
  const runId = options?.runId ?? `${Date.now().toString(36)}-${process.pid}`

  const textSink = new FileSink(textFile, maxBytes, maxArchives)
  const eventsSink = new FileSink(eventsFile, maxBytes, maxArchives)

  const writeLine = (line: string, level: LogLevel = 'info') => {
    const formatted = `[${new Date().toISOString()}] [${level.toUpperCase()}] ${line}`
    if (mirrorConsole) {
      if (level === 'error') console.error(formatted)
      else if (level === 'warn') console.warn(formatted)
      else console.log(formatted)
    }
    textSink.append(`${formatted}\n`)
  }

  const writeEvent = (category: LogCategory, event: string, data?: Record<string, unknown>, level: LogLevel = 'info') => {
    const record = {
      ts: new Date().toISOString(),
      runId,
      level,
      category,
      event,
      ...(data ? { data } : {}),
    }
    eventsSink.append(`${safeJsonStringify(record)}\n`)
    const summary = data ? ` ${safeJsonStringify(data)}` : ''
    writeLine(`[${category}:${event}]${summary}`, level)
  }

  return {
    dir: resolvedDir,
    textFile,
    eventsFile,
    runId,
    log: writeLine,
    event: writeEvent,
    async flush() {
      await Promise.all([textSink.flush(), eventsSink.flush()])
    },
    flushSync() {
      textSink.flushSync()
      eventsSink.flushSync()
    },
  }
}
