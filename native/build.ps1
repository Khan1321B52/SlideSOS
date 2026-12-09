[CmdletBinding()]
param([string]$OutputPath = (Join-Path $PSScriptRoot 'Converter.exe'))
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'Converter.cs'
if (-not (Test-Path $source)) { throw "Missing $source" }
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw '.NET Framework csc.exe not found.' }
& $csc /nologo /target:exe "/out:$OutputPath" /reference:System.Web.Extensions.dll $source
if ($LASTEXITCODE -ne 0) { throw "csc.exe failed with exit code $LASTEXITCODE" }
Write-Host "Built $OutputPath"
