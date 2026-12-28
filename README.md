# LightRec

LightRec 是一款面向 Windows、macOS 和 Linux 的桌面录屏工具，用来给教程、演示和 YouTube 素材做本地录制与导出。界面是浅色纸张风格。

录制在本机前台进行：开始前有 3 秒倒计时，录制中有悬浮控制条。没有隐藏录制、没有开机自启，也不会从任务栏里消失。

## 功能

- 捕获：全屏、自选区域（可锁定 16:9，显示物理像素尺寸）、指定窗口（Windows；macOS 会录制所选显示器）
- 画质：按捕获区域的原生分辨率录制（包含 4K，不缩放），30 或 60 fps
- 音频：系统声音（Windows WASAPI 回环）和麦克风分成两条音轨，各自可开关、可调音量；导出为 AAC 48 kHz
- 摄像头：四角画中画，可调大小，圆形或方形；背景可选显示或不显示（只保留人像，本机离线抠图，仅 Windows）；也可只录摄像头
- 鼠标高亮与点击效果
- 开始 / 暂停 / 停止，暂停态用琥珀色和「继续」区分
- 全局热键，默认 `Ctrl+Alt+R` 开始/暂停、`Ctrl+Alt+S` 停止、`Ctrl+Alt+A` 选择区域
- 录制过程中以 fragmented MP4 持续写盘，崩溃后已写入的片段仍可播放；停止后再封装成可预览的 MP4
- 导出页可预览，并选择高画质（H.264 CRF 18，转为电视色域，方便上传 YouTube）或原画质（CRF 6，保持全范围）
- 还可导出 Shorts 竖屏、单独 WAV 音轨、封面 PNG 和 GIF 片段；可选自动跟随放大

## 平台支持

| 平台 | 屏幕采集 | 系统声音 | 说明 |
| --- | --- | --- | --- |
| Windows 10 2004+ | `ddagrab`，必要时回退 `gdigrab` | WASAPI 回环 | 内容保护窗口可从成片中排除 |
| macOS | FFmpeg `avfoundation` | 需 BlackHole 等虚拟声卡 | 首次使用要授予屏幕录制、摄像头和麦克风权限 |
| Linux | `x11grab` | PulseAudio monitor | 开发机也可在 Linux 上改界面、跑测试和编码管线 |

### macOS 权限与系统声音

第一次录屏时，macOS 会询问屏幕录制权限。若之前点了拒绝，请打开 **系统设置 → 隐私与安全性 → 屏幕录制**，允许 LightRec，然后完全退出并重新打开应用。摄像头和麦克风同样需要在对应隐私页授权。应用的 `Info.plist` 已包含 `NSScreenCaptureUsageDescription`、`NSCameraUsageDescription` 和 `NSMicrophoneUsageDescription`。

