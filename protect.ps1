param([ValidateSet('protect','unprotect','acl','batch')][string]$Action, [string]$Directory)
$ErrorActionPreference = 'Stop'
$utf8NoBom = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8NoBom
[Console]::OutputEncoding = $utf8NoBom
# C2, C6: reapplying the same inheritable ACL changes timestamps on every shared session.
function Test-PrivateDirectory($Item, $Sid) {
  $acl = $Item.GetAccessControl()
  $sidType = [Security.Principal.SecurityIdentifier]
  if (-not $acl.AreAccessRulesProtected -or -not $acl.AreAccessRulesCanonical -or
      -not $Sid.Equals($acl.GetOwner($sidType))) { return $false }
  $rules = $acl.GetAccessRules($true, $true, $sidType)
  if ($rules.Count -ne 1) { return $false }
  $rule = $rules[0]
  return ($Sid.Equals($rule.IdentityReference) -and -not $rule.IsInherited -and
    $rule.AccessControlType -eq 'Allow' -and $rule.FileSystemRights -eq 'FullControl' -and
    $rule.InheritanceFlags -eq 'ContainerInherit,ObjectInherit' -and $rule.PropagationFlags -eq 'None')
}

function Invoke-Protection([string]$Operation, [string]$Value, [string]$TargetDirectory) {
  if ($Operation -eq 'acl') {
    $item = Get-Item -LiteralPath $TargetDirectory
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid directory' }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    if (Test-PrivateDirectory $item $sid) { return 'OK' }
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
    [IO.Directory]::SetAccessControl($item.FullName, $acl)
    if (-not (Test-PrivateDirectory $item $sid)) { throw 'Invalid directory permissions' }
    return 'OK'
  } else {
    if ($Operation -notin @('protect','unprotect')) { throw 'Invalid operation' }
    $bytes = [Convert]::FromBase64String($Value)
    $entropy = [Text.Encoding]::UTF8.GetBytes('shanghuiyi-cli-session-v1')
    if ($Operation -eq 'protect') {
      $result = [Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    } else {
      $result = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    }
    return [Convert]::ToBase64String($result)
  }
}
try {
  Add-Type -AssemblyName System.Security
  if ($Action -eq 'batch') {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    if ($request.schema -ne 1 -or $request.operations.Count -lt 1 -or $request.operations.Count -gt 32) { throw 'Invalid batch' }
    $results = @($request.operations | ForEach-Object { Invoke-Protection $_.action $_.input $_.directory })
    [Console]::Out.Write((@{schema=1;results=$results} | ConvertTo-Json -Compress))
  } else {
    [Console]::Out.Write((Invoke-Protection $Action ([Console]::In.ReadToEnd().Trim()) $Directory))
  }
} catch {
  [Console]::Error.Write('Credential protection error: ' + $_.Exception.GetType().Name)
  exit 1
}
