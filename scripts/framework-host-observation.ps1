param()
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$operatingSystem = Get-CimInstance Win32_OperatingSystem
$machineGuid = (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid).MachineGuid
$hasher = [Security.Cryptography.SHA256]::Create()
try { $machineHash = [BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($machineGuid))).Replace('-', '').ToLowerInvariant() }
finally { $hasher.Dispose() }
$latest = Get-WinEvent -LogName System -MaxEvents 1
$oldest = Get-WinEvent -LogName System -Oldest -MaxEvents 1
$queryErrors = @()
$events = @(Get-WinEvent -FilterHashtable @{LogName='System'; Id=41,6008,6006,6005,1074; StartTime=$operatingSystem.LastBootUpTime.AddMinutes(-2)} -MaxEvents 256 -ErrorAction SilentlyContinue -ErrorVariable queryErrors)
foreach ($problem in $queryErrors) {
    if ($problem.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound*') { throw $problem }
}
$records = @($events | ForEach-Object {
    [ordered]@{ id=$_.Id; provider=$_.ProviderName; recordId=$_.RecordId.ToString(); time=$_.TimeCreated.ToUniversalTime().ToString('o') }
})
[ordered]@{
    schemaVersion=1
    kind='xhy-host-observation'
    machineHash=$machineHash
    bootTime=$operatingSystem.LastBootUpTime.ToUniversalTime().ToString('o')
    sampledAt=[DateTime]::UtcNow.ToString('o')
    osVersion=$operatingSystem.Version
    eventLog=[ordered]@{ oldestRecordId=$oldest.RecordId.ToString(); latestRecordId=$latest.RecordId.ToString(); queryComplete=($events.Count -lt 256) }
    events=$records
} | ConvertTo-Json -Depth 5 -Compress
