; LightRec installer branding (electron-builder assisted NSIS installer).
; electron-builder includes this file before MUI2.nsh, so the MUI_* defines below take effect.
; Artwork: build/installer-art/ (regenerate with `npm run installer-art`).

; Render at the display's real DPI. Without this Windows draws the installer at 96 DPI and
; stretches the whole window on scaled displays (125%, 150%...), blurring all text.
ManifestDPIAware true

; Paper theme for the header strip and the welcome / finish pages.
!define MUI_BGCOLOR "F7F4EC"
!define MUI_TEXTCOLOR "2A251E"

; Microsoft YaHei UI instead of the default dialog font (SimSun on Chinese Windows).
SetFont "Microsoft YaHei UI" 9

!ifndef BUILD_UNINSTALLER
  !define MUI_WELCOMEPAGE_TITLE "欢迎安装 LightRec"
  !define MUI_WELCOMEPAGE_TEXT "轻量、清晰的 Windows 录屏工具，专为 YouTube 创作者准备。$\r$\n$\r$\n•  全屏、区域、窗口录制，系统声音与麦克风两条独立音轨$\r$\n•  提词器、麦克风降噪、Shorts 竖屏导出$\r$\n$\r$\n点击「下一步」继续。"
  !define MUI_FINISHPAGE_TITLE "LightRec 安装完成"
  !define MUI_FINISHPAGE_TEXT "一切就绪，可以开始录制了。$\r$\n$\r$\n点击「完成」关闭安装程序。"
  !define MUI_FINISHPAGE_RUN_TEXT "立即启动 LightRec"
!endif

; ---- Crisp artwork -------------------------------------------------------------------------
; The image controls are sized in dialog units, so their pixel size depends on the font and the
; display scaling. MUI stretches one bitmap to fit, which blurs it. Instead, measure the control,
; extract the pre-rendered image made for that size and show it 1:1, clipped to the control.
!include LogicLib.nsh
!include nsDialogs.nsh
!include "${__FILEDIR__}\installer-art\art.nsh"

; Out: $R1, $R2 = client width and height of control HWND.
!macro LIGHTREC_MEASURE HWND
  System::Call "*(i,i,i,i)p.R3"
  System::Call "user32::GetClientRect(p ${HWND}, p R3)"
  System::Call "*$R3(i,i,i.R1,i.R2)"
  System::Free $R3
!macroend

; Keeps the control at its laid-out size after a larger bitmap made the static control grow.
!macro LIGHTREC_RESTORE_SIZE HWND
  System::Call "user32::SetWindowPos(p ${HWND}, p 0, i 0, i 0, i R1, i R2, i 0x16)"
!macroend

; Welcome / finish page sidebar. KIND = SIDEBAR or UNSIDEBAR.
!macro LIGHTREC_SIDEBAR HWND BITMAP KIND FILE
  Push $R1
  Push $R2
  Push $R3
  !insertmacro LIGHTREC_MEASURE ${HWND}
  !insertmacro LIGHTREC_ART_${KIND}
  ${NSD_FreeImage} ${BITMAP}
  ${NSD_SetImage} ${HWND} "$PLUGINSDIR\${FILE}" ${BITMAP}
  !insertmacro LIGHTREC_RESTORE_SIZE ${HWND}
  Pop $R3
  Pop $R2
  Pop $R1
!macroend

; Header image (control 1046 of the outer dialog), loaded once when the window is created.
!macro LIGHTREC_HEADER
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  GetDlgItem $R0 $HWNDPARENT 1046
  !insertmacro LIGHTREC_MEASURE $R0
  !insertmacro LIGHTREC_ART_HEADER
  ; Not SetBrandingImage: it is checked against the UI chosen later by MUI2's ChangeUI.
  ; The bitmap handle lives as long as the window, like MUI's own header image.
  ${NSD_SetImage} $R0 "$PLUGINSDIR\lr-header.bmp" $R3
  !insertmacro LIGHTREC_RESTORE_SIZE $R0
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
!macroend

!ifndef BUILD_UNINSTALLER
  !define MUI_CUSTOMFUNCTION_GUIINIT LightRecGuiInit
  Function LightRecGuiInit
    InitPluginsDir
    !insertmacro LIGHTREC_HEADER
  FunctionEnd
!else
  !define MUI_CUSTOMFUNCTION_UNGUIINIT un.LightRecGuiInit
  Function un.LightRecGuiInit
    InitPluginsDir
    !insertmacro LIGHTREC_HEADER
  FunctionEnd
!endif

; A welcome page with the sidebar artwork (the assisted installer has none by default).
!macro customWelcomePage
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW LightRecWelcomeShow
  !insertmacro MUI_PAGE_WELCOME
  Function LightRecWelcomeShow
    !insertmacro LIGHTREC_SIDEBAR $mui.WelcomePage.Image $mui.WelcomePage.Image.Bitmap SIDEBAR lr-sidebar.bmp
  FunctionEnd
!macroend

; Same as electron-builder's default finish page, plus the crisp sidebar.
!macro customFinishPage
  !ifndef HIDE_RUN_AFTER_FINISH
    Function StartApp
      ${if} ${isUpdated}
        StrCpy $1 "--updated"
      ${else}
        StrCpy $1 ""
      ${endif}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd

    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !endif
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW LightRecFinishShow
  !insertmacro MUI_PAGE_FINISH
  Function LightRecFinishShow
    !insertmacro LIGHTREC_SIDEBAR $mui.FinishPage.Image $mui.FinishPage.Image.Bitmap SIDEBAR lr-sidebar.bmp
  FunctionEnd
!macroend

!macro customUnWelcomePage
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.LightRecUnWelcomeShow
  !insertmacro MUI_UNPAGE_WELCOME
  Function un.LightRecUnWelcomeShow
    !insertmacro LIGHTREC_SIDEBAR $mui.WelcomePage.Image $mui.WelcomePage.Image.Bitmap UNSIDEBAR lr-unsidebar.bmp
  FunctionEnd
!macroend

; Always install for the current user: no administrator rights or UAC prompt, and the
; "install for which users" page is skipped.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; Inserted after electron-builder's common.nsh, which sets "<name> <version>" as branding.
!macro customHeader
  BrandingText "LightRec · 轻量录屏"
!macroend
