const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

// Build a new, disposable Jet file only after login has detected a missing source.
module.exports = function createUpdateMdb(root, rows) {
  const file = path.join(root, 'update-test.mdb');
  assert.ok(rows.every(r => Number.isSafeInteger(r.mdbReceiveMemberId) && /^[가-힣]+$/.test(r.name)));
  assert.equal(fs.existsSync(file), false);
  const wow64 = path.join(process.env.SystemRoot, 'SysWOW64');
  const powershell = path.join(fs.existsSync(wow64) ? wow64 : path.join(process.env.SystemRoot, 'System32'),
    'WindowsPowerShell/v1.0/powershell.exe');
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$catalog = New-Object -ComObject ADOX.Catalog
$null = $catalog.Create("Provider=Microsoft.Jet.OLEDB.4.0;Data Source=$env:SMOKE_MDB;Jet OLEDB:Engine Type=5;")
$db = $catalog.ActiveConnection
try {
  $null = $db.Execute('CREATE TABLE [ReceiveMember] (ReceiveMemberID LONG, ReceiveID LONG, MemberID LONG,
    LocID LONG, LocCategory TEXT, LocLocation TEXT, LocNum LONG, GrpNum LONG, RowIndex LONG, MemberName TEXT,
    IsYoungga BIT, Ganji TEXT, [Relation] TEXT, [Comment] TEXT, Createdt DATETIME, Updatedt DATETIME, Deleted BIT)')
  $null = $db.Execute('CREATE TABLE [Receive] (ReceiveID LONG, FamilyInfoID LONG, ReceiveName TEXT,
    Category TEXT, SubCategory TEXT, Createdt DATETIME, Updatedt DATETIME, Startdt TEXT, Enddt TEXT,
    [Comment] TEXT, [Deleted] BIT)')
  $null = $db.Execute('CREATE TABLE [Member] (MemberID LONG, MemberNo LONG, MemberNumber TEXT, MemberName TEXT,
    BuddhistName TEXT, Gender TEXT, BirthDate TEXT, BirthLunar BIT, MobilePhone TEXT, IsSms BIT, [Deleted] BIT,
    UpdateDt DATETIME, CreateDt DATETIME)')
  $null = $db.Execute('CREATE TABLE [FamilyInfo] (FamilyInfoID LONG, FamilyNumber TEXT, FamilyHolderName TEXT,
    FamilyPhone TEXT, FamilyAddrZip TEXT, FamilyAddrCity TEXT, FamilyAddrGu TEXT, FamilyAddrDong TEXT,
    FamilyAddrBunji TEXT, UpdateDt DATETIME, CreateDt DATETIME)')
  $null = $db.Execute('CREATE TABLE [ReceiveCollectMonth] (ReceiveID LONG, ReceiveYr LONG, ReceiveMon LONG)')
  $null = $db.Execute('INSERT INTO [Receive] (ReceiveID, [Deleted]) VALUES (1, False)')
  $null = $db.Execute('INSERT INTO [ReceiveCollectMonth] (ReceiveID, ReceiveYr, ReceiveMon) VALUES (1, 2027, 12)')
  foreach ($row in ($env:SMOKE_ROWS | ConvertFrom-Json)) {
    $id = $row.mdbReceiveMemberId
    $null = $db.Execute("INSERT INTO [ReceiveMember] (ReceiveMemberID, ReceiveID, MemberID, LocID, LocCategory, LocNum, MemberName, [Deleted])
      VALUES ($id, 1, $id, 1, '대웅전', $id, '$($row.name)', False)")
  }
  $null = $db.Execute('UPDATE [ReceiveMember] SET [Deleted] = True WHERE ReceiveMemberID = 3')
} finally { $db.Close() }
`;
  require('node:child_process').execFileSync(powershell,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 30000, env: { ...process.env, SMOKE_MDB: file, SMOKE_ROWS: JSON.stringify(rows) } });
  return file;
};
