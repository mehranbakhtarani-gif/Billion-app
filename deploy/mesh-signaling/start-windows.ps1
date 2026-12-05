$ErrorActionPreference = 'Stop'

$Root = $PSScriptRoot
$CertFile = Join-Path $Root 'certs\fullchain.pem'
$KeyFile = Join-Path $Root 'certs\privkey.pem'
$PeerKeyFile = Join-Path $Root '.peerjs-key'

if (-not (Test-Path $CertFile) -or -not (Test-Path $KeyFile)) {
  Write-Host 'TLS certificate files are missing.' -ForegroundColor Red
  Write-Host "Expected certificate: $CertFile"
  Write-Host "Expected private key: $KeyFile"
  Write-Host 'The certificate must be trusted by both Android phones and include the LAN hostname/IP in its SAN.'
  exit 1
}

if (-not $env:PEERJS_KEY) {
  if (Test-Path $PeerKeyFile) {
    $env:PEERJS_KEY = (Get-Content -Raw $PeerKeyFile).Trim()
  } else {
    $Bytes = New-Object byte[] 32
    $Rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
      $Rng.GetBytes($Bytes)
    } finally {
      $Rng.Dispose()
    }
    $env:PEERJS_KEY = ([System.BitConverter]::ToString($Bytes) -replace '-', '').ToLowerInvariant()
    [System.IO.File]::WriteAllText($PeerKeyFile, $env:PEERJS_KEY, [System.Text.UTF8Encoding]::new($false))
    Write-Host "Generated PeerServer key and saved it to $PeerKeyFile" -ForegroundColor Yellow
    Write-Host "Enter this key in Billion's signaling settings on all three devices: $env:PEERJS_KEY" -ForegroundColor Yellow
  }
}

if (-not (Get-Command peerjs -ErrorAction SilentlyContinue)) {
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw 'Node.js/npm is not installed. Install Node.js LTS first.'
  }
  Write-Host 'Installing the small PeerJS signaling server package...'
  npm install --global peer@1.0.2
  if ($LASTEXITCODE -ne 0) { throw 'PeerServer installation failed.' }
}

$PeerJsCommand = Get-Command peerjs -ErrorAction SilentlyContinue
if (-not $PeerJsCommand) {
  $NpmGlobalPrefix = (npm config get prefix).Trim()
  if ($NpmGlobalPrefix -and (Test-Path $NpmGlobalPrefix)) {
    $env:PATH = $NpmGlobalPrefix + [System.IO.Path]::PathSeparator + $env:PATH
    $PeerJsCommand = Get-Command peerjs -ErrorAction SilentlyContinue
  }
}
if (-not $PeerJsCommand) {
  throw 'PeerJS CLI was installed but peerjs.cmd is not available on PATH. Reopen PowerShell or add npm global prefix to PATH.'
}

Write-Host 'Starting Billion local signaling server on port 9000...'
Write-Host 'Keep this PowerShell window open while the phones are syncing.'
& $PeerJsCommand.Source --port 9000 --key $env:PEERJS_KEY --path /peerjs --sslkey $KeyFile --sslcert $CertFile
if ($LASTEXITCODE -ne 0) { throw 'PeerServer exited with an error.' }
