# Graph Windows 凭据访问：只做精确操作，供 server/lib/credentials.mjs 调用。
# 命令从 stdin 读 JSON，结果以 JSON 写 stdout；除 read 外不返回凭据内容。
# enumerate 仅用已知前缀过滤器（glab:*/gh:*）请求操作系统，不触碰无关凭据。
# PowerShell 5.1 兼容：不用三元/空合并等新语法。
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class GraphWinCred {
  [DllImport("advapi32.dll", EntryPoint="CredEnumerateW", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredEnumerate(string filter, uint flags, out uint count, out IntPtr pCredentials);
  [DllImport("advapi32.dll", EntryPoint="CredReadW", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr credPtr);
  [DllImport("advapi32.dll", EntryPoint="CredWriteW", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredWrite(ref CREDENTIAL cred, uint flags);
  [DllImport("advapi32.dll", EntryPoint="CredDeleteW", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredDelete(string target, uint type, uint flags);
  [DllImport("advapi32.dll")]
  public static extern void CredFree(IntPtr cred);
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize; public IntPtr CredentialBlob; public uint Persist;
    public uint AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
}
"@

function BlobToString([IntPtr]$blobPtr, [uint32]$size) {
  if ($size -eq 0 -or $blobPtr -eq [IntPtr]::Zero) { return $null }
  $bytes = New-Object byte[] ([uint32]$size)
  [Runtime.InteropServices.Marshal]::Copy([IntPtr]$blobPtr, [byte[]]$bytes, [int]0, [int]$size)
  return [Text.Encoding]::UTF8.GetString($bytes)
}

$raw = [Console]::In.ReadToEnd()
$cmd = $raw | ConvertFrom-Json
$out = $null

switch ($cmd.op) {
  'enumerate' {
    $slots = @()
    $failed = 0
    foreach ($filter in @('glab:*', 'gh:*')) {
      $count = 0
      $ptr = [IntPtr]::Zero
      $ok = [GraphWinCred]::CredEnumerate($filter, 0, [ref]$count, [ref]$ptr)
      if ($ok -and $count -gt 0) {
        $ptrSize = [Runtime.InteropServices.Marshal]::SizeOf([type][IntPtr])
        for ($i = 0; $i -lt $count; $i++) {
          $credPtr = [Runtime.InteropServices.Marshal]::ReadIntPtr($ptr, $i * $ptrSize)
          $cred = [Runtime.InteropServices.Marshal]::PtrToStructure($credPtr, [type][GraphWinCred+CREDENTIAL])
          $slots += @{ target = [string]$cred.TargetName; type = [int]$cred.Type; userName = [string]$cred.UserName }
        }
        [GraphWinCred]::CredFree($ptr)
      } elseif (-not $ok) {
        $err = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        if ($err -ne 1168 -and $err -ne 0) { $failed = $err }
      }
    }
    $out = @{ ok = ($failed -eq 0); slots = $slots }
    if ($failed -ne 0) { $out.error = "enumerate-failed"; $out.win32 = $failed }
  }
  'read' {
    $p = [IntPtr]::Zero
    $ok = [GraphWinCred]::CredRead([string]$cmd.target, 1, 0, [ref]$p)
    if (-not $ok) {
      $err = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
      $out = @{ ok = $false; error = 'read-failed'; win32 = $err }
    } else {
      $cred = [Runtime.InteropServices.Marshal]::PtrToStructure($p, [type][GraphWinCred+CREDENTIAL])
      $token = BlobToString $cred.CredentialBlob $cred.CredentialBlobSize
      $out = @{ ok = $true; target = [string]$cred.TargetName; token = $token; userName = [string]$cred.UserName }
      [GraphWinCred]::CredFree($p)
    }
  }
  'write' {
    # 仅供验收：在真实凭据库创建带唯一测试目标名的隔离凭据，不覆盖既有条目。
    $bytes = [Text.Encoding]::UTF8.GetBytes([string]$cmd.token)
    $blobPtr = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
    [Runtime.InteropServices.Marshal]::Copy([byte[]]$bytes, [int]0, [IntPtr]$blobPtr, [int]$bytes.Length)
    $cred = New-Object GraphWinCred+CREDENTIAL
    $cred.Flags = 0
    $cred.Type = 1
    $cred.TargetName = [string]$cmd.target
    $cred.CredentialBlobSize = $bytes.Length
    $cred.CredentialBlob = $blobPtr
    $cred.Persist = 2
    $cred.UserName = [string]$cmd.userName
    $ok = [GraphWinCred]::CredWrite([ref]$cred, 0)
    [Runtime.InteropServices.Marshal]::FreeHGlobal($blobPtr)
    if (-not $ok) {
      $out = @{ ok = $false; error = 'write-failed'; win32 = [Runtime.InteropServices.Marshal]::GetLastWin32Error() }
    } else {
      $out = @{ ok = $true }
    }
  }
  'delete' {
    $ok = [GraphWinCred]::CredDelete([string]$cmd.target, 1, 0)
    if (-not $ok) {
      $err = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
      if ($err -eq 1168) { $out = @{ ok = $true; absent = $true } }
      else { $out = @{ ok = $false; error = 'delete-failed'; win32 = $err } }
    } else {
      $out = @{ ok = $true }
    }
  }
  default {
    $out = @{ ok = $false; error = 'unknown-op' }
  }
}
Write-Output (ConvertTo-Json -Depth 5 -Compress $out)
