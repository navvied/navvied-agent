!macro NSIS_HOOK_PREINSTALL
  Delete "$INSTDIR\navvied.exe.old"
  Delete "$INSTDIR\navvied.exe.old.*"
  Push $0
  System::Call "kernel32::GetTickCount()i.r0"
  Rename "$INSTDIR\navvied.exe" "$INSTDIR\navvied.exe.old.$0"
  Pop $0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\navvied.exe.old"
  Delete "$INSTDIR\navvied.exe.old.*"
!macroend