macOS 不能像 Windows WASAPI 那样直接录系统播放的声音。要录系统声音，请安装 [BlackHole](https://existential.audio/blackhole/) 或其他虚拟声卡，在「音频 MIDI 设置」里把它接到输出（或建立多输出设备），再在 LightRec 设置中把该虚拟设备选为系统声音。没有虚拟声卡时，LightRec 会提示并继续录制画面（以及可用的麦克风），不会因此崩溃。

当前 macOS 版本使用 `avfoundation` 捕获整块显示器，再按物理像素裁切选区，以正确处理 Retina / HiDPI 缩放。窗口模式会录制所选显示器。`avfoundation` 不能排除窗口，录制条可能出现在画面里。可用时优先使用 `h264_videotoolbox`，否则回退 `libx264`。

未签名的开源构建在 macOS 上首次打开时，可能需要在「隐私与安全性」中选择仍要打开。

## 下载安装

预编译安装包发布在 [GitHub Releases](https://github.com/inkwellio/screen-recorder/releases)：

- Windows：`LightRec-Setup-<version>.exe`（NSIS x64）
- macOS：`LightRec-<version>-arm64.dmg` / `.zip`，以及 `LightRec-<version>-x64.dmg` / `.zip`
- Linux：`LightRec-<version>-<arch>.AppImage`

每个 Release 附带 `SHA256SUMS.txt`，可用 `sha256sum -c SHA256SUMS.txt` 校验。

## 开发

需要 Node.js 22+。

```bash
npm install
npm run dev
```

`npm run dev` 会同时启动 Vite 和 Electron。只编译并启动：

```bash
npm run build
npm start
```

```bash
npm test
npm run typecheck
```

`npm test` 会检查 FFmpeg 参数，并用 lavfi 测试源跑通「双音轨 fragmented MP4 → 硬中断后仍可读取 → 两种导出预设的色彩标记」。

## 打包

```bash
npm run dist:win     # Windows NSIS x64
npm run dist:mac     # macOS dmg + zip（需在 macOS 上执行）
npm run dist:linux   # Linux AppImage
```

产物在 `release/`。Windows 也可用 `npm run dist` 或 `npm run dist:dir`（只生成免安装目录）。

Windows 安装包里的应用名是 LightRec。Windows 音频采集依赖随包的 `lightrec-audio.exe`（源码在 `native/audio/`，可用 `npm run audio-helper` 和 mingw-w64 重新编译）。Windows 版 FFmpeg 放在 `vendor/win/ffmpeg.exe`。macOS 和 Linux 使用 `ffmpeg-static` / `ffprobe-static` 中与当前平台、架构匹配的二进制，安装包不会打进 Windows `.exe`。

推送 `v*` tag 时，GitHub Actions 会在三端 runner 上构建安装包并创建 Release。也可以在 Actions 里手动运行 Release 工作流，先检查产物。

## 录制和导出

1. 在主界面选择全屏、区域或窗口，打开需要的音轨和摄像头，点「开始录制」。
2. 区域模式可再点一次「区域」或分辨率标签，或按 `Ctrl+Alt+A` 重新框选。
3. 倒计时结束后出现悬浮条。暂停会结束当前片段，继续时另起一段，停止时把片段无损拼接成预览文件。
4. 导出页选择画质后点「导出 MP4」。Windows 默认写到 `D:\Videos\LightRec`；如果这台机器没有 D: 盘或目录建不出来，会改用系统视频目录并在界面上说明。macOS 和 Linux 默认写到系统视频目录下的 `LightRec`。

中间文件在 `保存目录/.lightrec/sessions/<时间>/`。`seg-*.mp4` 是录制中的 fragmented MP4。进程被强行结束时，已经写完的片段一般仍能用播放器打开，或用 `ffmpeg -i seg-000.mp4 -c copy recovered.mp4` 封装。

主文件用较快的编码（Windows 优先 NVENC / QSV / AMF，macOS 优先 VideoToolbox，否则 libx264 ultrafast CRF 14），保证高分辨率尽量跟得上。导出再压一次：

| 预设 | 视频 | 色彩 |
| --- | --- | --- |
| 高画质 (H.264) | libx264 CRF 18、High profile | 全范围转电视范围（limited / tv），bt.709，避免 YouTube 把画面洗白 |
| 原画质 (near-lossless) | libx264 CRF 6 | 保持全范围（pc / fullrange），给剪辑软件用 |

两条音轨在文件里的标题是「系统声音」和「麦克风」。

导出页的「单独音轨」预设不出视频，而是把每条音轨各存一个 WAV（PCM 24-bit / 48 kHz，超过 4 GB 自动用 RF64），文件名是 `<录像名>-系统声音.wav` 和 `<录像名>-麦克风.wav`；麦克风降噪设置同样生效。这只是额外导出音频，不会让录像被当成已导出而清理掉中间文件。

播放条右侧的「截取封面」把当前画面存成 1280×720 的 PNG（`<录像名>-封面-分-秒.png`），可直接当 YouTube 缩略图素材；非 16:9 的录像整幅居中，两边用模糊背景填充。

导出页的「自动跟随放大」开关默认关闭。打开后，高画质 / 原画质导出会在每次点击处把画面放大 1.8 倍并跟着鼠标移动，停止点击后缩回，预览里可直接看到效果。需要全屏或区域录制（窗口录制没有鼠标轨迹）；有放大的片段导出会稍慢。macOS 目前记录鼠标移动，全局点击轨迹仍以 Windows / Linux 更完整。

「GIF 动图」预设把录像里的一段存成循环播放的 GIF：播放到想要的位置设起点和终点（最长 60 秒），选宽度（480 / 720 / 960）和帧率（10 / 15 / 20 fps），预览会循环播放这一段。GIF 用两遍 FFmpeg 生成专用调色板，颜色比默认转换干净；开启自动跟随放大时 GIF 里也会放大。

## 窗口排除

录制条、倒计时和提词器会调用 `setContentProtection(true)`。在 Windows 10 2004+ 上，这对应 `WDA_EXCLUDEFROMCAPTURE`，Desktop Duplication（FFmpeg `ddagrab`）采集时会跳过这些窗口。鼠标高亮层没有开内容保护，这样高亮才会进画面。

`WDA_EXCLUDEFROMCAPTURE` 对所有截图、录屏和会议共享都生效，不只是 LightRec 自己的录制。所以主窗口只在录制进行中（倒计时到封装完成）开启它，平时可以正常被截图和共享；区域选择只在录制开始前出现，不开启。

如果 `ddagrab` 不可用而退回 GDI（`gdigrab`），GDI 不遵守内容保护，录制条可能会被拍进去。界面会出现提示。Linux 的 x11grab 和 macOS 的 avfoundation 同样不能排除窗口。

## 已知限制

- Windows：WASAPI 回环、硬件编码、内容保护和混合 DPI 仍建议在真机上再确认
- macOS：系统声音依赖虚拟声卡；需屏幕录制权限；窗口模式录制整块显示器；全局点击轨迹弱于 Windows
- Linux：没有 PulseAudio 设备时只录画面；x11grab 不能排除窗口
- 完整 Windows 安装包请在 Windows 上执行 `npm run dist:win`。Linux 上可用 `electron-builder --win --x64 --dir` 检查免安装目录

## 作者

- X（Twitter）：[@hunter_jia228](https://x.com/hunter_jia228)

## 许可证

[MIT](LICENSE)
