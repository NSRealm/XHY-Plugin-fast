$ErrorActionPreference = 'Stop'
$loginMobileSecure = Read-Host 'Login mobile number (hidden)' -AsSecureString
$loginMobilePtr = [IntPtr]::Zero
try {
    $loginMobilePtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($loginMobileSecure)
    $loginMobileInput = @{
        mobile = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($loginMobilePtr)
    } | ConvertTo-Json -Compress
    $loginMobileInput | & node (Join-Path $PSScriptRoot 'shy-api.cjs') mobile-import
    if ($LASTEXITCODE -ne 0) { throw 'Login mobile import failed.' }
} finally {
    if ($loginMobilePtr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($loginMobilePtr) }
    $loginMobileInput = $null
    $loginMobileSecure.Dispose()
}
