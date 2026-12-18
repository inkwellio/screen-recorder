import { protocol } from 'electron'
import fs from 'fs'
import path from 'path'
import { Readable } from 'stream'
import { samePath } from './sessions'

export function mediaUrl(file: string): string {
  const normalized = file.replace(/\\/g, '/')
  const prefixed = normalized.startsWith('/') ? normalized : `/${normalized}`
  return `media://local${encodeURI(prefixed)}`
}

/** Must run before app 'ready'. */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'media',
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
    },
  ])
}

const CONTENT_TYPES: Record<string, string> = { '.mp4': 'video/mp4', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.png': 'image/png' }

/**
 * Serves the recording preview (and its denoise A/B clips) to the renderer. Only the files
 * returned by `allowed()` are readable, so the renderer cannot read anything else on disk.
 */
export function handleMediaProtocol(allowed: () => string[], log: (line: string) => void): void {
  protocol.handle('media', async (request) => {
    try {
      const url = new URL(request.url)
      let filePath = decodeURIComponent(url.pathname)
      if (process.platform === 'win32' && /^\/[A-Za-z]:\//.test(filePath)) filePath = filePath.slice(1)
      if (!allowed().some((target) => samePath(filePath, target)) || !fs.existsSync(filePath)) return new Response('forbidden', { status: 403 })
      const stat = fs.statSync(filePath)
      const range = request.headers.get('range')
      const contentType = CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
      if (range) {
        const match = /bytes=(\d+)-(\d*)/.exec(range)
        if (!match) return new Response('bad range', { status: 416 })
        const start = Number(match[1])
        const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1
        if (start > end || start >= stat.size) return new Response('bad range', { status: 416 })
        const stream = fs.createReadStream(filePath, { start, end })
        return new Response(Readable.toWeb(stream) as ReadableStream, {
          status: 206,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(end - start + 1),
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
          },
        })
      }
      const stream = fs.createReadStream(filePath)
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(stat.size),
          'Accept-Ranges': 'bytes',
        },
      })
    } catch (error) {
      log(`media protocol ${error instanceof Error ? error.message : String(error)}`)
      return new Response('error', { status: 500 })
    }
  })
}
