// lightrec-audio — WASAPI helper for LightRec.
//
//   lightrec-audio list
//       JSON array of active endpoints on stdout.
//   lightrec-audio loopback [device-id|default]
//       Raw s16le stereo 48 kHz of the render endpoint (loopback) on stdout.
//   lightrec-audio mic [device-id|default]
//       Raw s16le stereo 48 kHz of a capture endpoint on stdout.
//   lightrec-audio mouse
//       JSON lines of global mouse moves/clicks (physical pixels) on stdout.
//
// Logs go to stderr. Capture modes exit when stdout is closed.

#define WIN32_LEAN_AND_MEAN
#define INITGUID
#include <initguid.h>
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <functiondiscoverykeys_devpkey.h>
#include <ksmedia.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <io.h>
#include <fcntl.h>
#include <string>
#include <vector>
#include <utility>
#include <cmath>
#include <algorithm>

static const GUID kFloatSubformat = {
    0x00000003, 0x0000, 0x0010, {0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71}};

static std::string wide_to_utf8(const wchar_t* ws) {
    if (!ws) return "";
    int n = WideCharToMultiByte(CP_UTF8, 0, ws, -1, nullptr, 0, nullptr, nullptr);
    if (n <= 1) return "";
    std::string s(static_cast<size_t>(n - 1), '\0');
    WideCharToMultiByte(CP_UTF8, 0, ws, -1, s.data(), n, nullptr, nullptr);
    return s;
}

static std::wstring utf8_to_wide(const char* s) {
    if (!s) return L"";
    int n = MultiByteToWideChar(CP_UTF8, 0, s, -1, nullptr, 0);
    if (n <= 1) return L"";
    std::wstring w(static_cast<size_t>(n - 1), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s, -1, w.data(), n);
    return w;
}

static std::string json_escape(const std::string& in) {
    std::string o;
    o.reserve(in.size() + 8);
    for (unsigned char c : in) {
        switch (c) {
            case '"': o += "\\\""; break;
            case '\\': o += "\\\\"; break;
            case '\n': o += "\\n"; break;
            case '\r': o += "\\r"; break;
            case '\t': o += "\\t"; break;
            default:
                if (c < 0x20) {
                    char b[8];
                    snprintf(b, sizeof(b), "\\u%04x", c);
                    o += b;
                } else {
                    o += static_cast<char>(c);
                }
        }
    }
    return o;
}

static void loge(const char* msg) { fprintf(stderr, "lightrec-audio: %s\n", msg); }

struct ParsedFmt {
    int rate = 0;
    int channels = 0;
    int bits = 0;
    bool isFloat = false;
    int blockAlign = 0;
};

static ParsedFmt parse_fmt(WAVEFORMATEX* w) {
    ParsedFmt f;
    f.rate = static_cast<int>(w->nSamplesPerSec);
    f.channels = w->nChannels;
    f.bits = w->wBitsPerSample;
    f.blockAlign = w->nBlockAlign;
    if (w->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) f.isFloat = true;
    if (w->wFormatTag == WAVE_FORMAT_EXTENSIBLE && w->cbSize >= 22) {
        auto* ext = reinterpret_cast<WAVEFORMATEXTENSIBLE*>(w);
        if (IsEqualGUID(ext->SubFormat, kFloatSubformat)) f.isFloat = true;
    }
    return f;
}

static float read_sample(const BYTE* frame, int ch, const ParsedFmt& fmt) {
    const BYTE* p = frame + ch * (fmt.bits / 8);
    if (fmt.isFloat && fmt.bits == 32) {
        float v;
        memcpy(&v, p, 4);
        return v;
    }
    if (!fmt.isFloat && fmt.bits == 16) {
        int16_t v;
        memcpy(&v, p, 2);
        return static_cast<float>(v) / 32768.0f;
    }
    if (!fmt.isFloat && fmt.bits == 32) {
        int32_t v;
        memcpy(&v, p, 4);
        return static_cast<float>(v) / 2147483648.0f;
    }
    return 0.f;
}

static int16_t float_to_i16(float x) {
    if (x > 1.f) x = 1.f;
    if (x < -1.f) x = -1.f;
    return static_cast<int16_t>(std::lrintf(x * 32767.0f));
}

// Streams device audio to s16le stereo 48 kHz.
class PcmWriter {
public:
    explicit PcmWriter(ParsedFmt fmt) : fmt_(fmt) {}

