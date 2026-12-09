import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const root = process.cwd()
const bin = (name) => path.join(root, 'node_modules', '.bin', name)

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

const tsc = spawn(bin('tsc'), ['-p', 'tsconfig.electron.json', '--watch', '--preserveWatchOutput'], { stdio: 'inherit' })
const vite = spawn(bin('vite'), ['--host', '127.0.0.1', '--port', '5173'], { stdio: 'inherit' })

await waitForFile(path.join(root, 'dist-electron', 'electron', 'main.js'))
await waitForPort(5173)

let electron
function startElectron() {
  electron = spawn(bin('electron'), ['.'], {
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
      electron?.kill()
      setTimeout(() => {
        startElectron()
        restarting = false
      }, 400)
    }, 250)
  })
}, 1500)

function shutdown() {
  electron?.kill()
  tsc.kill()
  vite.kill()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
