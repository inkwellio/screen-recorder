import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveFfmpeg, resolveFfprobe } from '../electron/binaries'
import { probeMedia } from '../electron/media-info'
import { buildExportArgs, buildRecordArgs } from '../electron/plan'

const ffmpeg = resolveFfmpeg()
const ffprobe = resolveFfprobe()
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightrec-shorts-'))
void (async () => {
  const master = path.join(dir, 'master.mp4')
  const rec = buildRecordArgs({ fps: 60, video: { type: 'lavfi', spec: 'testsrc2=size=1920x1080:rate=60' }, pip: null, audio: { type: 'lavfi-pair', system: { spec: 'sine=frequency=440:sample_rate=48000', volume: 50 }, mic: null }, encoder: 'libx264', output: master, fragment: false })
  spawnSync(ffmpeg, [...rec.slice(0, -1), '-t', '6', rec[rec.length - 1]])
  for (const mode of ['crop', 'fit'] as const) {
    const out = path.join(dir, `${mode}.mp4`)
    const args = buildExportArgs({ input: master, output: out, preset: 'shorts', hasAudio: true, fps: 60, shorts: { width: 1920, height: 1080, mode, position: 0.25 } })
    const t = Date.now()
    const r = spawnSync(ffmpeg, args, { encoding: 'utf8' })
    const info = await probeMedia(ffprobe, out).catch((e) => ({ error: String(e) }))
    console.log(mode, 'exit', r.status, `${Date.now() - t}ms for 6s`, JSON.stringify(info).slice(0, 200), r.status ? r.stderr.slice(-400) : '')
  }
  console.log('out dir', dir)
})()
