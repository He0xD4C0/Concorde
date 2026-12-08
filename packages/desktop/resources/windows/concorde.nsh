!macro customInstall
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$INSTDIR" /grant "*S-1-15-2-2:(OI)(CI)(RX)"'
  Pop $0
  WriteRegStr SHCTX "Software\Classes\concorde" "" "URL:Concorde Protocol"
  WriteRegStr SHCTX "Software\Classes\concorde" "URL Protocol" ""
  WriteRegStr SHCTX "Software\Classes\concorde\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  !insertmacro removeOwnedConcordeProtocol "opencode"
  !ifmacrodef advanceInstallProgress
    !insertmacro advanceInstallProgress 300 5400
  !endif
!macroend

!macro removeOwnedConcordeProtocol SCHEME
  ReadRegStr $0 SHCTX "Software\Classes\${SCHEME}\shell\open\command" ""
  ${If} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
    DeleteRegKey SHCTX "Software\Classes\${SCHEME}"
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    nsExec::ExecToLog /TIMEOUT=20000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\stop-desktop-core.ps1" -AppId "${APP_ID}"'
    Pop $0
    ${If} $0 != 0
      SetErrorLevel 2
      Abort "Unable to stop the Concorde Core."
    ${EndIf}
    !insertmacro removeOwnedConcordeProtocol "concorde"
    !insertmacro removeOwnedConcordeProtocol "opencode"
  ${EndIf}
!macroend
