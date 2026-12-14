import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'
import { isInsideAsar, pickSpawnableBinary, resolveAudioHelper, resolveFfmpeg, unpackAsar } from '../electron/binaries'

describe('binary resolution', () => {
  it('detects paths inside an asar archive without matching app.asar.unpacked', () => {
    assert.equal(isInsideAsar('D:\\LightRec\\resources\\app.asar\\vendor\\win\\ffmpeg.exe'), true)
    assert.equal(isInsideAsar('D:\\LightRec\\resources\\app.asar'), true)
    assert.equal(isInsideAsar('/opt/app.asar/ffmpeg'), true)
    assert.equal(
      isInsideAsar('D:\\LightRec\\resources\\app.asar.unpacked\\node_modules\\ffprobe-static\\bin\\win32\\x64\\ffprobe.exe'),
      false,
    )
    assert.equal(isInsideAsar('D:\\LightRec\\resources\\ffmpeg\\ffmpeg.exe'), false)
  })

  it('unpacks app.asar paths idempotently', () => {
    assert.equal(
      unpackAsar('D:\\LightRec\\resources\\app.asar\\node_modules\\ffprobe-static\\bin\\win32\\x64\\ffprobe.exe'),
      'D:\\LightRec\\resources\\app.asar.unpacked\\node_modules\\ffprobe-static\\bin\\win32\\x64\\ffprobe.exe',
    )
    assert.equal(
      unpackAsar('D:\\LightRec\\resources\\app.asar.unpacked\\node_modules\\ffprobe-static\\bin\\win32\\x64\\ffprobe.exe'),
      'D:\\LightRec\\resources\\app.asar.unpacked\\node_modules\\ffprobe-static\\bin\\win32\\x64\\ffprobe.exe',
    )
    assert.equal(unpackAsar('D:\\LightRec\\resources\\ffmpeg\\ffmpeg.exe'), 'D:\\LightRec\\resources\\ffmpeg\\ffmpeg.exe')
  })

  it('skips virtual asar candidates when picking a spawnable binary', () => {
    const asarBin = 'D:\\LightRec\\resources\\app.asar\\vendor\\win\\ffmpeg.exe'
    const realBin = 'D:\\LightRec\\resources\\ffmpeg\\ffmpeg.exe'
    assert.equal(pickSpawnableBinary([asarBin, realBin], () => true), realBin)
    assert.equal(pickSpawnableBinary([asarBin], () => true), null)
  })

  it('prefers resources/ffmpeg over app.asar and resolves dev vendor/win on Windows', () => {
    const resourcesPath = path.join('D:', 'LightRec', 'resources')
    const asarRoot = path.join(resourcesPath, 'app.asar')
    const packagedBin = path.join(resourcesPath, 'ffmpeg', 'ffmpeg.exe')
    const asarBin = path.join(asarRoot, 'vendor', 'win', 'ffmpeg.exe')

    const resolvedPackaged = resolveFfmpeg({
      platform: 'win32',
      resourcesPath,
      roots: [asarRoot],
      exists: (p) => p === packagedBin || p === asarBin,
    })
    assert.equal(resolvedPackaged, packagedBin)

    const devRoot = path.join('E:', 'projects', 'screen-recorder')
    const devBin = path.join(devRoot, 'vendor', 'win', 'ffmpeg.exe')
    const resolvedDev = resolveFfmpeg({
      platform: 'win32',
      resourcesPath: path.join(devRoot, 'node_modules', 'electron', 'dist', 'resources'),
      roots: [devRoot],
      exists: (p) => p === devBin,
    })
    assert.equal(resolvedDev, devBin)
  })

  it('never returns an app.asar path from resolveAudioHelper', () => {
    const resourcesPath = path.join('D:', 'LightRec', 'resources')
    const appPath = path.join(resourcesPath, 'app.asar')
    const packagedHelper = path.join(resourcesPath, 'audio', 'lightrec-audio.exe')
    const asarHelper = path.join(appPath, 'native', 'audio', 'lightrec-audio.exe')

    assert.equal(
      resolveAudioHelper(resourcesPath, appPath, (p) => p === packagedHelper || p === asarHelper),
      packagedHelper,
    )
    assert.equal(
      resolveAudioHelper('', appPath, (p) => p === asarHelper),
      null,
    )
  })
})
