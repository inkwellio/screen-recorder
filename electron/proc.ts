import { spawn, type ChildProcess } from 'child_process'

export function runCommand(
  cmd: string,
  args: string[],
  timeoutMs = 30000,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.on('data', (buf: Buffer) => {
      stdout += buf.toString()
    })
    child.stderr.on('data', (buf: Buffer) => {
      stderr += buf.toString()
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

export function stopProcess(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.signalCode) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => resolve()
    proc.once('exit', done)
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        /* already gone */
      }
    }, 4000)
    proc.once('exit', () => clearTimeout(timer))
    try {
      if (process.platform === 'win32') proc.stdin?.write('q')
      else proc.kill('SIGINT')
    } catch {
      try {
        proc.kill('SIGKILL')
      } catch {
        /* ignore */
      }
    }
  })
}
