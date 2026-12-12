param([string] $Product, [string] $Archive)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = (Get-Location).Path
$files = [IO.Directory]::GetFiles((Join-Path $root $Product), '*', 'AllDirectories')
[Array]::Sort($files, [StringComparer]::Ordinal)
$zip = [IO.Compression.ZipFile]::Open((Join-Path $root $Archive), 'Create')
try {
    foreach ($file in $files) {
        $name = $file.Substring($root.Length + 1).Replace('\', '/')
        $entry = $zip.CreateEntry($name)
        $entry.LastWriteTime = [DateTimeOffset]::new(2000, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
        $stream = $entry.Open()
        try {
            $reader = [IO.File]::OpenRead($file)
            try { $reader.CopyTo($stream) } finally { $reader.Dispose() }
        } finally {
            $stream.Dispose()
        }
    }
} finally {
    $zip.Dispose()
}
