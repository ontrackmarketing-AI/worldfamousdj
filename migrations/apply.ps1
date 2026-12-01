# Apply Phase 0 migrations to Neon (or any Postgres).
# Usage:
#   $env:DATABASE_URL = 'postgresql://…'
#   .\migrations\apply.ps1
$ErrorActionPreference = 'Stop'

if (-not $env:DATABASE_URL) {
  Write-Error 'DATABASE_URL is required'
}

$files = Get-ChildItem -Path $PSScriptRoot -Filter '0*.sql' | Sort-Object Name
foreach ($f in $files) {
  Write-Host "→ Applying $($f.Name)"
  & psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f $f.FullName
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
Write-Host '✓ Phase 0 migrations applied'
