# LightRec

Windows 桌面录屏工具，用来给 YouTube 准备素材。界面是浅色纸张风格。

录制在本机前台进行：开始前有 3 秒倒计时，录制中有悬浮控制条，没有隐藏录制、没有开机自启、也不会从任务栏里消失。

## 功能

- 捕获：全屏、自选区域（可锁定 16:9，显示物理像素尺寸）、指定窗口
- 画质：按捕获区域的原生分辨率录制（包含 4K，不缩放），30 或 60 fps
- 音频：系统声音（Windows WASAPI 回环）和麦克风分成两条音轨，各自可开关、可调音量；导出为 AAC 48 kHz
- 摄像头：四角画中画，可调大小，圆形或方形；也可只录摄像头
- 鼠标高亮与点击效果
- 开始 / 暂停 / 停止，暂停态用琥珀色和「继续」区分
- 全局热键，默认 `Ctrl+Alt+R` 开始/暂停、`Ctrl+Alt+S` 停止、`Ctrl+Alt+A` 选择区域
- 录制过程中以 fragmented MP4 持续写盘，崩溃后已写入的片段仍可播放；停止后再封装成可预览的 MP4
- 导出页可预览，并选择高画质（H.264 CRF 18，转为电视色域，方便上传 YouTube）或原画质（CRF 6，保持全范围）

## 环境

- Windows 10 2004 或更新（WASAPI 回环、Desktop Duplication、窗口内容保护）
- 开发机也可以是 Linux，用来改界面和跑编码管线；屏幕采集在 Linux 上走 x11grab
- Node.js 22+

## 开发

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

## 打包 Windows 安装包

```bash
npm run dist
```

使用 electron-builder 打 NSIS x64 安装包，产物在 `release/`。`npm run dist:dir` 只生成免安装目录。

安装包里的应用名是 LightRec。Windows 音频采集依赖随包的 `lightrec-audio.exe`（源码在 `native/audio/`，可用 `npm run audio-helper` 和 mingw-w64 重新编译）。Windows 版 FFmpeg 放在 `vendor/win/ffmpeg.exe`（ffmpeg-static `b6.1.1`，含 `ddagrab`、`gdigrab`、`dshow`），在 Linux 上打包时也会打进安装包。在 Windows 上直接 `npm install` 时，`ffmpeg-static` 会另外下载本机二进制，开发运行优先用 `vendor/win/ffmpeg.exe`。

## 录制和导出

1. 在主界面选择全屏、区域或窗口，打开需要的音轨和摄像头，点「开始录制」。
2. 区域模式可再点一次「区域」或分辨率标签，或按 `Ctrl+Alt+A` 重新框选。
3. 倒计时结束后出现悬浮条。暂停会结束当前片段，继续时另起一段，停止时把片段无损拼接成预览文件。
4. 导出页选择画质后点「导出 MP4」。文件默认写到 `D:\Videos\LightRec`。如果这台机器没有 D: 盘或目录建不出来，会改用系统视频目录并在界面上说明。

中间文件在 `保存目录/.lightrec/sessions/<时间>/`。`seg-*.mp4` 是录制中的 fragmented MP4。进程被强行结束时，已经写完的片段一般仍能用播放器打开，或用 `ffmpeg -i seg-000.mp4 -c copy recovered.mp4` 封装。

主文件用较快的编码（优先 NVENC / QSV / AMF，否则 libx264 ultrafast CRF 14），保证 4K60 尽量跟得上。导出再压一次：

| 预设 | 视频 | 色彩 |
| --- | --- | --- |
| 高画质 (H.264) | libx264 CRF 18、High profile | 全范围转电视范围（limited / tv），bt.709，避免 YouTube 把画面洗白 |
| 原画质 (near-lossless) | libx264 CRF 6 | 保持全范围（pc / fullrange），给剪辑软件用 |

两条音轨在文件里的标题是「系统声音」和「麦克风」。

导出页的「单独音轨」预设不出视频，而是把每条音轨各存一个 WAV（PCM 24-bit / 48 kHz，超过 4 GB 自动用 RF64），文件名是 `<录像名>-系统声音.wav` 和 `<录像名>-麦克风.wav`；麦克风降噪设置同样生效。这只是额外导出音频，不会让录像被当成已导出而清理掉中间文件。

播放条右侧的「截取封面」把当前画面存成 1280×720 的 PNG（`<录像名>-封面-分-秒.png`），可直接当 YouTube 缩略图素材；非 16:9 的录像整幅居中，两边用模糊背景填充。

导出页的「自动跟随放大」开关默认关闭。打开后，高画质 / 原画质导出会在每次点击处把画面放大 1.8 倍并跟着鼠标移动，停止点击后缩回，预览里可直接看到效果。需要全屏或区域录制（窗口录制没有鼠标轨迹）；有放大的片段导出会稍慢。

「GIF 动图」预设把录像里的一段存成循环播放的 GIF：播放到想要的位置设起点和终点（最长 60 秒），选宽度（480 / 720 / 960）和帧率（10 / 15 / 20 fps），预览会循环播放这一段。GIF 用两遍 FFmpeg 生成专用调色板，颜色比默认转换干净；开启自动跟随放大时 GIF 里也会放大。

## 窗口排除

录制条、倒计时和提词器会调用 `setContentProtection(true)`。在 Windows 10 2004+ 上，这对应 `WDA_EXCLUDEFROMCAPTURE`，Desktop Duplication（FFmpeg `ddagrab`）采集时会跳过这些窗口。鼠标高亮层没有开内容保护，这样高亮才会进画面。

`WDA_EXCLUDEFROMCAPTURE` 对所有截图、录屏和会议共享都生效，不只是 LightRec 自己的录制。所以主窗口只在录制进行中（倒计时到封装完成）开启它，平时可以正常被截图和共享；区域选择只在录制开始前出现，不开启。

如果 `ddagrab` 不可用而退回 GDI（`gdigrab`），GDI 不遵守内容保护，录制条可能会被拍进去。界面会出现提示。Linux 的 x11grab 同样不能排除窗口。

## 已知限制

这些行为以 Windows 为目标，但当前仓库的自动化验证是在 Linux 上做的，下面几项需要在 Windows 电脑上再确认：

- WASAPI 回环和麦克风是否按所选设备出声，以及两条音轨是否对齐
- `ddagrab` 是否出现在随包的 ffmpeg-static 里，4K60 能否实时跟上，硬件编码器是否被选中
- `setContentProtection` 是否真的让录制条不出现在成片里
- 按窗口标题的 `gdigrab` 捕获是否稳定，多显示器和混合 DPI 下的区域坐标是否正确
- 全局热键在独占全屏游戏里是否还能触发
- 鼠标钩子（`lightrec-audio.exe mouse`）的点击波纹坐标
- NSIS 安装包请在 Windows 上执行 `npm run dist`。在这台 Linux 上，`electron-builder --win --x64 --dir` 已打出 `release/win-unpacked/LightRec.exe`（含 `lightrec-audio.exe` 和 Windows 版 FFmpeg）；完整安装包在最后一步需要 Wine（`spawn wine ENOENT`），装好 Wine 后同一条命令可以继续

Linux 开发环境没有 PulseAudio 设备时，只会录画面，并提示没有音频设备。这不影响 Windows 上的 WASAPI 路径。

## 许可证

[MIT](LICENSE)