    bool write_packet(const BYTE* data, UINT32 frames, bool silent) {
        if (fmt_.rate <= 0 || fmt_.channels <= 0 || fmt_.blockAlign <= 0) return false;
        if (fmt_.rate == 48000 && fmt_.channels == 2 && !fmt_.isFloat && fmt_.bits == 16 && !silent) {
            size_t bytes = static_cast<size_t>(frames) * 4;
            if (fwrite(data, 1, bytes, stdout) != bytes) return false;
            fflush(stdout);
            return true;
        }
        std::vector<std::pair<float, float>> stereo;
        stereo.reserve(frames);
        for (UINT32 i = 0; i < frames; i++) {
            float l = 0, r = 0;
            if (!silent) {
                const BYTE* frame = data + static_cast<size_t>(i) * fmt_.blockAlign;
                if (fmt_.channels == 1) {
                    l = r = read_sample(frame, 0, fmt_);
                } else {
                    l = read_sample(frame, 0, fmt_);
                    r = read_sample(frame, std::min(1, fmt_.channels - 1), fmt_);
                }
            }
            stereo.emplace_back(l, r);
        }
        return resample_and_write(stereo);
    }

private:
    bool resample_and_write(const std::vector<std::pair<float, float>>& in) {
        buf_.insert(buf_.end(), in.begin(), in.end());
        if (buf_.size() < 2) return true;
        const double step = static_cast<double>(fmt_.rate) / 48000.0;
        std::vector<int16_t> out;
        out.reserve(static_cast<size_t>((buf_.size() - phase_) / step + 2) * 2);
        while (phase_ + 1.0 < static_cast<double>(buf_.size())) {
            size_t i = static_cast<size_t>(phase_);
            double f = phase_ - static_cast<double>(i);
            float l = static_cast<float>(buf_[i].first * (1.0 - f) + buf_[i + 1].first * f);
            float r = static_cast<float>(buf_[i].second * (1.0 - f) + buf_[i + 1].second * f);
            out.push_back(float_to_i16(l));
            out.push_back(float_to_i16(r));
            phase_ += step;
        }
        size_t drop = static_cast<size_t>(phase_);
        if (drop > 0 && drop <= buf_.size()) {
            buf_.erase(buf_.begin(), buf_.begin() + static_cast<std::ptrdiff_t>(drop));
            phase_ -= static_cast<double>(drop);
        }
        if (out.empty()) return true;
        size_t bytes = out.size() * sizeof(int16_t);
        if (fwrite(out.data(), 1, bytes, stdout) != bytes) return false;
        fflush(stdout);
        return true;
    }

    ParsedFmt fmt_;
    std::vector<std::pair<float, float>> buf_;
    double phase_ = 0;
};

