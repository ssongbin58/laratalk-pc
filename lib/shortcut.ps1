# RaraTalk PC - tiny worker that stamps the family-illustration icon on desktop shortcuts.
#
# Called by shortcut.mjs. All decisions (which .lnk belongs to RaraTalk) are made in Node;
# this script only does two mechanical jobs:
#   -Scan              ... report desktop folders and the .lnk files found in them as JSON
#   -Plan <json file>  ... apply the icon / create the shortcut described in that JSON
#
# Runs on Windows PowerShell 5.1, which ships with Windows. No extra install.
# Kept ASCII-only on purpose: Windows PowerShell reads .ps1 as ANSI unless it has a BOM.
param(
  [switch]$Scan,
  [string]$Plan = ""
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

# Desktop folders (local, plus OneDrive-redirected ones) - existing only, no duplicates
function Get-DesktopDirs {
  $list = New-Object System.Collections.ArrayList
  $candidates = @(
    [Environment]::GetFolderPath("Desktop"),
    (Join-Path $env:USERPROFILE "Desktop")
  )
  if ($env:OneDrive) { $candidates += (Join-Path $env:OneDrive "Desktop") }
  if ($env:OneDriveCommercial) { $candidates += (Join-Path $env:OneDriveCommercial "Desktop") }
  foreach ($c in $candidates) {
    if ([string]::IsNullOrWhiteSpace($c)) { continue }
    if (-not (Test-Path -LiteralPath $c)) { continue }
    $full = (Resolve-Path -LiteralPath $c).Path
    $seen = $false
    foreach ($have in $list) { if ($have -ieq $full) { $seen = $true } }
    if (-not $seen) { [void]$list.Add($full) }
  }
  return , $list
}

function Send-ChangeNotify {
  # Tell Explorer that icons changed, so the new icon shows up right away.
  try {
    if (-not ("Lara.Shell" -as [type])) {
      Add-Type -Namespace Lara -Name Shell -MemberDefinition @"
[System.Runtime.InteropServices.DllImport("shell32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern void SHChangeNotify(int eventId, int flags, System.IntPtr item1, System.IntPtr item2);
"@
    }
    [Lara.Shell]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
  } catch {}
}

if ($Scan) {
  $shell = New-Object -ComObject WScript.Shell
  $dirs = Get-DesktopDirs
  $items = New-Object System.Collections.ArrayList
  foreach ($dir in $dirs) {
    $files = @()
    try { $files = Get-ChildItem -LiteralPath $dir -Filter *.lnk -File -ErrorAction SilentlyContinue } catch { $files = @() }
    foreach ($f in $files) {
      try {
        $sc = $shell.CreateShortcut($f.FullName)
        [void]$items.Add([pscustomobject]@{
          path        = $f.FullName
          name        = $f.Name
          target      = [string]$sc.TargetPath
          args        = [string]$sc.Arguments
          icon        = [string]$sc.IconLocation
          description = [string]$sc.Description
        })
      } catch {}
    }
  }
  $primary = [Environment]::GetFolderPath("Desktop")
  [pscustomobject]@{
    ok        = $true
    desktop   = $primary
    desktops  = @($dirs)
    shortcuts = @($items)
  } | ConvertTo-Json -Depth 6 -Compress
  exit 0
}

if ($Plan) {
  $data = Get-Content -LiteralPath $Plan -Raw -Encoding UTF8 | ConvertFrom-Json
  $shell = New-Object -ComObject WScript.Shell
  $updated = New-Object System.Collections.ArrayList
  $failed = New-Object System.Collections.ArrayList
  foreach ($p in @($data.update)) {
    if ([string]::IsNullOrWhiteSpace($p)) { continue }
    if (-not (Test-Path -LiteralPath $p)) { continue }
    try {
      $sc = $shell.CreateShortcut($p)
      $sc.IconLocation = ([string]$data.icon) + ",0"
      $sc.Save()
      [void]$updated.Add($p)
    } catch {
      [void]$failed.Add($p)
    }
  }
  $created = ""
  if ($data.create) {
    try {
      $sc = $shell.CreateShortcut([string]$data.create.path)
      $sc.TargetPath = [string]$data.create.target
      $sc.WorkingDirectory = [string]$data.create.workingDirectory
      $sc.IconLocation = ([string]$data.icon) + ",0"
      if ($data.create.description) { $sc.Description = [string]$data.create.description }
      $sc.WindowStyle = 1
      $sc.Save()
      $created = [string]$data.create.path
    } catch {
      [void]$failed.Add([string]$data.create.path)
    }
  }
  Send-ChangeNotify
  [pscustomobject]@{
    ok      = $true
    updated = @($updated)
    created = $created
    failed  = @($failed)
  } | ConvertTo-Json -Depth 5 -Compress
  exit 0
}

[pscustomobject]@{ ok = $false; error = "usage: -Scan | -Plan <file>" } | ConvertTo-Json -Compress
exit 2
