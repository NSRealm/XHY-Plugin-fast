param([Parameter(Mandatory=$true)][string]$TestRoot, [Parameter(Mandatory=$true)][ValidateSet('deny','restore')][string]$Action)
$ErrorActionPreference = 'Stop'
# Do not autoload a PowerShell 7 module from an inherited PSModulePath in Windows PowerShell 5.
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security') -ErrorAction Stop
$resolved = [IO.Path]::GetFullPath($TestRoot).TrimEnd([IO.Path]::DirectorySeparatorChar)
$temporaryParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar)
if ([IO.Path]::GetDirectoryName($resolved) -ne $temporaryParent -or [IO.Path]::GetFileName($resolved) -notmatch '^xhy-f3b-[A-Za-z0-9]+$') { throw 'Only a fresh test fixture directly under TEMP is allowed' }
$markerPath = Join-Path $resolved 'storage-test.json'
$marker = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json
$target = [IO.Path]::GetFullPath((Join-Path $resolved 'shared'))
if ($marker.kind -ne 'xhy-synthetic-storage-test' -or $marker.root -ne $resolved -or $marker.target -ne $target) { throw 'Fixture ownership marker mismatch' }
foreach ($itemPath in @($resolved,$target)) { if ((Get-Item -LiteralPath $itemPath).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Fixture cannot be a reparse point' } }
$backup = Join-Path $resolved 'original-storage-acl.json'
if ($Action -eq 'deny') {
  if (Test-Path -LiteralPath $backup) { throw 'ACL evidence already exists' }
  # Child task roots may deliberately protect their ACLs. Save and change each exact existing object.
  $items = @((Get-Item -LiteralPath $target)) + @(Get-ChildItem -LiteralPath $target -Recurse -Force)
  $records = foreach ($item in $items) {
    $full = [IO.Path]::GetFullPath($item.FullName)
    if ($full -ne $target -and -not $full.StartsWith($target + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Target escaped fixture' }
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Fixture descendant cannot be a reparse point' }
    [pscustomobject]@{path=$full; sddl=(Get-Acl -LiteralPath $full).Sddl}
  }
  [IO.File]::WriteAllText($backup, (ConvertTo-Json -InputObject @($records) -Depth 3), [Text.UTF8Encoding]::new($false))
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  # Existing open diagnostic handles may continue writing; every new durable journal/file write must be denied.
  foreach ($record in $records) {
    $acl = Get-Acl -LiteralPath $record.path
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, [Security.AccessControl.FileSystemRights]::Write, [Security.AccessControl.AccessControlType]::Deny)
    $acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $record.path -AclObject $acl
  }
  Write-Output ('denied ' + @($records).Count + ' fixture objects')
} else {
  if (-not (Test-Path -LiteralPath $backup)) { Write-Output 'nothing to restore'; exit 0 }
  $records = Get-Content -LiteralPath $backup -Raw | ConvertFrom-Json
  foreach ($record in $records) {
    $full = [IO.Path]::GetFullPath($record.path)
    if ($full -ne $target -and -not $full.StartsWith($target + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'ACL evidence escaped fixture' }
    if (-not (Test-Path -LiteralPath $full)) { continue }
    if ((Get-Item -LiteralPath $full).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Restore target became a link' }
    $acl = Get-Acl -LiteralPath $full
    $acl.SetSecurityDescriptorSddlForm($record.sddl, [Security.AccessControl.AccessControlSections]::Access)
    Set-Acl -LiteralPath $full -AclObject $acl
  }
  Write-Output 'restored exact fixture ACLs'
}
