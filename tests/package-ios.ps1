# Package the local iOS sources only. No signing keys, player saves or build output.
param([switch]$IncludeBenchmark, [switch]$IncludeCity)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Split-Path -Parent $PSScriptRoot
$web = Join-Path $root 'Colony/Web'
$scheme = 'AmberHollow.xcodeproj/xcshareddata/xcschemes/AmberHollow.xcscheme'
$project = 'AmberHollow.xcodeproj/project.pbxproj'
$index = Get-Content -LiteralPath (Join-Path $web 'index.html') -Raw -Encoding UTF8
$resources = [regex]::Matches($index, '(?:src|href)="([^"/]+\.(?:js|css))"')
if ($resources.Count -eq 0) { throw 'No local resources found in index.html' }
foreach ($reference in $resources) {
    $asset = Join-Path $web $reference.Groups[1].Value
    if (-not (Test-Path -LiteralPath $asset -PathType Leaf)) { throw "Missing $asset" }
}
[xml]$info = Get-Content -LiteralPath (Join-Path $root 'Colony/Info.plist') -Raw -Encoding UTF8
[xml]$shared = Get-Content -LiteralPath (Join-Path $root $scheme) -Raw -Encoding UTF8
if ($info.DocumentElement.Name -ne 'plist' -or $shared.DocumentElement.Name -ne 'Scheme') {
    throw 'Unexpected plist or scheme format'
}
$entries = @('Colony/AppDelegate.swift','Colony/Info.plist',$project,$scheme,'Colony/Web/index.html')
$entries += $resources | ForEach-Object { 'Colony/Web/' + $_.Groups[1].Value } | Sort-Object -Unique
$entries += Get-ChildItem -LiteralPath (Join-Path $root 'Colony/Assets.xcassets') -Recurse -File |
    Where-Object { $_.Extension -in @('.png','.json') } |
    ForEach-Object { $_.FullName.Substring($root.Length + 1).Replace('\','/') }

$folder = [IO.Directory]::CreateDirectory((Join-Path $root 'DerivedData'))
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$prefix = 'AmberHollow-iOS-'
$sources = @{}
foreach ($entry in $entries) { $sources[$entry] = Join-Path $root $entry }
if ($IncludeBenchmark -or $IncludeCity) {
    $prefix += 'test100-'
    $fixture = Join-Path $folder.FullName ($prefix + $stamp + '.json')
    & node (Join-Path $PSScriptRoot 'benchmark-save.cjs') $fixture
    if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the 100-resident benchmark' }
    $benchmark = 'Colony/Web/benchmark-100.json'
    $entries += $benchmark
    $sources[$benchmark] = $fixture
}
if ($IncludeCity) {
    $prefix += 'city-'
    $fixture = Join-Path $folder.FullName ($prefix + $stamp + '.json')
    & node (Join-Path $PSScriptRoot 'benchmark-save.cjs') $fixture --city
    if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the late-game city' }
    $city = 'Colony/Web/benchmark-city.json'
    $entries += $city
    $sources[$city] = $fixture
}
$file = Join-Path $folder.FullName ($prefix + $stamp + '.zip')
$zip = [IO.Compression.ZipFile]::Open($file,[IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($entry in $entries) {
        $source = $sources[$entry]
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$source,$entry)
    }
} finally { $zip.Dispose() }

$check = [IO.Compression.ZipFile]::OpenRead($file)
try {
    if ($check.Entries.Count -ne $entries.Count) { throw 'Archive entry count mismatch' }
    foreach ($entry in $entries) {
        $expected = (Get-FileHash -LiteralPath $sources[$entry] -Algorithm SHA256).Hash
        $stream = $check.GetEntry($entry).Open()
        try {
            if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ne $expected) {
                throw "Archive mismatch for $entry"
            }
        } finally { $stream.Dispose() }
    }
} finally { $check.Dispose() }
Write-Output ("Checked {0} files and {1} local Web references" -f $entries.Count,$resources.Count)
Get-FileHash -LiteralPath $file -Algorithm SHA256 | Format-List Path,Hash
