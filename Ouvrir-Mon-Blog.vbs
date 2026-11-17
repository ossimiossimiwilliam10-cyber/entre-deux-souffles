Option Explicit

Dim objFSO, objShell, strBaseDir, strHost, strPort, strBaseUrl, strHealthUrl
Dim intExitCode, intAnswer, i, blnReady

Set objFSO = CreateObject("Scripting.FileSystemObject")
Set objShell = CreateObject("WScript.Shell")

strBaseDir = objFSO.GetParentFolderName(WScript.ScriptFullName)
objShell.CurrentDirectory = strBaseDir

strHost = objShell.ExpandEnvironmentStrings("%HOST%")
If strHost = "%HOST%" Or Trim(strHost) = "" Then
  strHost = "127.0.0.1"
End If

strPort = objShell.ExpandEnvironmentStrings("%PORT%")
If strPort = "%PORT%" Or Trim(strPort) = "" Then
  strPort = "3000"
End If

strBaseUrl = "http://" & strHost & ":" & strPort
strHealthUrl = strBaseUrl & "/api/health"

Function CheckHealth(url)
  On Error Resume Next
  Dim http
  CheckHealth = False

  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  If Err.Number <> 0 Then
    Err.Clear
    Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
  End If
  If Err.Number <> 0 Or http Is Nothing Then
    Err.Clear
    Exit Function
  End If

  http.SetTimeouts 800, 800, 800, 800
  http.Open "GET", url, False
  http.Send
  If Err.Number = 0 Then
    If http.Status = 200 Then
      CheckHealth = True
    End If
  End If
  Err.Clear
  Set http = Nothing
End Function

intExitCode = objShell.Run("cmd /c node -v", 0, True)
If intExitCode <> 0 Then
  intAnswer = MsgBox( _
    "Pour ouvrir votre blog sur cet ordinateur, un petit programme gratuit (Node.js) doit " & ChrW(234) & "tre install" & ChrW(233) & " une seule fois." & vbCrLf & vbCrLf & _
    "Souhaitez-vous ouvrir le site officiel (https://nodejs.org) pour le t" & ChrW(233) & "l" & ChrW(233) & "charger ?", _
    vbYesNo + vbInformation, _
    "Entre deux souffles" _
  )
  If intAnswer = vbYes Then
    objShell.Run "https://nodejs.org", 1, False
  End If
  WScript.Quit 1
End If

If CheckHealth(strHealthUrl) Then
  objShell.Run strBaseUrl, 1, False
  WScript.Quit 0
End If

objShell.Run "node server.js", 0, False

blnReady = False
For i = 1 To 50
  WScript.Sleep 300
  If CheckHealth(strHealthUrl) Then
    blnReady = True
    Exit For
  End If
Next

If blnReady Then
  objShell.Run strBaseUrl, 1, False
Else
  MsgBox _
    "Votre blog met plus de temps que pr" & ChrW(233) & "vu " & ChrW(224) & " s'ouvrir." & vbCrLf & _
    "Merci de r" & ChrW(233) & "essayer dans un instant.", _
    vbExclamation, _
    "Entre deux souffles"
  WScript.Quit 1
End If
