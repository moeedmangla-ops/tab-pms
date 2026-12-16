# Unlocks an account: clears two-factor (a new QR code appears at next sign-in),
# clears a lockout, and optionally sets a new password. Use when you lost your
# authenticator and no other administrator can reset it in Settings -> Users.
. "$PSScriptRoot\common.ps1"
$psql = Join-Path (Find-PgBin) "psql.exe"
$url = Get-DbUrl

# SQL goes through a file: Windows PowerShell 5.1 mangles quotes passed to programs.
function Invoke-Sql($sql) {
  $f = [IO.Path]::GetTempFileName()
  [IO.File]::WriteAllText($f, $sql, (New-Object Text.UTF8Encoding $false))
  $out = & $psql $url -v ON_ERROR_STOP=1 -tA -f $f
  $code = $LASTEXITCODE
  Remove-Item $f -ErrorAction SilentlyContinue
  if ($code -ne 0) { throw "The database command failed. Is PostgreSQL running?" }
  return $out
}

Step "Which account?"
$email = (Read-Host "Email address you sign in with").Trim().ToLower()
if ($email -notmatch "^[^@\s'`"]+@[^@\s'`"]+$") { throw "That does not look like an email address." }
$name = Invoke-Sql "SELECT name FROM ""user"" WHERE lower(email) = '$email';"
if (-not $name) {
  Write-Host "No account with that email. Accounts in this system:" -ForegroundColor Yellow
  Invoke-Sql "SELECT email FROM ""user"" ORDER BY email;" | ForEach-Object { Write-Host "  $_" }
  exit 1
}
Write-Host "    Found: $name"

$setPw = ""
$sec = Read-Host "New password (12+ characters), or just press Enter to keep your current password" -AsSecureString
$pw = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
if ($pw) {
  if ($pw.Length -lt 12) { throw "The password must be at least 12 characters." }
  $env:TAB_NEWPW = $pw
  $hash = (& node -e "console.log(require('bcryptjs').hashSync(process.env.TAB_NEWPW, 12))").Trim()
  Remove-Item Env:\TAB_NEWPW
  if ($hash -notmatch '^\$2[aby]\$') { throw "Could not prepare the new password. Run setup.bat once, then try again." }
  $setPw = ", ""passwordHash"" = '$hash'"
}

Step "Unlocking"
Invoke-Sql @"
UPDATE "user" SET "totpEnabled" = false, "totpSecret" = NULL, "failedLoginCount" = 0, "lockedUntil" = NULL, "isActive" = true $setPw WHERE lower(email) = '$email';
UPDATE session SET "revokedAt" = now() WHERE "revokedAt" IS NULL AND "userId" IN (SELECT id FROM "user" WHERE lower(email) = '$email');
INSERT INTO audit_log ("userId", action, "tableName", "recordId", field, "newValue")
  SELECT id, 'UPDATE', 'user', id, 'login', 'two-factor reset$(if ($pw) { ' and password changed' }) with reset-login script on this computer' FROM "user" WHERE lower(email) = '$email';
"@ | Out-Null

Write-Host ""
Write-Host "Done. Sign in at http://localhost:3000 as $email" -ForegroundColor Green
Write-Host "A new QR code appears: scan it with Microsoft Authenticator to set up two-factor again."
