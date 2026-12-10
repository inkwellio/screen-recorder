import fs from 'fs'
import path from 'path'

/** Unexported recordings are kept this long before the startup sweep removes them. */
export const STALE_SESSION_MS = 7 * 24 * 60 * 60 * 1000

export function sessionsRoot(saveDir: string): string {
  return path.join(saveDir, '.lightrec', 'sessions')
}

export function removeDir(dir: string, log?: (line: string) => void): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch (error) {
    log?.(`无法删除 ${dir} ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Deletes the raw segments once they have been merged into the preview file. */
export function dropSegments(segments: string[], dir: string, log?: (line: string) => void): void {
  for (const file of [...segments, path.join(dir, 'concat.txt')]) {
    try {
      fs.rmSync(file, { force: true })
    } catch (error) {
      log?.(`无法删除片段 ${file} ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/** Removes session folders older than `maxAgeMs`, except the one in `keep`. */
export function purgeStaleSessions(
  root: string,
  options: { maxAgeMs?: number; keep?: string | null; now?: number; log?: (line: string) => void } = {},
): string[] {
  const maxAge = options.maxAgeMs ?? STALE_SESSION_MS
  const now = options.now ?? Date.now()
  const keep = options.keep ? path.resolve(options.keep) : null
  const removed: string[] = []
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return removed
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    if (keep && path.resolve(dir) === keep) continue
    try {
      if (now - fs.statSync(dir).mtimeMs < maxAge) continue
    } catch {
      continue
    }
    removeDir(dir, options.log)
    removed.push(dir)
  }
  return removed
}

export function samePath(a: string, b: string): boolean {
  const left = path.resolve(a)
  const right = path.resolve(b)
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}
