# Stop-WayfinderGraph.cmd 无参形态的实现：停 hub + 请求全部已登记后端让位。
# 等 ≤3s 不强杀（P12 语义）；僵死后端报 PID 与 taskkill 命令。数据与登记保留。
# 数据根默认 %LOCALAPPDATA%\AES\wayfinder-graph；验收隔离用 -Root 覆盖。
param(
  [string]$Root = ""
)
$ErrorActionPreference = "SilentlyContinue"
if (-not $Root) { $Root = Join-Path $env:LOCALAPPDATA "AES\wayfinder-graph" }
$root = $Root
$hubFile = Join-Path $root "runtime\hub.json"
$registryFile = Join-Path $root "backends.json"

$hub = $null
if (Test-Path $hubFile) { $hub = Get-Content $hubFile -Raw | ConvertFrom-Json }
$registry = $null
if (Test-Path $registryFile) { $registry = Get-Content $registryFile -Raw | ConvertFrom-Json }

$stopping = @()
$refused = @()
foreach ($b in @($registry.backends)) {
  if (-not $b.pid) { continue }
  if (-not (Get-Process -Id $b.pid)) { continue }
  try {
    Invoke-RestMethod -Method Post -Uri ("http://127.0.0.1:" + $b.port + "/api/backend/shutdown") -TimeoutSec 3 | Out-Null
  } catch {}
  foreach ($i in 1..100) {
    if (Get-Process -Id $b.pid) { Start-Sleep -Milliseconds 30 } else { break }
  }
  if (Get-Process -Id $b.pid) { $refused += $b } else { $stopping += $b.backendId }
}

Write-Host ("请求 " + @($registry.backends).Count + " 个后端让位 … " + $stopping.Count + " 已停")
foreach ($b in $refused) {
  Write-Host ("  僵死未让位：pid " + $b.pid + " 端口 " + $b.port + "（taskkill /PID " + $b.pid + "，不强杀）")
}
if ($hub -and $hub.port) {
  try {
    Invoke-RestMethod -Method Post -Uri ("http://127.0.0.1:" + $hub.port + "/api/hub/shutdown") -TimeoutSec 5 | Out-Null
    Write-Host "hub 已停止。"
  } catch {
    Write-Host "hub 停止失败或已退出。"
  }
}
Write-Host ("数据与登记保留在 " + $root)