static int capture(bool loopback, const wchar_t* deviceId) {
    _setmode(_fileno(stdout), _O_BINARY);

    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(hr)) {
        loge("CoInitializeEx failed");
        return 2;
    }

    IMMDeviceEnumerator* enumerator = nullptr;
    hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                          __uuidof(IMMDeviceEnumerator), reinterpret_cast<void**>(&enumerator));
    if (FAILED(hr) || !enumerator) {
        loge("device enumerator unavailable");
        CoUninitialize();
        return 2;
    }

    IMMDevice* device = nullptr;
    EDataFlow flow = loopback ? eRender : eCapture;
    if (!deviceId || wcscmp(deviceId, L"default") == 0 || wcslen(deviceId) == 0) {
        hr = enumerator->GetDefaultAudioEndpoint(flow, eConsole, &device);
    } else {
        hr = enumerator->GetDevice(deviceId, &device);
    }
    if (FAILED(hr) || !device) {
        loge("audio endpoint not found");
        enumerator->Release();
        CoUninitialize();
        return 3;
    }

    IAudioClient* client = nullptr;
    hr = device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(&client));
    if (FAILED(hr) || !client) {
        loge("IAudioClient activate failed");
        device->Release();
        enumerator->Release();
        CoUninitialize();
        return 3;
    }

    WAVEFORMATEX* mix = nullptr;
    hr = client->GetMixFormat(&mix);
    if (FAILED(hr) || !mix) {
        loge("GetMixFormat failed");
        client->Release();
        device->Release();
        enumerator->Release();
        CoUninitialize();
        return 3;
    }

    WAVEFORMATEX desired = {};
    desired.wFormatTag = WAVE_FORMAT_PCM;
    desired.nChannels = 2;
    desired.nSamplesPerSec = 48000;
    desired.wBitsPerSample = 16;
    desired.nBlockAlign = 4;
    desired.nAvgBytesPerSec = 48000 * 4;
    desired.cbSize = 0;

    DWORD flags = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
    if (loopback) flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;

    bool usedDesired = SUCCEEDED(client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 1000000, 0, &desired, nullptr));
    ParsedFmt fmt = parse_fmt(&desired);
    if (!usedDesired) {
        client->Release();
        hr = device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(&client));
        if (FAILED(hr) || !client) {
            loge("IAudioClient reactivate failed");
            CoTaskMemFree(mix);
            device->Release();
            enumerator->Release();
            CoUninitialize();
            return 3;
        }
        DWORD fallbackFlags = loopback ? AUDCLNT_STREAMFLAGS_LOOPBACK : 0;
        hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED, fallbackFlags, 1000000, 0, mix, nullptr);
        if (FAILED(hr)) {
            loge("IAudioClient Initialize failed");
            client->Release();
            CoTaskMemFree(mix);
            device->Release();
            enumerator->Release();
            CoUninitialize();
            return 3;
        }
        fmt = parse_fmt(mix);
        fprintf(stderr, "lightrec-audio: using mix format %d Hz %d ch %d bit %s\n", fmt.rate, fmt.channels,
                fmt.bits, fmt.isFloat ? "float" : "pcm");
    } else {
        fprintf(stderr, "lightrec-audio: using 48000 Hz stereo s16\n");
    }

    IAudioCaptureClient* captureClient = nullptr;
    hr = client->GetService(__uuidof(IAudioCaptureClient), reinterpret_cast<void**>(&captureClient));
    if (FAILED(hr) || !captureClient) {
        loge("IAudioCaptureClient unavailable");
        client->Release();
        CoTaskMemFree(mix);
        device->Release();
        enumerator->Release();
        CoUninitialize();
        return 3;
    }

    hr = client->Start();
    if (FAILED(hr)) {
        loge("IAudioClient Start failed");
        captureClient->Release();
        client->Release();
        CoTaskMemFree(mix);
        device->Release();
        enumerator->Release();
        CoUninitialize();
        return 3;
    }

    PcmWriter writer(fmt);
    bool ok = true;
    while (ok) {
        UINT32 packet = 0;
        hr = captureClient->GetNextPacketSize(&packet);
        if (FAILED(hr)) break;
        if (packet == 0) {
            Sleep(5);
            continue;
        }
        while (packet > 0 && ok) {
            BYTE* data = nullptr;
            UINT32 frames = 0;
            DWORD pktFlags = 0;
            hr = captureClient->GetBuffer(&data, &frames, &pktFlags, nullptr, nullptr);
            if (FAILED(hr)) {
                ok = false;
                break;
            }
            bool silent = (pktFlags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
            ok = writer.write_packet(data, frames, silent);
            captureClient->ReleaseBuffer(frames);
            if (!ok) break;
            hr = captureClient->GetNextPacketSize(&packet);
            if (FAILED(hr)) {
                ok = false;
                break;
            }
        }
    }

    client->Stop();
    captureClient->Release();
    client->Release();
    CoTaskMemFree(mix);
    device->Release();
    enumerator->Release();
    CoUninitialize();
    return ok ? 0 : 0;
}

