!ifdef BUILD_UNINSTALLER
!include "nsDialogs.nsh"
!include "TextFunc.nsh"

Var SmDefaultRoot
Var SmDataLocation
Var SmDataId
Var SmCleanupReport
Var SmCleanupControl
Var SmCleanupDescription
Var SmDeleteData

!macro customUnWelcomePage
  UninstPage custom un.SolveMateDataPage un.SolveMateDataLeave

  Function un.SolveMateDataPage
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    InitPluginsDir
    ${If} $installMode == "all"
      SetShellVarContext current
    ${EndIf}
    StrCpy $SmDefaultRoot "$APPDATA\SolveMate\data"
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
    StrCpy $SmCleanupReport "$PLUGINSDIR\solvemate-directory.txt"
    StrCpy $SmDataLocation ""
    StrCpy $SmDataId ""
    StrCpy $SmDeleteData ${BST_UNCHECKED}
    Delete "$SmCleanupReport"
    nsExec::Exec '"$INSTDIR\resources\local\solvemate-local\solvemate-local.exe" --data-directory "$SmDefaultRoot" --location-output "$SmCleanupReport"'
    Pop $0
    ${If} $0 == "0"
      ClearErrors
      FileOpen $1 "$SmCleanupReport" r
      ${IfNot} ${Errors}
        FileReadUTF16LE $1 $SmDataLocation
        FileReadUTF16LE $1 $SmDataId
        FileClose $1
        ${un.TrimNewLines} $SmDataLocation $SmDataLocation
        ${un.TrimNewLines} $SmDataId $SmDataId
      ${EndIf}
    ${EndIf}

    !insertmacro MUI_HEADER_TEXT "卸载 SolveMate" "选择卸载时如何处理用户数据。"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 12u "用户数据目录"
    Pop $0
    ${If} $SmDataLocation == ""
      StrCpy $SmDataLocation "无法读取当前目录。卸载程序将保留用户数据。"
    ${EndIf}
    ${NSD_CreateText} 0 15u 100% 14u "$SmDataLocation"
    Pop $0
    SendMessage $0 ${EM_SETREADONLY} 1 0
    ${NSD_CreateCheckbox} 0 42u 100% 12u "同时删除用户数据"
    Pop $SmCleanupControl
    ${If} $SmDataId == ""
      EnableWindow $SmCleanupControl 0
    ${EndIf}
    ${NSD_CreateLabel} 0 62u 100% 32u "卸载后保留用户数据。"
    Pop $SmCleanupDescription
    ${NSD_OnClick} $SmCleanupControl un.SolveMateDataChanged
    GetDlgItem $0 $HWNDPARENT 1
    ${NSD_SetText} $0 "卸载"
    nsDialogs::Show
  FunctionEnd

  Function un.SolveMateDataChanged
    Pop $0
    ${NSD_GetState} $SmCleanupControl $1
    GetDlgItem $0 $HWNDPARENT 1
    ${If} $1 == ${BST_CHECKED}
      ${NSD_SetText} $0 "卸载并删除数据"
      ${NSD_SetText} $SmCleanupDescription "将删除此目录中的对话、笔记、资料副本、设置和备份。"
    ${Else}
      ${NSD_SetText} $0 "卸载"
      ${NSD_SetText} $SmCleanupDescription "卸载后保留用户数据。"
    ${EndIf}
  FunctionEnd

  Function un.SolveMateDataLeave
    ${NSD_GetState} $SmCleanupControl $SmDeleteData
    GetDlgItem $0 $HWNDPARENT 1
    ${NSD_SetText} $0 "$(^NextBtn)"
  FunctionEnd
!macroend

!macro customUnInstall
  ${IfNot} ${Silent}
    ${IfNot} ${isUpdated}
      ${If} $SmDeleteData == ${BST_CHECKED}
      ${AndIf} $SmDataId != ""
        Delete "$SmCleanupReport"
        nsExec::Exec '"$INSTDIR\resources\local\solvemate-local\solvemate-local.exe" --data-directory "$SmDefaultRoot" --delete-data "$SmDataLocation" --store-id "$SmDataId" --location-output "$SmCleanupReport"'
        Pop $0
        ${If} $0 != "0"
          StrCpy $2 "未能删除用户数据，请检查目录权限或关闭正在使用数据的程序。"
          ClearErrors
          FileOpen $1 "$SmCleanupReport" r
          ${IfNot} ${Errors}
            FileReadUTF16LE $1 $2
            FileClose $1
            ${un.TrimNewLines} $2 $2
          ${EndIf}
          MessageBox MB_ICONEXCLAMATION|MB_OK "$2"
          Abort "User data cleanup failed."
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
!endif
