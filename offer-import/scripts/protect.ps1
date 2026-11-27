param([ValidateSet('protect','unprotect','acl')][string]$Action, [string]$Directory)
$ErrorActionPreference = 'Stop'
try {
  if ($Action -eq 'acl') {
    $item = Get-Item -LiteralPath $Directory
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid directory' }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
    [IO.Directory]::SetAccessControl($item.FullName, $acl)
    [Console]::Out.Write('OK')
  } else {
    Add-Type -AssemblyName System.Security
    $bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
    $entropy = [Text.Encoding]::UTF8.GetBytes('shanghuiyi-cli-session-v1')
    if ($Action -eq 'protect') {
      $result = [Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    } else {
      $result = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    }
    [Console]::Out.Write([Convert]::ToBase64String($result))
  }
} catch {
  [Console]::Error.Write('Credential protection error: ' + $_.Exception.GetType().Name)
  exit 1
}