static int list_devices() {
    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(hr)) return 2;
    IMMDeviceEnumerator* enumerator = nullptr;
    hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                          __uuidof(IMMDeviceEnumerator), reinterpret_cast<void**>(&enumerator));
    if (FAILED(hr) || !enumerator) {
        CoUninitialize();
        return 2;
    }

    auto defaultId = [&](EDataFlow flow) -> std::wstring {
        IMMDevice* dev = nullptr;
        std::wstring id;
        if (SUCCEEDED(enumerator->GetDefaultAudioEndpoint(flow, eConsole, &dev)) && dev) {
            LPWSTR p = nullptr;
            if (SUCCEEDED(dev->GetId(&p)) && p) {
                id = p;
                CoTaskMemFree(p);
            }
            dev->Release();
        }
        return id;
    };
    std::wstring defRender = defaultId(eRender);
    std::wstring defCapture = defaultId(eCapture);

    printf("[");
    bool first = true;
    for (EDataFlow flow : {eRender, eCapture}) {
        IMMDeviceCollection* col = nullptr;
        if (FAILED(enumerator->EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE, &col)) || !col) continue;
        UINT count = 0;
        col->GetCount(&count);
        const char* flowName = flow == eRender ? "render" : "capture";
        const std::wstring& def = flow == eRender ? defRender : defCapture;
        for (UINT i = 0; i < count; i++) {
            IMMDevice* dev = nullptr;
            if (FAILED(col->Item(i, &dev)) || !dev) continue;
            LPWSTR idPtr = nullptr;
            dev->GetId(&idPtr);
            std::wstring id = idPtr ? idPtr : L"";
            if (idPtr) CoTaskMemFree(idPtr);
            std::string name;
            IPropertyStore* store = nullptr;
            if (SUCCEEDED(dev->OpenPropertyStore(STGM_READ, &store)) && store) {
                PROPVARIANT var;
                PropVariantInit(&var);
                if (SUCCEEDED(store->GetValue(PKEY_Device_FriendlyName, &var)) && var.vt == VT_LPWSTR && var.pwszVal) {
                    name = wide_to_utf8(var.pwszVal);
                }
                PropVariantClear(&var);
                store->Release();
            }
            if (!first) printf(",");
            first = false;
            bool isDefault = id == def;
            printf("{\"id\":\"%s\",\"name\":\"%s\",\"flow\":\"%s\",\"default\":%s}",
                   json_escape(wide_to_utf8(id.c_str())).c_str(), json_escape(name).c_str(), flowName,
                   isDefault ? "true" : "false");
            dev->Release();
        }
        col->Release();
    }
    printf("]\n");
    enumerator->Release();
    CoUninitialize();
    return 0;
}

static HHOOK g_hook = nullptr;
static POINT g_last = {-1, -1};
static DWORD g_lastTick = 0;

static LRESULT CALLBACK mouse_proc(int code, WPARAM w, LPARAM l) {
    if (code == HC_ACTION) {
        auto* ms = reinterpret_cast<MSLLHOOKSTRUCT*>(l);
        const char* type = nullptr;
        int button = 0;
        if (w == WM_MOUSEMOVE) type = "move";
        else if (w == WM_LBUTTONDOWN) {
            type = "down";
            button = 1;
        } else if (w == WM_LBUTTONUP) {
            type = "up";
            button = 1;
        } else if (w == WM_RBUTTONDOWN) {
            type = "down";
            button = 2;
        } else if (w == WM_RBUTTONUP) {
            type = "up";
            button = 2;
        }
        if (type) {
            bool emit = true;
            if (w == WM_MOUSEMOVE) {
                DWORD now = GetTickCount();
                if (ms->pt.x == g_last.x && ms->pt.y == g_last.y) emit = false;
                else if (now - g_lastTick < 12) emit = false;
                else {
                    g_last = ms->pt;
                    g_lastTick = now;
                }
            }
            if (emit) {
                printf("{\"t\":\"%s\",\"x\":%ld,\"y\":%ld,\"b\":%d}\n", type, ms->pt.x, ms->pt.y, button);
                fflush(stdout);
            }
        }
    }
    return CallNextHookEx(g_hook, code, w, l);
}

static int mouse_hook() {
    g_hook = SetWindowsHookExW(WH_MOUSE_LL, mouse_proc, GetModuleHandleW(nullptr), 0);
    if (!g_hook) {
        loge("SetWindowsHookEx failed");
        return 4;
    }
    MSG msg;
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    UnhookWindowsHookEx(g_hook);
    return 0;
}

static void usage() {
    fprintf(stderr, "usage: lightrec-audio list | loopback [id] | mic [id] | mouse\n");
}

int main(int argc, char** argv) {
    SetConsoleOutputCP(CP_UTF8);
    if (argc < 2) {
        usage();
        return 1;
    }
    std::string cmd = argv[1];
    if (cmd == "list") return list_devices();
    if (cmd == "mouse") return mouse_hook();
    if (cmd == "loopback" || cmd == "mic") {
        const char* idArg = argc >= 3 ? argv[2] : "default";
        std::wstring id = utf8_to_wide(idArg);
        return capture(cmd == "loopback", id.c_str());
    }
    usage();
    return 1;
}
