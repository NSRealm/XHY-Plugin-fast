$ErrorActionPreference = 'Stop'
$superTokenSecure = Read-Host 'Super admin Authorization token (hidden)' -AsSecureString
$superZSecure = Read-Host 'Super admin Z-TOKEN (hidden)' -AsSecureString
$superTokenPtr = [IntPtr]::Zero
$superZPtr = [IntPtr]::Zero
try {
    $superTokenPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($superTokenSecure)
    $superZPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($superZSecure)
    $superInput = @{
        token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($superTokenPtr)
        zToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($superZPtr)
    } | ConvertTo-Json -Compress
    $superInput | & node (Join-Path $PSScriptRoot 'shy-api.cjs') super-import
    if ($LASTEXITCODE -ne 0) { throw 'Credential import failed.' }
} finally {
    if ($superTokenPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($superTokenPtr) }
    if ($superZPtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($superZPtr) }
    $superInput = $null
    $superTokenSecure.Dispose()
    $superZSecure.Dispose()
}
