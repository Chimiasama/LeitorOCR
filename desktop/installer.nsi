!include "MUI2.nsh"
!include "x64.nsh"

!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\LeitorOCR"

Name "LeitorOCR"
InstallDir "$LOCALAPPDATA\Programs\LeitorOCR"
InstallDirRegKey HKCU "${UNINSTALL_KEY}" "InstallLocation"
RequestExecutionLevel user
BrandingText "LeitorOCR"

!define MUI_FINISHPAGE_RUN "$INSTDIR\app\LeitorOCR.exe"
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckInstallFolder
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"

Function .onInit
  ${IfNot} ${RunningX64}
  ${AndIfNot} ${IsNativeARM64}
    MessageBox MB_ICONSTOP "Este instalador requer um Windows de 64 bits."
    Abort
  ${EndIf}
FunctionEnd

Function CheckInstallFolder
  IfFileExists "$INSTDIR\app\*.*" 0 folder_ok
  IfFileExists "$INSTDIR\Desinstalar LeitorOCR.exe" 0 folder_in_use
  IfFileExists "$INSTDIR\app\LeitorOCR.exe" folder_ok folder_in_use

  folder_in_use:
    MessageBox MB_ICONEXCLAMATION "Esta pasta contém arquivos de outro aplicativo. Escolha uma pasta própria para o LeitorOCR." /SD IDOK
    SetErrorLevel 1
    Abort
  folder_ok:
FunctionEnd

Section "LeitorOCR"
  Call CheckInstallFolder
  InitPluginsDir
  SetCompress off
  File /oname=$PLUGINSDIR\leitorocr.7z "${APP_64}"
  SetOutPath "$INSTDIR\app"
  ClearErrors
  Nsis7z::Extract "$PLUGINSDIR\leitorocr.7z"
  IfErrors install_failed
  IfFileExists "$INSTDIR\app\LeitorOCR.exe" 0 install_failed
  IfFileExists "$INSTDIR\app\resources\app.asar" 0 install_failed

  WriteUninstaller "$INSTDIR\Desinstalar LeitorOCR.exe"
  CreateShortcut "$SMPROGRAMS\LeitorOCR.lnk" "$INSTDIR\app\LeitorOCR.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "LeitorOCR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\app\LeitorOCR.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '$\"$INSTDIR\Desinstalar LeitorOCR.exe$\"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  Goto install_done

  install_failed:
    MessageBox MB_ICONSTOP "Não foi possível instalar o LeitorOCR. Feche o aplicativo se ele estiver aberto e tente novamente." /SD IDOK
    SetErrorLevel 1
    Abort
  install_done:
    SetErrorLevel 0
SectionEnd

Section "Uninstall"
  ReadRegStr $0 HKCU "${UNINSTALL_KEY}" "InstallLocation"
  StrCmp $0 "$INSTDIR" 0 remove_files
    Delete "$SMPROGRAMS\LeitorOCR.lnk"
    DeleteRegKey HKCU "${UNINSTALL_KEY}"
  remove_files:
    RMDir /r "$INSTDIR\app"
    Delete "$INSTDIR\Desinstalar LeitorOCR.exe"
    RMDir "$INSTDIR"
SectionEnd
