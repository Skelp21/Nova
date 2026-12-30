; Yarvi installer hooks (Tauri NSIS).
; After installing, removes EVERY other installed copy of the app:
;   - old versions named "Nota", any "Yarvi" install in another folder,
;   - the .msi flavour, per-user (HKCU) and per-machine (HKLM 64/32) installs.
; The copy that was just installed ($INSTDIR) is kept.
; User data (playlists, settings) lives in AppData and is left untouched.
; Running copies are closed before installing.
; Finish page: Tauri's "desktop shortcut" + "run" checkboxes, plus our
; "start with Windows" checkbox. The install folder is chosen on Tauri's own page.

Var YarviAutoBox
Var YarviOldDir

!define YARVI_UNINST_ROOT "Software\Microsoft\Windows\CurrentVersion\Uninstall"

; $R0 index, $R1 key, $R2 name, $R3 uninstall cmd, $R4 prefix/tmp, $R5 location, $R7 tmp
!macro YARVI_REMOVE_OTHERS ROOT TAG ELEVATE
  StrCpy $R0 0
  yarvi_loop_${TAG}:
    EnumRegKey $R1 ${ROOT} "${YARVI_UNINST_ROOT}" $R0
    StrCmp $R1 "" yarvi_done_${TAG}
    IntOp $R0 $R0 + 1
    ReadRegStr $R2 ${ROOT} "${YARVI_UNINST_ROOT}\$R1" "DisplayName"
    ; is it ours? "Nota", "Yarvi", "Nota ...", "Yarvi ..."
    StrCmp $R2 "Nota" yarvi_match_${TAG}
    StrCmp $R2 "Yarvi" yarvi_match_${TAG}
    StrCpy $R4 $R2 5
    StrCmp $R4 "Nota " yarvi_match_${TAG}
    StrCpy $R4 $R2 6
    StrCmp $R4 "Yarvi " yarvi_match_${TAG} yarvi_loop_${TAG}

  yarvi_match_${TAG}:
    ReadRegStr $R3 ${ROOT} "${YARVI_UNINST_ROOT}\$R1" "UninstallString"
    ReadRegStr $R5 ${ROOT} "${YARVI_UNINST_ROOT}\$R1" "InstallLocation"
    ; strip quotes around the location, then skip the copy we just installed
    StrCpy $R4 $R5 1
    StrCmp $R4 '"' 0 +2
      StrCpy $R5 $R5 -1 1
    StrCmp $R5 "$INSTDIR" yarvi_loop_${TAG}
    StrCmp $R5 "$INSTDIR\" yarvi_loop_${TAG}
    StrCmp $R3 "" yarvi_loop_${TAG}

    DetailPrint "Удаляю другую версию: $R2 ($R5)"
    StrCpy $R4 $R3 7
    StrCmp $R4 "MsiExec" 0 yarvi_nsis_${TAG}
      ; MSI: the key name is the product code; msiexec asks for admin rights itself
      ExecWait 'msiexec.exe /x $R1 /qn /norestart'
      Goto yarvi_after_${TAG}
    yarvi_nsis_${TAG}:
      ; path of uninstall.exe without quotes
      StrCpy $R4 $R3 1
      StrCmp $R4 '"' 0 yarvi_noquote_${TAG}
        StrCpy $R7 $R3 "" 1
        Push $R7
        Call yarvi_cut_quote
        Pop $R7
        Goto yarvi_run_${TAG}
      yarvi_noquote_${TAG}:
        StrCpy $R7 $R3
      yarvi_run_${TAG}:
      IfFileExists "$R7" 0 yarvi_cleanup_${TAG}
      !if "${ELEVATE}" == "1"
        ; per-machine copy: needs admin, Windows shows one UAC prompt
        ExecShellWait "runas" "$R7" "/S"
      !else
        ExecWait '"$R7" /S'
      !endif
      Sleep 2000
    yarvi_cleanup_${TAG}:
      ; leftovers of the old folder (never our new one, never AppData)
      StrCmp $R5 "" yarvi_after_${TAG}
      IfFileExists "$R5\nota.exe" yarvi_rmdir_${TAG}
      IfFileExists "$R5\yarvi.exe" yarvi_rmdir_${TAG}
      IfFileExists "$R5\uninstall.exe" yarvi_rmdir_${TAG} yarvi_after_${TAG}
      yarvi_rmdir_${TAG}:
        Push $R5
        Call yarvi_remove_app_files
      DeleteRegKey ${ROOT} "${YARVI_UNINST_ROOT}\$R1"

  yarvi_after_${TAG}:
    ; if the key is gone the list shifted by one: step back so nothing is skipped;
    ; if it stayed (cancelled / no rights) we move on — no endless loop.
    ClearErrors
    ReadRegStr $R4 ${ROOT} "${YARVI_UNINST_ROOT}\$R1" "DisplayName"
    IfErrors 0 yarvi_loop_${TAG}
      IntOp $R0 $R0 - 1
      Goto yarvi_loop_${TAG}
  yarvi_done_${TAG}:
