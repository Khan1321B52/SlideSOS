[CmdletBinding(SupportsShouldProcess=$true)]
param(
    [Parameter(Mandatory=$true)]
    [ValidateSet('Chrome','Edge','Firefox')][string]$Browser,
    [string]$ExtensionId,
    [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$hostName = 'org.slidesos.converter'
$installDir = Join-Path $env:LOCALAPPDATA ('SlideSOS\NativeHost\' + $Browser.ToLowerInvariant())
$hostPath = Join-Path $installDir 'Converter.exe'
$manifestPath = Join-Path $installDir ($hostName + '.json')
$vendorKey = switch ($Browser) { 'Chrome' { 'Google\Chrome' } 'Edge' { 'Microsoft\Edge' } 'Firefox' { 'Mozilla' } }
$regPath = "HKCU:\Software\$vendorKey\NativeMessagingHosts\$hostName"
if ($Uninstall) {
    if ($PSCmdlet.ShouldProcess($regPath, 'Unregister and remove SlideSOS helper')) {
        if (Test-Path -LiteralPath $regPath) { Remove-Item -LiteralPath $regPath -Force }
        foreach ($file in @($hostPath, $manifestPath)) {
            if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
        }
        if ((Test-Path -LiteralPath $installDir) -and !(Get-ChildItem -LiteralPath $installDir -Force)) {
            Remove-Item -LiteralPath $installDir
        }
        Write-Host "Removed the $Browser helper for the current user."
    }
    return
}
$manifest = [ordered]@{ name=$hostName; description='SlideSOS local presentation converter'; path=$hostPath; type='stdio' }
if ($Browser -eq 'Firefox') {
    $firefoxId = '{0d906010-3bea-42ac-aff4-11b3eeaac986}'
    if ($ExtensionId -and $ExtensionId -ne $firefoxId) { throw 'Use the SlideSOS Firefox extension ID.' }
    $manifest.allowed_extensions = @($firefoxId)
} else {
    if ($ExtensionId -cnotmatch '\A[a-p]{32}\z') { throw 'Pass -ExtensionId with the 32-letter SlideSOS ID from the browser extensions page.' }
    $manifest.allowed_origins = @("chrome-extension://$ExtensionId/")
}
if ($PSCmdlet.ShouldProcess($regPath, "Compile and register helper in $installDir")) {
    New-Item -ItemType Directory -Force -Path $installDir | Out-Null
    $tempExe = Join-Path $installDir ([guid]::NewGuid().ToString() + '.exe')
    try {
        & (Join-Path $PSScriptRoot 'build.ps1') -OutputPath $tempExe
        Move-Item -LiteralPath $tempExe -Destination $hostPath -Force
    } finally {
        if (Test-Path -LiteralPath $tempExe) { Remove-Item -LiteralPath $tempExe -Force }
    }
    [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
    New-Item -Path $regPath -Force | Out-Null
    Set-Item -LiteralPath $regPath -Value $manifestPath
    Write-Host "Installed the $Browser helper for the current user. Reopen SlideSOS to use it."
}
