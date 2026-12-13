# Creates the settings files for running the API, worker and monitor on this PC (docs/local-tunnel.md).
# It only writes local files: nothing is sent anywhere and nothing in Supabase changes.
# An existing file is never touched. Passwords are generated here, written to the ignored files and not printed.
param(
  [Parameter(Mandatory = $true)][ValidatePattern('^[a-z0-9]{20}$')][string]$ProjectRef,
  [Parameter(Mandatory = $true)][ValidatePattern('^[a-z0-9-]+\.pooler\.supabase\.com$')][string]$PoolerHost,
  [Parameter(Mandatory = $true)][string]$CaCert,
  [string]$OutDir = ''
)
$ErrorActionPreference = 'Stop'
# Here, not as a parameter default: Windows PowerShell 5.1 leaves $PSScriptRoot empty there under -File.
if (-not $OutDir) { $OutDir = Split-Path -Parent $PSScriptRoot }

if (-not (Test-Path -LiteralPath $CaCert -PathType Leaf)) { throw "Certificate file not found: $CaCert" }
$cert = [uri]::EscapeDataString((Resolve-Path -LiteralPath $CaCert).ProviderPath.Replace('\', '/'))
$out = (Resolve-Path -LiteralPath $OutDir).ProviderPath
$roleFile = Join-Path $out '.env.roles.sql'
$needsRole = @('.env.api', '.env.worker', '.env.monitor' | Where-Object { -not (Test-Path -LiteralPath (Join-Path $out $_)) })
if ($needsRole.Count -gt 0 -and (Test-Path -LiteralPath $roleFile)) {
  throw '.env.roles.sql from an earlier run is still there. Run it in Supabase or delete it first.'
}

function New-RandomText {
  $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $byte = New-Object byte[] 1
  $text = ''
  while ($text.Length -lt 40) {
    $rng.GetBytes($byte)
    if ($byte[0] -lt 248) { $text += $alphabet[$byte[0] % 62] } # 248 = 4 x 62: every letter equally likely
  }
  $rng.Dispose()
  return $text
}

function Get-DatabaseUrl([string]$User, [string]$Password) {
  return "postgresql://$User.${ProjectRef}:$Password@${PoolerHost}:5432/postgres?sslmode=verify-full&sslrootcert=$cert"
}

# Written without a byte-order mark: Node would read it as part of the first name.
function Write-NewFile([string]$Name, [string[]]$Lines) {
  [System.IO.File]::WriteAllLines((Join-Path $out $Name), $Lines)
  Write-Host "created  $Name"
}

$mailToken = New-RandomText
$roleSql = @()
$common = @('APP_ENV=development', "DB_ALLOWED_HOSTS=$PoolerHost", 'DB_CONNECT_TIMEOUT_MS=15000')

foreach ($name in '.env.api', '.env.worker', '.env.monitor', '.env.migrate') {
  if (Test-Path -LiteralPath (Join-Path $out $name)) { Write-Host "kept     $name (already there)"; continue }
  $password = New-RandomText
  switch ($name) {
    '.env.api' {
      $roleSql += "ALTER ROLE api PASSWORD '$password';"
      Write-NewFile $name ($common + @(
          "DATABASE_URL=`"$(Get-DatabaseUrl 'api' $password)`"", 'DB_POOL_MAX=4',
          "SUPABASE_URL=https://$ProjectRef.supabase.co", 'DASHBOARD_ORIGINS=http://localhost:5173',
          'HOST=127.0.0.1', 'PORT=3001',
          '# Only the tunnel program on this PC may say who the visitor is.', 'TRUSTED_PROXIES=127.0.0.1',
          '# Email alerts (optional, see docs/local-tunnel.md)', "#ALERT_TOKEN_SECRET=$mailToken"))
    }
    '.env.worker' {
      $roleSql += "ALTER ROLE worker_core PASSWORD '$password';"
      Write-NewFile $name ($common + @(
          "WORKER_DATABASE_URL=`"$(Get-DatabaseUrl 'worker_core' $password)`"", 'DB_POOL_MAX=5',
          '# Email alerts (optional): remove the # from ALL lines below, and from ALERT_TOKEN_SECRET in .env.api',
          "#ALERT_TOKEN_SECRET=$mailToken", '#EMAIL_PROVIDER=smtp', '#SMTP_HOST=smtp.gmail.com', '#SMTP_PORT=587',
          '#SMTP_USER=', '#SMTP_PASS=', '#EMAIL_FROM=', '#DASHBOARD_URL=http://localhost:5173',
          '#PUBLIC_API_URL=https://CHANGE-ME.trycloudflare.com'))
    }
    '.env.monitor' {
      $roleSql += "ALTER ROLE worker_monitor PASSWORD '$password';"
      Write-NewFile $name ($common + @(
          "MONITOR_DATABASE_URL=`"$(Get-DatabaseUrl 'worker_monitor' $password)`"", 'DB_POOL_MAX=4',
          '# Keeps checks away from this PC and your home network. Leave it false.', 'ALLOW_PRIVATE_TARGETS=false',
          '# Name servers for checks. Node often finds none on Windows. Cloudflare and Google see the host names you check.',
          'MONITOR_DNS_SERVERS=1.1.1.1,8.8.8.8'))
    }
    '.env.migrate' {
      Write-NewFile $name ($common + @(
          '# Put your Supabase database password in place of the capitals (percent-encode symbols).',
          "MIGRATOR_DATABASE_URL=`"$(Get-DatabaseUrl 'postgres' 'PUT-DATABASE-PASSWORD-HERE')`""))
    }
  }
}

if ($roleSql.Count -gt 0) {
  Write-NewFile '.env.roles.sql' $roleSql
  Write-Host 'Next: run .env.roles.sql in the Supabase SQL editor, then delete it (docs/local-tunnel.md, step 4).'
}
