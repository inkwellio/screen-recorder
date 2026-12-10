import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const root = process.cwd()
function resolveNodeBin(pkgName, binName = pkgName) {
  const pkgDir = path.join(root, 'node_modules', pkgName)
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
  const relPath = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[binName]
  if (!relPath) throw new Error(`Missing bin "${binName}" in ${pkgName}`)
  return path.resolve(pkgDir, relPath)
}

function spawnNodeBin(pkgName, binName, args, options = {}) {
  return spawn(process.execPath, [resolveNodeBin(pkgName, binName), ...args], options)
}

function killProcess(child) {
  if (!child?.pid || child.exitCode !== null || child.killed) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    child.kill()
  }
}

function waitForPort(port, timeout = 30000) {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.end()
        resolve()
      })
      socket.on('error', () => {
        socket.destroy()
        if (Date.now() - start > timeout) reject(new Error(`等待 Vite 端口 ${port} 超时`))
        else setTimeout(attempt, 200)
      })
    }
    attempt()
  })
}

function waitForFile(file, timeout = 40000) {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (fs.existsSync(file)) resolve()
      else if (Date.now() - start > timeout) reject(new Error(`等待 ${file} 超时`))
      else setTimeout(attempt, 200)
    }
    attempt()
  })
}

const tsc = spawnNodeBin('typescript', 'tsc', ['-p', 'tsconfig.electron.json', '--watch', '--preserveWatchOutput'], { stdio: 'inherit' })
const vite = spawnNodeBin('vite', 'vite', ['--host', '127.0.0.1', '--port', '5173'], { stdio: 'inherit' })

await waitForFile(path.join(root, 'dist-electron', 'electron', 'main.js'))
await waitForPort(5173)

let electron
function startElectron() {
  electron = spawnNodeBin('electron', 'electron', ['.'], {
    stdio: 'inherit',
    env: { ...process.env, LIGHTREC_DEV_SERVER: 'http://127.0.0.1:5173' },
  })
}
startElectron()

let restarting = false
setTimeout(() => {
  fs.watch(path.join(root, 'dist-electron', 'electron'), { recursive: true }, () => {
    if (restarting) return
    restarting = true
    setTimeout(() => {
      killProcess(electron)
      setTimeout(() => {
        startElectron()
        restarting = false
      }, 400)
    }, 250)
  })
}, 1500)

function shutdown() {
  killProcess(electron)
  killProcess(tsc)
  killProcess(vite)
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
