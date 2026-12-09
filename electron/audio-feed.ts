import { spawn, type ChildProcess } from 'child_process'
import net from 'net'

/** A byte queue that drops the oldest audio when the consumer falls behind. */
export class ByteQueue {
  private chunks: Buffer[] = []
  private head = 0
  size = 0

  constructor(private maxBytes = 48000 * 4) {}

  push(buf: Buffer): void {
    if (!buf.length) return
    this.chunks.push(Buffer.from(buf))
    this.size += buf.length
    while (this.size > this.maxBytes && this.chunks.length > 1) {
      const avail = this.chunks[0].length - this.head
      this.size -= avail
      this.chunks.shift()
      this.head = 0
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

  readStereo(): [number, number] {
    const sample = this.read(4)
    if (!sample) return [0, 0]
    return [sample.readInt16LE(0), sample.readInt16LE(2)]
  }
}

export interface PumpHandle {
  channels: 2 | 4
  pipe: { kind: 'fd'; fd: number } | { kind: 'named'; path: string }
  systemAlive: boolean
  micAlive: boolean
  stdio(): ['pipe', 'pipe', 'pipe']
  arm(proc: ChildProcess): void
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
    const should = Math.floor(((Date.now() - startedAt) / 1000) * 48000)
    let need = should - writtenFrames
    if (need <= 0) return
    if (need > 4800) need = 4800
    const frameBytes = channels === 4 ? 8 : 4
    const out = Buffer.alloc(need * frameBytes)
    for (let i = 0; i < need; i += 1) {
      const left = wantSystem ? sysQ.readStereo() : [0, 0]
      const right = wantMic ? micQ.readStereo() : [0, 0]
      const offset = i * frameBytes
      if (channels === 4) {
        out.writeInt16LE(left[0], offset)
        out.writeInt16LE(left[1], offset + 2)
        out.writeInt16LE(right[0], offset + 4)
        out.writeInt16LE(right[1], offset + 6)
      } else if (wantSystem) {
        out.writeInt16LE(left[0], offset)
        out.writeInt16LE(left[1], offset + 2)
      } else {
        out.writeInt16LE(right[0], offset)
        out.writeInt16LE(right[1], offset + 2)
      }
    }
    writtenFrames += need
    enqueue(out)
  }

  const begin = () => {
    if (!socket) return
    if (timer) clearInterval(timer)
    startedAt = Date.now()
    writtenFrames = 0
    pending.length = 0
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

export function writeInterleaved(options: {
  frames: number
  channels: 2 | 4
  readSystem: () => [number, number]
  readMic: () => [number, number]
  wantSystem: boolean
  wantMic: boolean
}): Buffer {
  const frameBytes = options.channels === 4 ? 8 : 4
  const out = Buffer.alloc(options.frames * frameBytes)
  for (let i = 0; i < options.frames; i += 1) {
    const left = options.wantSystem ? options.readSystem() : [0, 0]
    const right = options.wantMic ? options.readMic() : [0, 0]
    const offset = i * frameBytes
    if (options.channels === 4) {
      out.writeInt16LE(left[0], offset)
      out.writeInt16LE(left[1], offset + 2)
      out.writeInt16LE(right[0], offset + 4)
      out.writeInt16LE(right[1], offset + 6)
    } else if (options.wantSystem) {
      out.writeInt16LE(left[0], offset)
      out.writeInt16LE(left[1], offset + 2)
    } else {
      out.writeInt16LE(right[0], offset)
      out.writeInt16LE(right[1], offset + 2)
    }
  }
  return out
}
