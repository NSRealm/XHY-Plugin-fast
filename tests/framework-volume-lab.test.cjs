'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { parse } = require('../scripts/check-framework-volume.cjs');
const root = path.resolve(__dirname, '..');

test('volume lab refuses absent, repeated, escaping, and existing output paths before native operations', () => {
  for (const args of [[], ['--baseline','a'], ['--baseline','a','--out',root], ['--baseline','a','--out',os.tmpdir()],
    ['--baseline','a','--out',path.join(root,'outputs')], ['--baseline','a','--out','outputs/new','--out','outputs/newer']]) assert.throws(() => parse(args));
  const output = path.join(root,'outputs','volume-parser-' + randomUUID());
  assert.equal(parse(['--baseline','a','--out',output]).output,output); assert.equal(fs.existsSync(output),false);
});

test('volume ownership checks refuse a physical/system disk, a substituted image, and changed disk identities', () => {
  const id = randomUUID().replaceAll('-',''), lab = path.join(root,'outputs','framework-volume-' + id);
  const script = path.join(lab,'guard-test.ps1'); fs.mkdirSync(lab);
  const quoted = value => "'" + value.replaceAll("'", "''") + "'";
  try {
    const record = {schemaVersion:1,kind:'xhy-disposable-volume-lab',id,root:lab,image:path.join(lab,'test.vhdx'),size:536870912};
    fs.writeFileSync(path.join(lab,'owner.json'), JSON.stringify(record)); fs.writeFileSync(record.image,'not-a-real-disk');
    fs.writeFileSync(path.join(lab,'disk.json'),JSON.stringify({id,uniqueId:'owned-id',partitionGuid:'owned-part',driveLetter:'Z'}));
    fs.writeFileSync(script, `
. ${quoted(path.join(root,'scripts','framework-volume-lab.ps1'))}
$r = Read-Lab ${quoted(lab)}
$script:kind = 'good'
function Get-DiskImage { param($ImagePath); [pscustomobject]@{Attached=$true;ImagePath=$(if($script:kind -eq 'image'){'C:\\foreign.vhdx'}else{$ImagePath})} }
function Get-Disk { param([Parameter(ValueFromPipeline=$true)]$InputObject); process { [pscustomobject]@{Number=99;IsBoot=($script:kind -eq 'boot');IsSystem=($script:kind -eq 'system');BusType=$(if($script:kind -eq 'physical'){'NVMe'}else{'File Backed Virtual'});Size=$(if($script:kind -eq 'size'){100}else{536870912});UniqueId=$(if($script:kind -eq 'identity'){'foreign-id'}else{'owned-id'});PartitionStyle='GPT'} } }
function Set-Disk { throw 'Native mutation must never be called by the guard test' }
$null = Get-OwnedDisk $r
$rejected = @()
foreach ($kind in @('image','boot','system','physical','size','identity')) {
  $script:kind = $kind; $failed = $false
  try { $null = Get-OwnedDisk $r } catch { $failed=$true }
  if (-not $failed) { throw ('Guard accepted '+$kind) }; $rejected += $kind
}
foreach ($target in @('C:\\', (Join-Path $r.root '..\\..'), (Join-Path $r.root 'nested'))) {
  $failed=$false; try {$null=Resolve-LabRoot $target} catch {$failed=$true}; if(-not $failed){throw 'Guard accepted path'}
}
$script:letterCase='occupied';$script:mutations=0
function Get-Partition { param([Parameter(ValueFromPipeline=$true)]$InputObject,$DriveLetter); process {
  if($PSBoundParameters.ContainsKey('DriveLetter')) { if($script:letterCase -eq 'occupied'){[pscustomobject]@{Guid='other-part'}} }
  elseif($script:letterCase -ne 'missing'){[pscustomobject]@{Guid='owned-part';DriveLetter=$(if($script:letterCase -eq 'changed'){'Y'}else{[char]0})}}
} }
function Set-Partition { param([Parameter(ValueFromPipeline=$true)]$InputObject,$NewDriveLetter);process{$script:mutations++} }
foreach($case in @('occupied','missing','changed')) {
  $script:letterCase=$case;$failed=$false
  try{Restore-LabLetter $r ([pscustomobject]@{Number=99})}catch{$failed=$true}
  if(-not $failed -or $script:mutations -ne 0){throw ('Unsafe drive-letter recovery: '+$case)}
}
$r.image='C:\\foreign.vhdx'
[IO.File]::WriteAllText((Join-Path ${quoted(lab)} 'owner.json'), ($r|ConvertTo-Json))
$failed=$false;try{$null=Read-Lab ${quoted(lab)}}catch{$failed=$true};if(-not $failed){throw 'Substituted owner accepted'}
$rejected | ConvertTo-Json -Compress
`);
    const ps = path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
    const result = spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script],{encoding:'utf8',windowsHide:true,timeout:30000});
    assert.equal(result.status,0,result.stderr || String(result.error));
    assert.deepEqual(JSON.parse(result.stdout.trim()),['image','boot','system','physical','size','identity']);
  } finally {
    assert.equal(path.dirname(path.resolve(lab)),path.join(root,'outputs')); assert.equal(path.basename(lab),'framework-volume-'+id);
    fs.rmSync(lab,{recursive:true,force:true});
  }
});

test('volume creator refuses any already existing lab without starting DiskPart', () => {
  const id = randomUUID().replaceAll('-',''), lab = path.join(root,'outputs','framework-volume-'+id); fs.mkdirSync(lab);
  try {
    const sentinel=path.join(lab,'sentinel.txt'); fs.writeFileSync(sentinel,'preserve');
    const ps = path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
    const result=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts/framework-volume-lab.ps1'),'-Action','create','-LabRoot',lab],{encoding:'utf8',windowsHide:true,timeout:30000});
    assert.notEqual(result.status,0); assert.deepEqual(fs.readdirSync(lab),['sentinel.txt']); assert.equal(fs.readFileSync(sentinel,'utf8'),'preserve');
  } finally { assert.equal(path.dirname(path.resolve(lab)),path.join(root,'outputs')); fs.rmSync(lab,{recursive:true,force:true}); }
});
