import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { encodedFrames, gpuNameFrom } from '../electron/machine'
import { autoQuality, tierFor, type MachineProfile } from '../shared/quality'

const profile = (over: Partial<MachineProfile>): MachineProfile => {
  const base = {
    cpuModel: 'CPU',
    threads: 12,
    memoryGb: 16,
    gpuName: 'GPU',
    h264: [],
    hevc: [],
    nvenc444: false,
    x264Fps1080: 200,
    fingerprint: 'x',
    detectedAt: '',
    ...over,
  } as Omit<MachineProfile, 'tier'> & Partial<MachineProfile>
  return { ...base, tier: over.tier ?? tierFor(base) } as MachineProfile
}

const screen1080 = { width: 1920, height: 1080, refreshRate: 60 }

describe('machine tier', () => {
  it('ranks a GPU encoder plus a strong CPU as high', () => {
    assert.equal(tierFor({ h264: ['nvenc'], gpuName: 'RTX', threads: 16, x264Fps1080: 300 }), 'high')
  })
  it('keeps an integrated GPU at medium even with a strong CPU', () => {
    assert.equal(tierFor({ h264: ['qsv'], gpuName: 'Intel(R) UHD Graphics 630', threads: 12, x264Fps1080: 190 }), 'medium')
    assert.equal(tierFor({ h264: ['qsv'], gpuName: 'Intel(R) Arc(TM) A770 Graphics', threads: 12, x264Fps1080: 190 }), 'high')
  })
  it('ranks any working GPU encoder as at least medium', () => {
    assert.equal(tierFor({ h264: ['qsv'], gpuName: '', threads: 4, x264Fps1080: 60 }), 'medium')
  })
  it('lets a fast CPU without GPU encoder reach medium', () => {
    assert.equal(tierFor({ h264: [], gpuName: '', threads: 16, x264Fps1080: 250 }), 'medium')
  })
  it('ranks a slow CPU without GPU encoder as low', () => {
    assert.equal(tierFor({ h264: [], gpuName: '', threads: 4, x264Fps1080: 90 }), 'low')
  })
})

describe('auto quality', () => {
  it('follows a 144 Hz display at 120 fps on a high-tier machine while keeping preview-compatible 4:2:0', () => {
    const q = autoQuality(profile({ h264: ['nvenc'], nvenc444: true }), { width: 2560, height: 1440, refreshRate: 144 })
    assert.equal(q.fps, 120)
    assert.equal(q.chroma444, false)
    assert.match(q.reasons.join(), /NVIDIA/)
  })

  it('snaps intermediate refresh rates like 64 Hz or 75 Hz to 60 fps to avoid export frame-drop judder', () => {
    for (const hz of [64, 75]) {
      const q = autoQuality(profile({ h264: ['nvenc'], nvenc444: true }), { width: 2560, height: 1600, refreshRate: hz })
      assert.equal(q.fps, 60)
      assert.match(q.reasons.join(), /60 fps/)
    }
  })

  it('keeps 60 fps on a 144 Hz display when the machine is only medium', () => {
    const q = autoQuality(profile({ h264: ['qsv'], threads: 4, x264Fps1080: 80 }), { width: 2560, height: 1440, refreshRate: 144 })
    assert.equal(q.fps, 60)
    assert.equal(q.chroma444, false)
    assert.match(q.reasons.join(), /限制在 60 fps/)
  })

  it('never turns on 4:4:4 without NVENC 4:4:4', () => {
    assert.equal(autoQuality(profile({ h264: ['qsv'] }), screen1080).chroma444, false)
  })

  it('drops to 30 fps when software encoding cannot sustain 60 at this size', () => {
    const q = autoQuality(profile({ x264Fps1080: 90, threads: 4 }), { width: 3840, height: 2160, refreshRate: 60 })
    assert.equal(q.fps, 30)
    assert.equal(q.cameraMaxPixels, 1280 * 720)
  })

  it('keeps 60 fps in software when the CPU has headroom', () => {
    assert.equal(autoQuality(profile({ x264Fps1080: 250 }), screen1080).fps, 60)
  })

  it('uses the HEVC encoder list for screens wider than 4096 px', () => {
    const noHevc = autoQuality(profile({ h264: ['qsv'], hevc: [], x264Fps1080: 90, threads: 4 }), { width: 5120, height: 1440, refreshRate: 60 })
    assert.match(noHevc.reasons.join(), /软件编码/)
    const hevc = autoQuality(profile({ h264: ['nvenc'], hevc: ['nvenc'] }), { width: 5120, height: 1440, refreshRate: 60 })
    assert.match(hevc.reasons.join(), /HEVC/)
  })

  it('never records faster than the display refreshes', () => {
    assert.equal(autoQuality(profile({ x264Fps1080: 400 }), { width: 1280, height: 720, refreshRate: 30 }).fps, 30)
  })

  it('records at 60 fps while detection is still running', () => {
    const q = autoQuality(null, { width: 2560, height: 1440, refreshRate: 144 })
    assert.equal(q.fps, 60)
    assert.equal(q.chroma444, false)
  })
})

describe('machine detection helpers', () => {
  it('reads the last frame count from ffmpeg progress', () => {
    assert.equal(encodedFrames('frame=    3 fps=0.0\rframe=    8 fps=0.0 q=-0.0 Lsize=N/A'), 8)
    assert.equal(encodedFrames('Error initializing output stream'), 0)
  })

  it('extracts the GPU name from the ANGLE renderer string', () => {
    assert.equal(
      gpuNameFrom({ auxAttributes: { glRenderer: 'ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E92) Direct3D11 vs_5_0 ps_5_0, D3D11)' } }),
      'Intel(R) UHD Graphics 630',
    )
    assert.equal(
      gpuNameFrom({ auxAttributes: { glRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 (0x00002786) Direct3D11 vs_5_0 ps_5_0, D3D11)' } }),
      'NVIDIA GeForce RTX 4070',
    )
    assert.equal(gpuNameFrom(null), '')
  })
})
