# Setzt den echten Mauszeiger auf eine Bildschirmposition (physische Pixel), damit Hover-Zustände sichtbar werden.
# Aufruf: powershell -File tools/mouse.ps1 -PosX 100 -PosY 200
param([Parameter(Mandatory = $true)][int]$PosX, [Parameter(Mandatory = $true)][int]$PosY)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class MouseDpi {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
[MouseDpi]::SetProcessDPIAware() | Out-Null
[System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point($PosX, $PosY)