!macroend

;  Deletes only the app's own files from an old install folder, then the folder
;  itself if it is empty (never a recursive delete: the folder could be anywhere).
Function yarvi_remove_app_files
  Exch $0
  Delete "$0\yarvi.exe"
  Delete "$0\Yarvi.exe"
  Delete "$0\nota.exe"
  Delete "$0\uninstall.exe"
  Delete "$0\WebView2Loader.dll"
  RMDir "$0"
  Pop $0
FunctionEnd

; "C:\path\uninstall.exe" /args  ->  C:\path\uninstall.exe  (input without the first quote)
Function yarvi_cut_quote
  Exch $0
  Push $1
  Push $2
  StrCpy $1 0
  loop:
    StrCpy $2 $0 1 $1
    StrCmp $2 "" done
    StrCmp $2 '"' cut
    IntOp $1 $1 + 1
    Goto loop
  cut:
    StrCpy $0 $0 $1
  done:
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ; Close every running copy (any version, any folder, old name "Nota" too),
  ; with its child processes (yt-dlp, mini player), so files can be replaced
  ; and no "close the app" question is shown.
  DetailPrint "Закрываю запущенный Yarvi..."
  nsExec::Exec 'taskkill /F /T /IM yarvi.exe'
  Pop $0
  nsExec::Exec 'taskkill /F /T /IM nota.exe'
  Pop $0
  nsExec::Exec 'taskkill /F /T /IM "${MAINBINARYNAME}.exe"'
  Pop $0
  Sleep 800
  ; where the previous Yarvi was installed (if the user now picked another folder)
  ReadRegStr $YarviOldDir SHCTX "${UNINSTKEY}" "InstallLocation"
  StrCpy $0 $YarviOldDir 1
  StrCmp $0 '"' 0 +2
    StrCpy $YarviOldDir $YarviOldDir -1 1
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R7
  !insertmacro YARVI_REMOVE_OTHERS HKCU "hkcu" "0"
  SetRegView 64
  !insertmacro YARVI_REMOVE_OTHERS HKLM "hklm64" "1"
  SetRegView 32
  !insertmacro YARVI_REMOVE_OTHERS HKLM "hklm32" "1"
  SetRegView lastused
  Pop $R7
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  ; the previous copy was in another folder: remove its files there
  StrCmp $YarviOldDir "" yarvi_olddir_done
  StrCmp $YarviOldDir "$INSTDIR" yarvi_olddir_done
  StrCmp $YarviOldDir "$INSTDIR\" yarvi_olddir_done
    DetailPrint "Удаляю старую копию: $YarviOldDir"
    Push $YarviOldDir
    Call yarvi_remove_app_files
  yarvi_olddir_done:
  ; old uninstallers may have removed shared shortcuts: put ours back
  ; (the desktop shortcut is a checkbox on the last page)
  Delete "$DESKTOP\Nota.lnk"
  Delete "$SMPROGRAMS\Nota.lnk"
  IfFileExists "$SMPROGRAMS\Yarvi.lnk" +2
    CreateShortCut "$SMPROGRAMS\Yarvi.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe" 0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$DESKTOP\Yarvi.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Yarvi"
!macroend

; ---------- extra page after installing: "Start with Windows" ----------
; (its own page right before the finish page: no fiddling with the finish page layout)
!macro NSIS_HOOK_PREFINISHPAGE
  Page custom YarviOptionsPage YarviOptionsLeave

  Function YarviOptionsPage
    ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
    !insertmacro MUI_HEADER_TEXT "Дополнительно" "Как запускать Yarvi"
    nsDialogs::Create 1018
    Pop $0
    ${IfThen} $0 == error ${|} Abort ${|}
    ${NSD_CreateCheckbox} 0 12u 100% 12u "Запускать Yarvi вместе с Windows (свёрнутым, не мешает)"
    Pop $YarviAutoBox
    ReadRegStr $1 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Yarvi"
    StrCmp $1 "" +2
      ${NSD_Check} $YarviAutoBox
    ${NSD_CreateLabel} 0 34u 100% 24u "Можно изменить позже: запусти установщик ещё раз или убери Yarvi из автозагрузки в Диспетчере задач."
    Pop $1
    nsDialogs::Show
  FunctionEnd

  Function YarviOptionsLeave
    ${NSD_GetState} $YarviAutoBox $0
    ${If} $0 == ${BST_CHECKED}
      WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Yarvi" '"$INSTDIR\${MAINBINARYNAME}.exe" --autostart'
    ${Else}
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Yarvi"
    ${EndIf}
  FunctionEnd
!macroend
