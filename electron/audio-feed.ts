import { spawn, type ChildProcess } from 'child_process'
import net from 'net'

/** A byte queue that drops the oldest audio when the consumer falls behind. */
export class ByteQueue {
  private chunks: Buffer[] = []
  private head = 0
  size = 0
  overflows = 0

  constructor(private maxBytes = 4800 * 4) {}

  push(buf: Buffer): void {
    if (!buf.length) return
    this.chunks.push(Buffer.from(buf))
    this.size += buf.length
    if (this.size > this.maxBytes) {
      this.overflows += 1
      this.keepLatest(this.maxBytes)
    }
  }

  /** Drops the oldest buffered audio so at most `maxBytes` (whole 4-byte frames) remain. */
  keepLatest(maxBytes: number): void {
    const target = Math.max(0, maxBytes - (maxBytes % 4))
    let drop = this.size - target
    if (drop <= 0) return
    const rem = (this.size - drop) % 4
    if (rem !== 0) drop = Math.min(this.size, drop + rem)
    while (drop > 0 && this.chunks.length) {
      const front = this.chunks[0]
      const avail = front.length - this.head
      if (avail <= drop) {
        this.chunks.shift()
        this.head = 0
        this.size -= avail
        drop -= avail
      } else {
        this.head += drop
        this.size -= drop
        drop = 0
      }
    }
  }

  read(n: number): Buffer | null {
    if (this.size < n) return null
    const out = Buffer.alloc(n)
    let filled = 0
    while (filled < n) {
      const front = this.chunks[0]
      const avail = front.length - this.head
      const take = Math.min(avail, n - filled)
      front.copy(out, filled, this.head, this.head + take)
      this.head += take
      filled += take
      this.size -= take
      if (this.head >= front.length) {
        this.chunks.shift()
        this.head = 0
      }
    }
    return out
  }

  /** Copies up to `n` bytes (whole 4-byte frames only) into `target`; returns bytes copied. */
  readInto(target: Buffer, n: number): number {
    const want = Math.min(n, this.size - (this.size % 4))
    let filled = 0
    while (filled < want) {
      const front = this.chunks[0]
      const take = Math.min(front.length - this.head, want - filled)
      front.copy(target, filled, this.head, this.head + take)
      this.head += take
      filled += take
      this.size -= take
      if (this.head >= front.length) {
        this.chunks.shift()
        this.head = 0
      }
    }
    return filled
  }

  readStereo(): [number, number] {
    const sample = this.read(4)
    if (!sample) return [0, 0]
    return [sample.readInt16LE(0), sample.readInt16LE(2)]
  }
}

export interface PumpStats {
  ticks: number
  sysUnderflows: number
  micUnderflows: number
  sysTrims: number
  micTrims: number
  sysOverflows: number
  micOverflows: number
  maxTickGapMs: number
}

export interface PumpHandle {
  channels: 2 | 4
  pipe: { kind: 'fd'; fd: number } | { kind: 'named'; path: string }
  systemAlive: boolean
  micAlive: boolean
  stdio(): ['pipe', 'pipe', 'pipe']
  arm(proc: ChildProcess): void
  stats(): PumpStats
  stop(): void
}

