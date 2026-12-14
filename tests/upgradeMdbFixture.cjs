const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Only the newly created second copy is opened by Jet. The caller owns the temporary folder.
module.exports = function upgradeMdbFixture(dir) {
  const root = fs.realpathSync(dir);
  const relative = path.relative(fs.realpathSync(os.tmpdir()), root);
  if (process.platform !== 'win32' || !relative || path.isAbsolute(relative) ||
      relative.split(path.sep)[0] === '..' || !fs.lstatSync(dir).isDirectory()) {
    throw new Error('An isolated Windows temporary folder is required.');
  }
  const copy = path.join(root, 'copy.mdb');
  const file = path.join(root, 'seeded.mdb');
  const lock = path.join(root, 'seeded.ldb');
  const source = fs.lstatSync(copy, { bigint: true });
  if (!source.isFile() || source.nlink !== 1n || !source.size ||
      fs.lstatSync(lock, { throwIfNoEntry: false })) {
    throw new Error('Expected a private copy without an active fixture.');
  }

  const wow64 = path.join(process.env.SystemRoot, 'SysWOW64');
  const ps = path.join(fs.existsSync(wow64) ? wow64 : path.join(process.env.SystemRoot, 'System32'),
    'WindowsPowerShell/v1.0/powershell.exe');
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$target = $env:UPGRADE_SEEDED_MDB
if ([IO.Path]::GetFileName($target) -cne 'seeded.mdb') { throw 'Invalid target.' }
$options = New-Object System.Data.OleDb.OleDbConnectionStringBuilder
$options.Provider = 'Microsoft.Jet.OLEDB.4.0'
$options['Data Source'] = $target
$options['Mode'] = 'ReadWrite'
$db = New-Object System.Data.OleDb.OleDbConnection
$db.ConnectionString = $options.ConnectionString
$db.Open()
try {
  $tx = $db.BeginTransaction()
  $cmd = $db.CreateCommand()
  $cmd.Transaction = $tx
  function Insert-FixtureRow([string]$sql) {
    $cmd.CommandText = $sql
    if ($cmd.ExecuteNonQuery() -ne 1) { throw 'Expected one inserted row.' }
  }
  try {
    foreach ($table in @('Receive','ReceiveMember','ReceiveCollectMonth')) {
      $cmd.CommandText = "SELECT COUNT(*) FROM [$table]"
      if ($cmd.ExecuteScalar() -ne 0) { throw 'Expected an empty application table.' }
    }
    Insert-FixtureRow "INSERT INTO [Receive] ([ReceiveID],[ReceiveName],[FamilyInfoID],[Deleted],[Updatedt]) VALUES (701,'시험접수',Null,False,Now())"
    Insert-FixtureRow "INSERT INTO [Receive] ([ReceiveID],[ReceiveName],[FamilyInfoID],[Deleted],[Updatedt]) VALUES (702,'시험삭제접수',Null,True,Now())"
    $lamps = @(11,22,0,44,44,66,11)
    foreach ($id in 101..107) {
      $receipt = if ($id -eq 106) { 702 } else { 701 }
      $deleted = if ($id -eq 107) { 'True' } else { 'False' }
      $lamp = $lamps[$id - 101]
      Insert-FixtureRow "INSERT INTO [ReceiveMember] ([ReceiveMemberID],[ReceiveID],[MemberID],[LocNum],[LocCategory],[MemberName],[Deleted],[Createdt],[Updatedt])
        VALUES ($id,$receipt,Null,$lamp,'검증당','가상$id',$deleted,Now(),Now())"
    }
    Insert-FixtureRow "INSERT INTO [ReceiveCollectMonth] ([ReceiveCollectMonthID],[ReceiveID],[ReceiveYr],[ReceiveMon]) VALUES (701,701,Year(Date()),Month(Date()))"
    $tx.Commit()
  } catch { $tx.Rollback(); throw }
} finally { $db.Close() }
`;
  fs.copyFileSync(copy, file, fs.constants.COPYFILE_EXCL);
  try {
    const target = fs.lstatSync(file, { bigint: true });
    if (!target.isFile() || target.nlink !== 1n || target.ino === source.ino || target.size !== source.size) {
      throw new Error('Invalid fixture copy.');
    }
    const result = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')], {
      windowsHide: true, timeout: 45000, stdio: 'ignore',
      env: { ...process.env, UPGRADE_SEEDED_MDB: file },
    });
    if (result.status !== 0) throw new Error('Failed to create the disposable Jet upgrade fixture.');
    return file;
  } catch (error) {
    for (const target of [lock, file]) fs.rmSync(target, { force: true });
    throw error;
  }
};
