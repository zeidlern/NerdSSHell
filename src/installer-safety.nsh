; All installer/uninstaller paths must let work close through the app itself.
; Never use NSIS's default process-name termination, even in silent mode.
!macro customInstall
  !ifndef NERDSSHELL_SCOPE_UNINSTALL
    !error "Run the reviewed NerdSSHell NSIS installer build hook before compiling the installer."
  !endif
!macroend

!ifndef BUILD_UNINSTALLER
  !macro customHeader
    ; Use only local volumes and check ancestors before opening their descendants.
    ; Return a volume-qualified directory with a trailing separator, or empty on error.
    Function NerdSSHellCanonicalInstallDirectory
      Exch $0
      Push $1
      Push $2
      Push $3
      Push $4
      Push $5
      Push $R0
      StrCpy $1 $0 2 1
      ${If} $1 != ":\"
        Goto canonicalFailed
      ${EndIf}
      StrCpy $1 $0 2
      System::Call 'kernel32::QueryDosDeviceW(w r1, w .r2, i ${NSIS_MAX_STRLEN}) i .r3'
      StrCpy $1 $2 22
      ${If} $3 == 0
      ${OrIf} $1 != "\Device\HarddiskVolume"
        Goto canonicalFailed
      ${EndIf}
      System::Call 'kernel32::GetFullPathNameW(w r0, i ${NSIS_MAX_STRLEN}, w .r1, p 0) i .r2'
      ${If} $2 == 0
      ${OrIf} $2 >= ${NSIS_MAX_STRLEN}
        Goto canonicalFailed
      ${EndIf}
      StrCpy $0 $1
      StrCpy $1 $0 3 ; nearest existing parent starts at the verified drive root
      StrCpy $2 $0 1 -1
      ${If} $2 == "\"
      ${AndIf} $0 != $1
        StrCpy $0 $0 -1
      ${EndIf}

      StrCpy $4 3
      ${Do}
        StrCpy $3 $0 1 $4
        ${If} $3 == "\"
        ${OrIf} $3 == ""
          StrCpy $2 $0 $4
          StrCpy $5 $2 1 -1
          ${If} $5 == "."
          ${OrIf} $5 == " "
            Goto canonicalFailed
          ${EndIf}
          System::Call 'kernel32::GetFileAttributesW(w r2) i .r5 ?e'
          Pop $R0
          ${If} $5 == -1
            ${If} $R0 != 2 ; ERROR_FILE_NOT_FOUND
            ${AndIf} $R0 != 3 ; ERROR_PATH_NOT_FOUND
              Goto canonicalFailed
            ${EndIf}
            ${ExitDo}
          ${EndIf}
          IntOp $5 $5 & 0x410 ; FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT
          ${If} $5 <> 0x10
            Goto canonicalFailed
          ${EndIf}
          StrCpy $1 $2
          ${If} $3 == ""
            ${ExitDo}
          ${EndIf}
        ${EndIf}
        IntOp $4 $4 + 1
      ${Loop}

      ; Append any absent suffix to the normalized volume GUID path of its parent.
      StrLen $4 $1
      ${If} $4 == 3
        IntOp $4 $4 - 1 ; keep the root separator in the suffix, if non-empty
      ${EndIf}
      StrCpy $5 $0 "" $4
      ; FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT
      System::Call 'kernel32::CreateFileW(w r1, i 0, i 7, p 0, i 3, i 0x02200000, p 0) p .r2'
      ${If} $2 == -1
        Goto canonicalFailed
      ${EndIf}
      System::Call 'kernel32::GetFinalPathNameByHandleW(p r2, w .r0, i ${NSIS_MAX_STRLEN}, i 1) i .r3'
      System::Call 'kernel32::CloseHandle(p r2)'
      StrLen $4 $5
      IntOp $4 $4 + $3
      IntOp $4 $4 + 1
      ${If} $3 == 0
      ${OrIf} $4 >= ${NSIS_MAX_STRLEN}
        Goto canonicalFailed
      ${EndIf}
      StrCpy $2 $0 1 -1
      ${If} $2 == "\"
        StrCpy $0 $0 -1
      ${EndIf}
      StrCpy $0 "$0$5"
      StrCpy $2 $0 1 -1
      ${If} $2 != "\"
        StrCpy $0 "$0\"
      ${EndIf}
      Goto canonicalDone

      canonicalFailed:
        StrCpy $0 ""
      canonicalDone:
        Pop $R0
        Pop $5
        Pop $4
        Pop $3
        Pop $2
        Pop $1
        Exch $0
    FunctionEnd
  !macroend

  !macro NerdSSHellReadInstallDirectory hive output
    ReadRegStr ${output} ${hive} "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} ${output} == ""
      ReadRegStr $R0 ${hive} "${UNINSTALL_REGISTRY_KEY}" UninstallString
      ${If} $R0 != ""
        ; Match electron-builder's fallback when the old install path is absent.
        !insertmacro GetInQuotes $R0 "$R0"
        Push $R0
        Call GetFileParent
        Pop ${output}
        ${If} ${output} == ""
          Goto scopeRefused
        ${EndIf}
      ${EndIf}
    ${EndIf}
  !macroend

  !macro NerdSSHellRequireSeparateDirectories first second
    StrLen $R0 ${first}
    StrCpy $R1 ${second} $R0
    StrLen $R0 ${second}
    StrCpy $R2 ${first} $R0
    ${If} ${first} == ""
    ${OrIf} ${second} == ""
    ${OrIf} ${first} == $R1
    ${OrIf} ${second} == $R2
      Goto scopeRefused
    ${EndIf}
  !macroend

  !macro NerdSSHellCheckInstallScope
    ${If} $installMode == "all"
      !insertmacro NerdSSHellReadInstallDirectory HKCU $R4
    ${Else}
      !insertmacro NerdSSHellReadInstallDirectory HKLM $R4
    ${EndIf}
    ${If} $R4 != ""
      Push $R4
      Call NerdSSHellCanonicalInstallDirectory
      Pop $R4
      Push $INSTDIR
      Call NerdSSHellCanonicalInstallDirectory
      Pop $R6
      !insertmacro NerdSSHellRequireSeparateDirectories $R4 $R6

      ; A selected scope's old uninstaller may remove a path different from /D.
      !insertmacro NerdSSHellReadInstallDirectory SHELL_CONTEXT $R5
      ${If} $R5 != ""
        Push $R5
        Call NerdSSHellCanonicalInstallDirectory
        Pop $R5
        !insertmacro NerdSSHellRequireSeparateDirectories $R4 $R5
      ${EndIf}
    ${EndIf}
    Goto scopeChecked

    scopeRefused:
      ${IfNot} ${Silent}
        MessageBox MB_OK|MB_ICONEXCLAMATION "Choose a separate install directory. The current-user and all-users installations must use different, non-overlapping directories."
      ${EndIf}
      SetErrorLevel 1638
      Quit
    scopeChecked:
  !macroend
!endif

!macro customCheckAppRunning
  ${nsProcess::FindProcess} "NerdSSHell.exe" $R0
  ${If} $R0 != 603
    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Close NerdSSHell normally before installing or removing it. Handle unsaved notes and Standard SSH work in the app first."
    ${EndIf}
    SetErrorLevel 1618
    Quit
  ${EndIf}
  ${nsProcess::FindProcess} "BetterSSH.exe" $R0
  ${If} $R0 != 603
    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Close the existing BetterSSH application normally first."
    ${EndIf}
    SetErrorLevel 1618
    Quit
  ${EndIf}
!macroend