export async function startAudioPump(options: {
  helperPath: string
  systemDeviceId: string | null
  micDeviceId: string | null
  log: (line: string) => void
}): Promise<PumpHandle | null> {
  const wantSystem = Boolean(options.systemDeviceId)
  const wantMic = Boolean(options.micDeviceId)
  if (!wantSystem && !wantMic) return null

  const channels: 2 | 4 = wantSystem && wantMic ? 4 : 2
  const pipeName = `lightrec-${process.pid}-${Date.now()}`
  const pipePath = `\\\\.\\pipe\\${pipeName}`
  const sysQ = new ByteQueue()
  const micQ = new ByteQueue()
  const helpers: ChildProcess[] = []
  let systemAlive = !wantSystem
  let micAlive = !wantMic
  let socket: net.Socket | null = null
  let armed = false
  let startedAt = 0
  let writtenFrames = 0
  let timer: NodeJS.Timeout | null = null
  let stopped = false
  const pending: Buffer[] = []
  let corked = false
  const sysScratch = wantSystem ? Buffer.alloc(4800 * 4) : null
  const micScratch = wantMic ? Buffer.alloc(4800 * 4) : null
  let ticks = 0
  let sysUnderflows = 0
  let micUnderflows = 0
  let sysTrims = 0
  let micTrims = 0
  let lastTickAt = 0
  let maxTickGapMs = 0

  const flush = () => {
    if (!socket || corked) return
    while (pending.length && socket) {
      const chunk = pending.shift()
      if (!chunk) break
      const ok = socket.write(chunk)
      if (!ok) {
        corked = true
        socket.once('drain', () => {
          corked = false
          flush()
        })
        return
      }
    }
  }

  const enqueue = (buf: Buffer) => {
    pending.push(buf)
    if (pending.length > 50) pending.splice(0, pending.length - 50)
    flush()
  }

  const tick = () => {
    if (!socket || !startedAt) return
    const now = Date.now()
    const should = Math.floor(((now - startedAt) / 1000) * 48000)
    let need = should - writtenFrames
    if (need <= 0) return
    if (need > 4800) need = 4800
    ticks += 1
    if (lastTickAt > 0) maxTickGapMs = Math.max(maxTickGapMs, now - lastTickAt)
    lastTickAt = now
    const bytes = need * 4
    // Missing samples stay zero (silence) when a source falls behind.
    const sys = sysScratch ? sysScratch.subarray(0, bytes) : null
    const mic = micScratch ? micScratch.subarray(0, bytes) : null
    if (sys) {
      sys.fill(0)
      if (readSmooth(sysQ, sys, undefined, () => { sysTrims += 1 }) < bytes) sysUnderflows += 1
    }
    if (mic) {
      mic.fill(0)
      if (readSmooth(micQ, mic, undefined, () => { micTrims += 1 }) < bytes) micUnderflows += 1
    }
    writtenFrames += need
    enqueue(sys && mic ? interleave(sys, mic, need) : Buffer.from((sys ?? mic)!))
  }

  const begin = () => {
    if (!socket) return
    if (timer) clearInterval(timer)
    sysQ.keepLatest(960 * 4)
    micQ.keepLatest(960 * 4)
    startedAt = Date.now()
    writtenFrames = 0
    ticks = 0
    sysUnderflows = 0
    micUnderflows = 0
    sysTrims = 0
    micTrims = 0
    lastTickAt = 0
    maxTickGapMs = 0
    pending.length = 0
    corked = false
    timer = setInterval(tick, 20)
  }

  const server = net.createServer((accepted) => {
    if (socket && socket !== accepted) {
      try {
        socket.destroy()
      } catch {
        /* previous ffmpeg closed */
      }
    }
    socket = accepted
    accepted.on('error', () => {
      /* ffmpeg closed the pipe */
    })
    if (armed) begin()
    flush()
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(pipePath, () => resolve())
  })

  const spawnOne = (mode: 'loopback' | 'mic', deviceId: string, queue: ByteQueue, mark: 'system' | 'mic') => {
    const child = spawn(options.helperPath, [mode, deviceId || 'default'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    helpers.push(child)
    if (mark === 'system') systemAlive = true
    else micAlive = true
    child.stdout?.on('data', (buf: Buffer) => queue.push(buf))
    child.stderr?.on('data', (buf: Buffer) => options.log(buf.toString().trim()))
    child.on('error', (error) => {
      if (mark === 'system') systemAlive = false
      else micAlive = false
      options.log(`${mode} 采集失败 ${error.message}`)
    })
    child.on('exit', (code) => {
      if (stopped) return
      if (mark === 'system') systemAlive = false
      else micAlive = false
      options.log(`${mode} 采集退出 code=${code ?? 'null'}`)
    })
  }

  if (wantSystem && options.systemDeviceId) spawnOne('loopback', stripPrefix(options.systemDeviceId), sysQ, 'system')
  if (wantMic && options.micDeviceId) spawnOne('mic', stripPrefix(options.micDeviceId), micQ, 'mic')

  await new Promise((resolve) => setTimeout(resolve, 350))

  return {
    channels,
    pipe: { kind: 'named', path: pipePath },
    get systemAlive() {
      return systemAlive
    },
    get micAlive() {
      return micAlive
    },
    stdio(): ['pipe', 'pipe', 'pipe'] {
      return ['pipe', 'pipe', 'pipe']
    },
    arm() {
      armed = true
      if (socket) begin()
    },
    stats(): PumpStats {
      return {
        ticks,
        sysUnderflows,
        micUnderflows,
        sysTrims,
        micTrims,
        sysOverflows: sysQ.overflows,
        micOverflows: micQ.overflows,
        maxTickGapMs,
      }
    },
    stop() {
      stopped = true
      if (timer) clearInterval(timer)
      for (const child of helpers) {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
      }
      try {
        socket?.end()
      } catch {
        /* ignore */
      }
      server.close()
    },
  }
}

function stripPrefix(id: string): string {
  return id.startsWith('dshow:') ? 'default' : id
}

/**
 * Reads a PCM block while gently absorbing clock drift between hardware audio clocks and `Date.now()`:
 * drops 1 stereo frame when buffered audio exceeds `highWaterBytes` (60 ms), and smoothly ramps any brief
 * underflow tail to zero instead of leaving a hard sample step that clicks.
 */
export function readSmooth(queue: ByteQueue, target: Buffer, highWaterBytes = 2880 * 4, onTrim?: () => void): number {
  if (queue.size > highWaterBytes) {
    queue.read(4)
    onTrim?.()
  }
  const copied = queue.readInto(target, target.length)
  if (copied >= 4 && copied < target.length) {
    const lastL = target.readInt16LE(copied - 4)
    const lastR = target.readInt16LE(copied - 2)
    const missingFrames = (target.length - copied) / 4
    const fadeFrames = Math.min(missingFrames, 32)
    for (let i = 0; i < fadeFrames; i += 1) {
      const gain = (fadeFrames - i) / (fadeFrames + 1)
      const off = copied + i * 4
      target.writeInt16LE(Math.round(lastL * gain), off)
      target.writeInt16LE(Math.round(lastR * gain), off + 2)
    }
  }
  return copied
}

/**
 * Builds the PCM block ffmpeg reads. A single stereo source passes through
 * unchanged; two sources become 4 channels per frame (system L/R, mic L/R).
 */
export function interleave(sys: Buffer | null, mic: Buffer | null, frames: number): Buffer {
  if (!sys || !mic) return sys ?? mic ?? Buffer.alloc(frames * 4)
  // One s16 stereo frame is 32 bits; copy directly without intermediate TypedArray allocations.
  const out = Buffer.allocUnsafe(frames * 8)
  for (let i = 0; i < frames; i += 1) {
    const srcOff = i * 4
    const dstOff = i * 8
    out.writeInt32LE(sys.readInt32LE(srcOff), dstOff)
    out.writeInt32LE(mic.readInt32LE(srcOff), dstOff + 4)
  }
  return out
}
