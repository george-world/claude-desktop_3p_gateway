Option Explicit
Dim shell, files, root, entry, result
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
root = files.GetParentFolderName(files.GetParentFolderName(WScript.ScriptFullName))
entry = files.BuildPath(root, "src\free-bridge.mjs")

' Run hidden and keep the exit status so startup failures are visible.
' Node checks for an existing instance before opening the default browser.
On Error Resume Next
result = shell.Run("node.exe --use-system-ca """ & entry & """ --open-dashboard", 0, True)
If Err.Number <> 0 Then
  MsgBox "Cannot launch Node.js. Check that Node.js 24 is on PATH.", vbCritical, "Claude Gateway"
  WScript.Quit 1
End If
On Error GoTo 0
If result <> 0 Then
  MsgBox "Gateway exited with an error. Check ports 38681-38780 and run npm start in " & root & " for details.", vbCritical, "Claude Gateway"
End If
WScript.Quit result
