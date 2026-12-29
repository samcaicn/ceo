Unicode true
Name "CEOBuddy path contract"
OutFile "checked-paths.exe"
RequestExecutionLevel user
SilentInstall silent
!include "windows-program-directory.nsh"

!macro ExpectTarget input mode expected
  Push "${input}"
  Push "${mode}"
  Call PHProgramDestination
  Pop $0
  StrCmp $0 "${expected}" +3
  SetErrorLevel 1
  Quit
!macroend

Section
  !insertmacro ExpectTarget "D:\" "browse" "D:\CEOBuddy"
  !insertmacro ExpectTarget "D:\Apps" "browse" "D:\Apps\CEOBuddy"
  !insertmacro ExpectTarget "D:\CEOBuddy\" "browse" "D:\CEOBuddy"
  !insertmacro ExpectTarget "D:\Apps\CEOBuddy Tools\中文" "browse" "D:\Apps\CEOBuddy Tools\中文\CEOBuddy"
  !insertmacro ExpectTarget "D:\Apps\..\." "typed" "D:\CEOBuddy"
  !insertmacro ExpectTarget "D:\Apps\Chosen" "typed" "D:\Apps\Chosen"
  !insertmacro ExpectTarget "\\server\share\" "typed" "\\server\share\CEOBuddy"
  !insertmacro ExpectTarget "\\server\share" "browse" "\\server\share\CEOBuddy"
  !insertmacro ExpectTarget "\\server\share\CEOBuddy" "browse" "\\server\share\CEOBuddy"
  !insertmacro ExpectTarget "\\server" "typed" ""
  !insertmacro ExpectTarget "D:relative" "typed" ""
  !insertmacro ExpectTarget "relative" "typed" ""
  !insertmacro ExpectTarget "\\?\D:\" "typed" ""
SectionEnd
