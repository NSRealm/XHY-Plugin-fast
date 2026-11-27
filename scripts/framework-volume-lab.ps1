param(
  [ValidateSet('preflight','create','status','readonly','offline','restore','detach')][string]$Action = 'preflight',
  [string]$LabRoot
)
$ErrorActionPreference = 'Stop'

# This helper never accepts a disk number or an existing image as a target.
# Every operation resolves a freshly created image, then checks its live identity.
function Assert-PlainPath([string]$Path) {
  $full = [IO.Path]::GetFullPath($Path)
  for ($part = $full; $part; $part = [IO.Path]::GetDirectoryName($part)) {
    if ((Test-Path -LiteralPath $part) -and ((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Lab paths cannot contain reparse points' }
  }
  return $full
}
function Resolve-LabRoot([string]$Path) {
  if (-not $Path -or $Path -match '["\r\n]') { throw 'An explicit lab path is required' }
  $full = Assert-PlainPath $Path
  $parent = Assert-PlainPath (Join-Path (Split-Path $PSScriptRoot -Parent) 'outputs')
  if ([IO.Path]::GetDirectoryName($full) -ne $parent -or [IO.Path]::GetFileName($full) -notmatch '^framework-volume-[a-f0-9]{32}$') { throw 'Use a fresh framework-volume-<32 hex> directory directly under outputs' }
  return $full
}
function Write-NewJson([string]$Path, $Value) {
  $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($Value | ConvertTo-Json -Depth 12) + "`n")
  $file = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
  try { $file.Write($bytes, 0, $bytes.Length); $file.Flush($true) } finally { $file.Dispose() }
}
function Read-Lab([string]$Path) {
  $full = Resolve-LabRoot $Path
  $marker = Assert-PlainPath (Join-Path $full 'owner.json')
  $record = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
  $image = Assert-PlainPath (Join-Path $full 'test.vhdx')
  if ($record.schemaVersion -ne 1 -or $record.kind -ne 'xhy-disposable-volume-lab' -or $record.root -ne $full -or $record.image -ne $image -or $record.id -ne ([IO.Path]::GetFileName($full).Substring(17)) -or $record.size -ne 536870912) { throw 'Invalid lab ownership record' }
  return $record
}
function Get-OwnedDisk($Record, [switch]$Initializing) {
  $image = Get-DiskImage -ImagePath (Assert-PlainPath $Record.image)
  if (-not $image.Attached -or [IO.Path]::GetFullPath($image.ImagePath) -ne $Record.image) { throw 'Owned image is not attached' }
  $disks = @($image | Get-Disk)
  if ($disks.Count -ne 1) { throw 'Image must resolve to exactly one disk' }
  $disk = $disks[0]
  if ($disk.IsBoot -or $disk.IsSystem -or [string]$disk.BusType -ne 'File Backed Virtual' -or $disk.Size -ne $Record.size) { throw 'Refusing a system, physical, or unexpected disk' }
  if ($Initializing) {
    if ([string]$disk.PartitionStyle -ne 'RAW' -or @(Get-Partition -DiskNumber $disk.Number -ErrorAction SilentlyContinue).Count -ne 0) { throw 'Only a fresh empty image may be initialized' }
  } else {
    $identity = Get-Content -LiteralPath (Assert-PlainPath (Join-Path $Record.root 'disk.json')) -Raw | ConvertFrom-Json
    if (-not $identity.uniqueId -or $disk.UniqueId -ne $identity.uniqueId -or [string]$disk.PartitionStyle -ne 'GPT' -or $identity.id -ne $Record.id) { throw 'Live disk identity does not match this lab' }
  }
  return $disk
}
function Get-LabVolume($Record, $Disk) {
  $identity = Get-Content -LiteralPath (Assert-PlainPath (Join-Path $Record.root 'disk.json')) -Raw | ConvertFrom-Json
  $parts = @($Disk | Get-Partition | Where-Object { $_.Guid -eq $identity.partitionGuid })
  if ($parts.Count -ne 1 -or [string]$parts[0].DriveLetter -notmatch '^[D-Z]$' -or [string]$parts[0].DriveLetter -ne $identity.driveLetter) { throw 'Lab partition or assigned drive changed' }
  $volume = $parts[0] | Get-Volume
  if ($volume.FileSystemLabel -ne ('XHY-' + $Record.id.Substring(0,8)) -or $volume.FileSystemType -ne 'NTFS') { throw 'Unexpected lab volume' }
  return ([string]$parts[0].DriveLetter + ':\')
}
function Assert-VolumeMarker($Record, [string]$Volume) {
  $marker = Get-Content -LiteralPath (Join-Path $Volume 'xhy-volume-owner.json') -Raw | ConvertFrom-Json
  if ($marker.id -ne $Record.id -or $marker.kind -ne $Record.kind) { throw 'Volume ownership marker mismatch' }
}
function Restore-LabLetter($Record, $Disk) {
  $identity = Get-Content -LiteralPath (Assert-PlainPath (Join-Path $Record.root 'disk.json')) -Raw | ConvertFrom-Json
  if ([string]$identity.driveLetter -notmatch '^[D-Z]$') { throw 'Invalid retained lab drive letter' }
  $parts = @($Disk | Get-Partition | Where-Object { $_.Guid -eq $identity.partitionGuid })
  if ($parts.Count -ne 1) { throw 'Retained partition identity changed' }
  if ([string]$parts[0].DriveLetter -eq $identity.driveLetter) { return }
  if ([string]$parts[0].DriveLetter -match '^[A-Z]$') { throw 'Lab acquired a different drive letter; refusing reassignment' }
  $occupied = @(Get-Partition -DriveLetter ([char]$identity.driveLetter) -ErrorAction SilentlyContinue)
  if ($occupied.Count -ne 0 -or (Test-Path -LiteralPath ($identity.driveLetter + ':\'))) { throw 'Retained drive letter is now occupied; refusing to replace it' }
  $null = $parts[0] | Set-Partition -NewDriveLetter ([char]$identity.driveLetter)
}
function Write-Event($Record, [string]$Phase, $State) {
  Write-NewJson (Join-Path $Record.root ('event-' + [Guid]::NewGuid().ToString('N') + '.json')) ([ordered]@{at=[DateTime]::UtcNow.ToString('o');action=$Action;phase=$Phase;id=$Record.id;state=$State})
}
function Invoke-VolumeLab {
  if ($Action -eq 'preflight') {
    $commands = @('Get-DiskImage','Mount-DiskImage','Dismount-DiskImage','Get-Disk','Set-Disk','Initialize-Disk','New-Partition','Set-Partition','Format-Volume','diskpart.exe')
    $missing = @($commands | Where-Object { -not (Get-Command $_ -ErrorAction SilentlyContinue) })
    $admin = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $cim = $false; $reason = $null
    try { $null = @(Get-Disk -ErrorAction Stop); $cim = $true } catch { $reason = 'Storage CIM query unavailable in this execution context' }
    return [ordered]@{kind='xhy-volume-lab-preflight';administrator=$admin;storageQuery=$cim;missingCommands=$missing;ready=($admin -and $cim -and $missing.Count -eq 0);reason=$reason;productionRequests=0}
  }
  $full = Resolve-LabRoot $LabRoot
  if ($Action -eq 'create') {
    if (Test-Path -LiteralPath $full) { throw 'Lab directory already exists; creation cannot overwrite it' }
    $null = [IO.Directory]::CreateDirectory($full)
    $record = [ordered]@{schemaVersion=1;kind='xhy-disposable-volume-lab';id=[IO.Path]::GetFileName($full).Substring(17);root=$full;image=(Join-Path $full 'test.vhdx');size=536870912}
    Write-NewJson (Join-Path $full 'owner.json') $record
    $record = Read-Lab $full
    # The only DiskPart instruction creates this new image. Formatting below uses
    # a live disk object obtained from that image, never a caller-supplied number.
    $script = Join-Path $full 'create.txt'
    $commands = 'create vdisk file="' + $record.image + '" maximum=512 type=expandable' + "`r`nexit`r`n"
    $encoding = [Text.Encoding]::Default
    if ($encoding.GetString($encoding.GetBytes($commands)) -cne $commands) { throw 'Lab path is not representable in the DiskPart script encoding' }
    [IO.File]::WriteAllText($script, $commands, $encoding)
    $child = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\diskpart.exe') -ArgumentList @('/s',('"' + $script + '"')) -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput (Join-Path $full 'diskpart.log') -RedirectStandardError (Join-Path $full 'diskpart-error.log')
    if ($child.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $record.image)) { throw 'Disposable image creation failed; inspect the retained DiskPart log' }
    Write-Event $record 'before-attach' @{}
    $null = Mount-DiskImage -ImagePath $record.image -NoDriveLetter -PassThru
    try {
      $disk = Get-OwnedDisk $record -Initializing
      $null = $disk | Initialize-Disk -PartitionStyle GPT -PassThru
      $disk = Get-DiskImage -ImagePath $record.image | Get-Disk
      $part = $disk | New-Partition -UseMaximumSize -AssignDriveLetter
      $null = $part | Format-Volume -FileSystem NTFS -NewFileSystemLabel ('XHY-' + $record.id.Substring(0,8)) -Confirm:$false
      $part = Get-Partition -DiskNumber $disk.Number -PartitionNumber $part.PartitionNumber
      Write-NewJson (Join-Path $full 'disk.json') ([ordered]@{id=$record.id;uniqueId=$disk.UniqueId;partitionGuid=$part.Guid;driveLetter=[string]$part.DriveLetter})
      $disk = Get-OwnedDisk $record
      $volume = Get-LabVolume $record $disk
      Write-NewJson (Join-Path $volume 'xhy-volume-owner.json') ([ordered]@{id=$record.id;kind=$record.kind})
      Write-Event $record 'created' @{volume=$volume;uniqueId=$disk.UniqueId}
    } catch { $null = Dismount-DiskImage -ImagePath $record.image -ErrorAction SilentlyContinue; throw }
  } else { $record = Read-Lab $full }
  if ($Action -eq 'detach') {
    $image = Get-DiskImage -ImagePath $record.image
    if ($image.Attached) {
      $null = Get-OwnedDisk $record
      Write-Event $record 'before-detach' @{}
      $null = Dismount-DiskImage -ImagePath $record.image
    }
    if ((Get-DiskImage -ImagePath $record.image).Attached) { throw 'Lab image is still attached' }
    Write-Event $record 'detached' @{}
    return @{id=$record.id;root=$full;attached=$false;imagePreserved=$true}
  }
  $disk = Get-OwnedDisk $record
  if ($Action -in @('readonly','offline')) {
    if ($disk.IsOffline -or $disk.IsReadOnly) { throw 'Restore the lab before injecting another fault' }
    $volume = Get-LabVolume $record $disk
    Assert-VolumeMarker $record $volume
    Write-Event $record 'before-fault' @{uniqueId=$disk.UniqueId;volume=$volume}
    if ($Action -eq 'readonly') { $disk | Set-Disk -IsReadOnly $true } else { $disk | Set-Disk -IsOffline $true }
  }
  if ($Action -eq 'restore') {
    Write-Event $record 'before-restore' @{uniqueId=$disk.UniqueId}
    if ($disk.IsOffline) { $disk | Set-Disk -IsOffline $false }
    $disk = Get-OwnedDisk $record
    if ($disk.IsReadOnly) { $disk | Set-Disk -IsReadOnly $false }
    $disk = Get-OwnedDisk $record
    Restore-LabLetter $record $disk
  }
  $disk = Get-OwnedDisk $record
  $volume = $null
  if (-not $disk.IsOffline) { $volume = Get-LabVolume $record $disk; Assert-VolumeMarker $record $volume }
  if ($Action -eq 'readonly' -and -not $disk.IsReadOnly) { throw 'Read-only fault was not applied' }
  if ($Action -eq 'offline' -and -not $disk.IsOffline) { throw 'Offline fault was not applied' }
  if ($Action -eq 'restore' -and ($disk.IsReadOnly -or $disk.IsOffline)) { throw 'Lab volume was not restored' }
  $state = [ordered]@{id=$record.id;root=$full;image=$record.image;attached=$true;uniqueId=$disk.UniqueId;volume=$volume;readOnly=[bool]$disk.IsReadOnly;offline=[bool]$disk.IsOffline}
  if ($Action -ne 'status') { Write-Event $record 'verified' $state }
  return $state
}
if ($MyInvocation.InvocationName -ne '.') {
  try { Invoke-VolumeLab | ConvertTo-Json -Depth 12 -Compress } catch { Write-Error $_; exit 1 }
}
