# Holt das Hauptfenster eines Prozesses nach ganz vorn und hält es dort (TOPMOST), damit kein anderes Fenster
# (Terminal, Editor) das Bildschirmfoto verdeckt. Popups, die Firefox öffnet, gehören dem Fenster und liegen dann ebenfalls vorn.
# Aufruf: powershell -File tools/topmost.ps1 -ProcessId 1234
param([Parameter(Mandatory = $true)][int]$ProcessId)
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class TopWin {
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@
$handle = (Get-Process -Id $ProcessId).MainWindowHandle
if ($handle -eq [IntPtr]::Zero) { Write-Error "Kein Hauptfenster für Prozess $ProcessId"; exit 1 }
[TopWin]::ShowWindow($handle, 9) | Out-Null                       # SW_RESTORE (falls minimiert)
[TopWin]::SetWindowPos($handle, [IntPtr](-1), 0, 0, 0, 0, 0x0043) | Out-Null   # HWND_TOPMOST, NOMOVE|NOSIZE|SHOWWINDOW
[TopWin]::SetForegroundWindow($handle) | Out-Null
