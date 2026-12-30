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

; ---------- last page: "Start with Windows" checkbox ----------
!macro NSIS_HOOK_PREFINISHPAGE
  ; Adds the checkbox right under the lowest checkbox of the finish page
  ; ("create desktop shortcut"), with the same spacing as between Tauri's two.
  Function YarviFinishShow
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    Push $7
    Push $8
    Push $9
    ; $0 page, $1 iterator, $2 lowest top, $3 its left, $4 width, $5 height, $6 second-lowest top
    FindWindow $0 "#32770" "" $HWNDPARENT
    StrCpy $1 0
    StrCpy $2 -1
    StrCpy $6 -1
    System::Call "*(i,i,i,i)p.r9"
    yarvi_find:
      FindWindow $1 "Button" "" $0 $1
      StrCmp $1 0 yarvi_found
      System::Call "user32::GetWindowRect(p r1, p r9)"
      System::Call "user32::MapWindowPoints(p 0, p r0, p r9, i 2)"
      System::Call "*$9(i.r7,i.r8,i,i)"
      IntCmp $8 $2 yarvi_find yarvi_second
        ; new lowest
        StrCpy $6 $2
        StrCpy $2 $8
        StrCpy $3 $7
        System::Call "*$9(i,i,i.r4,i.r5)"
        IntOp $4 $4 - $3
        IntOp $5 $5 - $2
        Goto yarvi_find
      yarvi_second:
        IntCmp $8 $6 yarvi_find yarvi_find
        StrCpy $6 $8
        Goto yarvi_find
    yarvi_found:
    System::Free $9

    ${NSD_CreateCheckbox} 120u 160u 195u 10u "Запускать Yarvi вместе с Windows"
    Pop $YarviAutoBox
    SetCtlColors $YarviAutoBox "" "${MUI_BGCOLOR}"
    ReadRegStr $7 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Yarvi"
    StrCmp $7 "" +2
      ${NSD_Check} $YarviAutoBox

    IntCmp $2 0 yarvi_show_done yarvi_show_done
    ; step: distance between the two checkboxes, else height + 6
    StrCpy $7 $5
    IntOp $7 $7 + 6
    IntCmp $6 0 yarvi_place yarvi_place
      StrCpy $7 $2
      IntOp $7 $7 - $6
    yarvi_place:
    IntOp $8 $2 + $7
    System::Call "user32::SetWindowPos(p $YarviAutoBox, p 0, i r3, i r8, i r4, i r5, i 0x14)"
    yarvi_show_done:
    Pop $9
    Pop $8
    Pop $7
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  Function YarviFinishLeave
    Push $0
    ${NSD_GetState} $YarviAutoBox $0
    ${If} $0 == ${BST_CHECKED}
      WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Yarvi" '"$INSTDIR\${MAINBINARYNAME}.exe" --autostart'
    ${Else}
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Yarvi"
    ${EndIf}
    Pop $0
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_SHOW YarviFinishShow
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE YarviFinishLeave
!macroend
