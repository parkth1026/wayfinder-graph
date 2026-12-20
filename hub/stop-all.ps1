# Stop-WayfinderGraph.cmd 无参形态。只请求让位，不强杀。
param([string]$Root = "")
$ErrorActionPreference = "Stop"
$explicitRoot = [bool]$Root
if (-not $Root) { $Root = Join-Path $env:LOCALAPPDATA "AES\wayfinder-graph" }
$Root = [IO.Path]::GetFullPath($Root).TrimEnd('\')
$registryFile = Join-Path $Root "backends.json"
$identities = Join-Path $Root "identities"

function Read-Record($file) {
  if (Test-Path -LiteralPath $file) {
    Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
  }
}

function Test-Number($value, $max) {
  return ($value -is [int] -or $value -is [long]) -and $value -gt 0 -and $value -le $max
}

function Test-Owner($entry, $kind) {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $($entry.pid) AND Name = 'node.exe'"
  if (!$proc.ExecutablePath -or !$proc.CommandLine) { return $false }
  # Node spawn 只传完整路径与独立参数。拒绝嵌套引号、重复参数和其他启动形式。
  $line = $proc.CommandLine
  if ($line -cnotmatch '\A(?:"[^"]+"|[^\s"]+)(?: (?:"[^"]+"|[^\s"]+))*\z') { return $false }
  $argv = @([regex]::Matches($line, '"[^"]+"|[^\s"]+') | ForEach-Object { $_.Value.Trim('"') })
  if ($argv[0] -ne $proc.ExecutablePath -or $argv[1] -notmatch '^[a-z]:\\') { return $false }
  $script = if ($kind -eq 'hub') { 'hub\hub.ts' } else { 'server\index.ts' }
  $package = [IO.Path]::GetDirectoryName($PSScriptRoot)
  $expected = Join-Path $package $script
  if (!$argv[1].Equals($expected)) {
    if (!$argv[1].EndsWith("\" + $script, [StringComparison]::Ordinal) -or
        ![IO.Path]::GetFullPath($argv[1]).Equals($argv[1])) { return $false }
    # -Root 验收可从源码启动，发行包将 CRLF 归一化为 LF。
    if ($explicitRoot) {
      if (![IO.File]::ReadAllText($argv[1]).Replace("`r`n","`n").Equals([IO.File]::ReadAllText($expected).Replace("`r`n","`n"))) { return $false }
    } else {
      $other = [IO.Path]::GetDirectoryName([IO.Path]::GetDirectoryName($argv[1]))
      if (!$proc.ExecutablePath.Equals((Join-Path $other 'runtime\node.exe'))) { return $false }
      $local = Read-Record (Join-Path $package 'MANIFEST.json')
      $remote = Read-Record (Join-Path $other 'MANIFEST.json')
      if ($local.productName -cne 'wayfinder-graph' -or !$local.productVersion -or
          !$local.productName.Equals($remote.productName) -or !$local.productVersion.Equals($remote.productVersion)) { return $false }
      # 跨安装目录核对实际运行时、入口和停机处理代码，不信任另一份清单中的摘要。
      $handlers = if ($kind -eq 'hub') { 'hub\lib\server.ts', 'hub\lib\manager.ts' } else { 'server\lib\api.ts' }
      foreach ($file in @('runtime\node.exe', $script) + $handlers) {
        $hash = (Get-FileHash -LiteralPath (Join-Path $package $file) -Algorithm SHA256).Hash
        if (!$hash -or $hash -ne (Get-FileHash -LiteralPath (Join-Path $other $file) -Algorithm SHA256).Hash) { return $false }
      }
    }
  }
  $port = [string]$entry.port
  if ($kind -eq 'hub') {
    if ($entry.phase -cne 'ready') { return $false }
    if ($argv[2] -ceq '--port') {
      return $argv.Count -eq 6 -and $argv[3] -cin @('0', $port) -and
        $argv[4] -ceq '--data-root' -and $Root.Equals($argv[5])
    }
    if ($argv[2] -cne '--data-root' -or !$Root.Equals($argv[3])) { return $false }
    if ($argv.Count -eq 4) { return $true }
    if ($argv.Count -eq 5) { return $argv[4] -ceq '--owned-only' }
    return $argv.Count -eq 6 -and $argv[4] -ceq '--port' -and $argv[5] -cin @('0', $port)
  }
  if ($argv[2] -cne '--data-dir' -or
      !$argv[3].Equals($entry.dataDir) -or !$identities.Equals([IO.Path]::GetDirectoryName($argv[3])) -or
      [IO.Path]::GetFullPath($argv[3]) -cne $argv[3] -or $argv[4] -cne '--port' -or
      $argv[5] -cnotin @('0', $port) -or !($argv.Count -eq 6 -or
      ($argv.Count -eq 8 -and $argv[6] -ceq '--web-root'))) { return $false }
  foreach ($dir in $identities, $argv[3]) {
    if ((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint) { return $false }
  }
  $runtime = Read-Record (Join-Path $argv[3] 'runtime.json')
  return $runtime.pid -eq $entry.pid -and $runtime.port -eq $entry.port -and
    $runtime.backendId -ceq $entry.backendId -and !$runtime.exitedAt
}

function Request-Stop($entry, $kind, $timeout) {
  if (!(Test-Number $entry.pid 2147483647) -or !(Test-Number $entry.port 65535) -or
      !(Test-Owner $entry $kind)) { return $false }
  # 在同一条已核验的连接上发送请求，避免端口重占、代理或重定向改变目标。
  $client = [Net.Sockets.TcpClient]::new()
  try {
    $port = $entry.port
    $listener = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $port -State Listen
    if ($listener.OwningProcess -ne $entry.pid) { return $false }
    $client.Connect('127.0.0.1', $port)
    $peer = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $port -RemoteAddress 127.0.0.1 -RemotePort $client.Client.LocalEndPoint.Port -State Established
    if ($peer.OwningProcess -ne $entry.pid) { return $false }
    if ($kind -eq 'hub' -and $snapshot -cne (Get-RegistryText)) { return $false }
    $stream = $client.GetStream()
    $stream.ReadTimeout = $timeout
    $request = "POST /api/$kind/shutdown HTTP/1.1`r`nHost: 127.0.0.1:$port`r`nContent-Length: 0`r`nConnection: close`r`n`r`n"
    $bytes = [Text.Encoding]::ASCII.GetBytes($request)
    $stream.Write($bytes, 0, $bytes.Length)
    return [IO.StreamReader]::new($stream).ReadLine() -match '^HTTP/1\.[01] 200 '
  } finally { $client.Dispose() }
}

function Get-RegistryText {
  if (Test-Path -LiteralPath $registryFile) { return [IO.File]::ReadAllText($registryFile) }
}

$canStopHub = $true
$stopped = 0
$requested = 0
try {
  $snapshot = Get-RegistryText
  $registry = if ($snapshot) { $snapshot | ConvertFrom-Json }
  if ($registry -and $registry.backends -isnot [array]) { $canStopHub = $false }
  foreach ($b in $registry.backends) {
    if ((Test-Number $b.pid 2147483647) -and !(Get-CimInstance Win32_Process -Filter "ProcessId = $($b.pid)" -Property ProcessId)) { continue }
    try {
      if (!(Request-Stop $b 'backend' 3000)) { $canStopHub = $false; continue }
      $requested++
      $process = Get-Process -Id $b.pid -ErrorAction SilentlyContinue
      if (!$process -or $process.WaitForExit(3000)) { $stopped++ }
      else { Write-Host ("  僵死未让位：pid " + $b.pid + " 端口 " + $b.port + "（taskkill /PID " + $b.pid + "，不强杀）") }
    } catch { $canStopHub = $false }
  }
  Write-Host ("请求 " + $requested + " 个后端让位 … " + $stopped + " 已停")
  # Hub 的 shutdownAll 会重新读取登记表，不能让它代停归属不明的后端。
  $hub = Read-Record (Join-Path $Root "runtime\hub.json")
  if (!$canStopHub) { Write-Host "后端归属或状态未确认，跳过 hub 停止。" }
  elseif ($hub) {
    if (Request-Stop $hub 'hub' 5000) { Write-Host "hub 已停止。" }
    else { Write-Host "hub 归属或状态未确认，跳过停止。" }
  }
} catch { Write-Host "停止失败或已退出。" }
Write-Host ("数据与登记保留在 " + $Root)
