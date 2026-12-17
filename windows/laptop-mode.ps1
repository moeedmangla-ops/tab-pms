# TAB PMS laptop mode: one double-click to install (or update), start with Windows,
# back up daily to OneDrive, and put a "TAB PMS" icon on the desktop.
. "$PSScriptRoot\common.ps1"

Write-Host ""
Write-Host "TAB PMS - laptop mode" -ForegroundColor Cyan
Write-Host "Installs or updates the system on this laptop. Takes 5 to 15 minutes."

$installed = (Test-Path (Join-Path $Root ".env")) -and (Test-Path (Join-Path $Root "node_modules")) -and (Test-Path (Join-Path $Root ".next\BUILD_ID"))
if ($installed) {
  Step "Already installed: installing the latest version (your data is kept and backed up first)"
  & (Join-Path $PSScriptRoot "update.ps1")
} else {
  Step "First-time installation"
  & (Join-Path $PSScriptRoot "setup.ps1")
}

Step "Start with Windows, daily backup, no sleep on mains power"
& (Join-Path $PSScriptRoot "autostart.ps1")

Step "Desktop icon"
$desktop = [Environment]::GetFolderPath("Desktop")
$lnk = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desktop "TAB PMS.lnk"))
$lnk.TargetPath = Join-Path $PSScriptRoot "open.bat"
$lnk.WorkingDirectory = $Root
$lnk.IconLocation = "$env:SystemRoot\System32\shell32.dll,13"
$lnk.WindowStyle = 7
$lnk.Description = "Open TAB Consultants Practice Management"
$lnk.Save()
Write-Host "    'TAB PMS' icon added to your desktop"

Step "Starting TAB PMS"
Start-Process -FilePath (Join-Path $PSScriptRoot "start.bat") -WorkingDirectory $Root

Write-Host ""
Write-Host "Laptop mode is on." -ForegroundColor Green
Write-Host "  - Open the system any time with the TAB PMS icon on your desktop."
Write-Host "  - It starts by itself when you sign in to Windows."
Write-Host "  - It backs up every day at 13:00 to $(Get-BackupDir)"
Write-Host "  - Keep the laptop plugged in and on during working hours so reminders go out."
