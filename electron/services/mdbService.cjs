const { BrowserWindow, dialog } = require('electron');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const DEFAULT_CONFIG = {
  filePath: '',
  password: '',
  keyword: '',
  enabled: false,
  pollIntervalSeconds: 10,
  updateScanIntervalSeconds: 300,
};

const MAX_SYNC_ROWS = 500000;
const MDB_SYNC_PAGE_SIZE = 2000;
const MDB_FULL_PAGE_SIZE = 4000;
const MDB_READER_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const busyMessage = '문자 발송이 끝난 뒤 명단을 변경해 주세요.';

function sameMdbSource(active, draft) {
  if (!active.filePath || !draft.filePath || active.keyword !== draft.keyword) return false;
  const normalize = file => process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
  return normalize(active.filePath) === normalize(draft.filePath);
}
const SYNC_DEBOUNCE_MS = 2500;

function toPlainConfig(config = {}, includePassword = false) {
  return {
    filePath: config.filePath || '',
    keyword: config.keyword || DEFAULT_CONFIG.keyword,
    enabled: Boolean(config.enabled),
    pollIntervalSeconds: Number(config.pollIntervalSeconds || DEFAULT_CONFIG.pollIntervalSeconds),
    updateScanIntervalSeconds: Number(config.updateScanIntervalSeconds || DEFAULT_CONFIG.updateScanIntervalSeconds),
    hasPassword: Boolean(config.password),
    ...(includePassword ? { password: config.password || '' } : {}),
  };
}

function normalizeSeconds(value, fallback, min) {
  const seconds = Number(value || fallback);
  if (!Number.isFinite(seconds)) return fallback;
  return Math.max(min, seconds);
}

function escapePowerShellString(value) {
  return String(value ?? '').replace(/'/g, "''");
}

function getPowerShell32Path() {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const sysWow64Path = path.join(systemRoot, 'SysWOW64', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const system32Path = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (fs.existsSync(sysWow64Path)) return sysWow64Path;
  return system32Path;
}

function decodeOutput(buffer) {
  return Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer || '');
}

function runPowerShell(script, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      getPowerShell32Path(),
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        encoding: 'buffer',
        windowsHide: true,
        maxBuffer: 1024 * 1024 * 1024,
        timeout: timeoutMs,
      },
      (error, stdoutBuffer, stderrBuffer) => {
        const stdout = decodeOutput(stdoutBuffer).trim();
        const stderr = decodeOutput(stderrBuffer).trim();
        if (error) {
          const err = new Error(stderr || stdout || error.message);
          err.cause = error;
          reject(err);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

function getMdbReaderPath() {
  return path.join(__dirname, '..', 'helpers', 'MdbReader.exe');
}

function runMdbReader(args, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    execFile(
      getMdbReaderPath(),
      args,
      {
        encoding: 'buffer',
        windowsHide: true,
        maxBuffer: 1024 * 1024 * 1024,
        timeout: timeoutMs,
      },
      (error, stdoutBuffer, stderrBuffer) => {
        const stdout = decodeOutput(stdoutBuffer).trim();
        const stderr = decodeOutput(stderrBuffer).trim();
        if (error && !stdout) {
          const err = new Error(stderr || error.message);
          err.cause = error;
          reject(err);
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch (parseError) {
          const err = new Error(stderr || stdout || parseError.message);
          err.cause = parseError;
          reject(err);
        }
      },
    );
  });
}

// Some Jet builds expand an 8.3 alias back to an unsupported long filename.
// Only retry a filename error on a local MDB. Never persist the temporary path.
async function withJetFilename(config, read, retryable = () => true) {
  const source = config.filePath;
  const unsupported = message => process.platform === 'win32' && process.env.LOCALAPPDATA &&
    /^[a-z]:[\\/].+\.mdb$/i.test(source) && /[^\x00-\x7f]/.test(source) &&
    /not a valid file name|MDB 경로를 읽을 수 없습니다/i.test(message) && retryable();
  try {
    const result = await read(config);
    if (result?.ok !== false || !unsupported(result.error)) return result;
  } catch (err) {
    if (!unsupported(err.message)) throw err;
  }
  const files = fs.promises;
  const before = await files.stat(source, { bigint: true });
  if (!before.isFile()) throw Error('MDB 파일을 확인하세요.');
  const dir = await files.mkdtemp(path.join(process.env.LOCALAPPDATA, 'temple-jet-'));
  const copy = path.join(dir, 'input.mdb');
  try {
    await files.copyFile(source, copy, fs.constants.COPYFILE_EXCL);
    const after = await files.stat(source, { bigint: true });
    if (before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs) {
      throw Error('조회 중 MDB가 변경되어 기존 명단을 유지했습니다. 다시 시도해 주세요.');
    }
    return await read({ ...config, filePath: copy });
  } finally {
    // The directory was allocated just for this call. Jet may leave its own .ldb lock.
    for (const file of [copy, path.join(dir, 'input.ldb')]) {
      await files.rm(file, { force: true });
    }
    await files.rmdir(dir);
  }
}

async function streamMdbRows(config, options, handlers) {
  let started = false;
  return withJetFilename(config, input => streamJetRows(input, options, {
    ...handlers,
    onPage(event, child) { started = true; return handlers.onPage?.(event, child); },
    onPayments: handlers.onPayments && (rows => { started = true; return handlers.onPayments(rows); }),
  }), () => !started);
}

async function streamJetRows(config, { since, afterReceiveMemberId = 0, pageSize = MDB_SYNC_PAGE_SIZE } = {}, handlers = {}) {
  const args = [
    'sync-stream',
    `--path=${config.filePath}`,
    `--password=${config.password || ''}`,
    `--pageSize=${pageSize}`,
  ];
  if (since) args.push(`--since=${since}`);
  if (handlers.onPayments) args.push('--includePayments=1');
  if (handlers.checkParticipants) args.push('--checkParticipants=1');
  if (afterReceiveMemberId > 0) args.push(`--afterReceiveMemberId=${afterReceiveMemberId}`);

  const child = spawn(getMdbReaderPath(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  handlers.onChild?.(child);
  let stderr = '';
  let childError = null;
  let timedOut = false;
  let idleTimer = null;
  const resetIdleTimeout = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      if (!child.killed) child.kill();
    }, MDB_READER_IDLE_TIMEOUT_MS);
  };
  resetIdleTimeout();
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.stdout.on('data', resetIdleTimeout);
  child.on('error', (error) => { childError = error; });
  const closeResult = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  const lineReader = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  let complete = null;

  try {
    for await (const line of lineReader) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        throw new Error('MDB Reader의 스트리밍 응답을 해석하지 못했습니다.');
      }
      if (event.type === 'page') {
        await handlers.onPage?.(event, child);
      } else if (event.type === 'payments' && handlers.onPayments) {
        await handlers.onPayments(event.rows);
      } else if (event.type === 'complete') {
        complete = event;
      } else {
        const error = new Error(event.error || '설치된 MDB Reader가 스트리밍 동기화를 지원하지 않습니다.');
        error.code = 'MDB_READER_STREAM_UNSUPPORTED';
        throw error;
      }
    }
    const { code, signal } = await closeResult;
    if (timedOut) throw new Error('MDB Reader가 5분 동안 응답하지 않아 동기화를 중단했습니다. MDB 파일 잠금 또는 연결 상태를 확인해 주세요.');
    if (childError) throw childError;
    if (code !== 0 || signal) throw new Error(stderr.trim() || 'MDB Reader가 비정상 종료되었습니다.');
    if (!complete?.ok) throw new Error(complete?.error || 'MDB Reader가 완료 정보를 반환하지 않았습니다.');
    return complete;
  } catch (error) {
    if (!child.killed) child.kill();
    throw error;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    lineReader.close();
    handlers.onChild?.(null);
  }
}

function hasMdbReader() {
  return fs.existsSync(getMdbReaderPath());
}

function extractJsonOutput(stdout) {
  const marker = '__MDB_JSON__';
  const index = stdout.lastIndexOf(marker);
  if (index === -1) {
    throw new Error(stdout || 'MDB helper did not return JSON.');
  }
  return stdout.slice(index + marker.length).trim();
}

function buildPreamble(config) {
  return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$path = '${escapePowerShellString(config.filePath)}'
$password = '${escapePowerShellString(config.password || '')}'
function Write-JsonResult($value) {
  Write-Output ('__MDB_JSON__' + ($value | ConvertTo-Json -Depth 8 -Compress))
}
function Open-MdbConnection {
  $conn = New-Object -ComObject ADODB.Connection
  $options = New-Object System.Data.OleDb.OleDbConnectionStringBuilder
  $options.Provider = 'Microsoft.Jet.OLEDB.4.0'
  # Match MdbReader.JetPath when Jet cannot represent the chosen filename.
  $jetPath = $path
  $enc = [System.Text.Encoding]::Default
  if ($enc.GetString($enc.GetBytes($path)) -cne $path) {
    $fso = New-Object -ComObject Scripting.FileSystemObject
    $jetPath = $fso.GetFile($path).ShortPath
    if (!$jetPath -or $enc.GetString($enc.GetBytes($jetPath)) -cne $jetPath) {
      throw 'MDB 경로를 읽을 수 없습니다. 영문 폴더와 파일명을 사용해 주세요.'
    }
  }
  $options['Data Source'] = $jetPath
  $options['Jet OLEDB:Database Password'] = $password
  $options['Mode'] = 'Read'
  $conn.Open($options.ConnectionString)
  return $conn
}
function DbValue($recordset, $name) {
  $value = $recordset.Fields.Item($name).Value
  if ($null -eq $value -or [System.DBNull]::Value.Equals($value)) { return '' }
  return $value
}
function StringValue($recordset, $name) {
  $value = DbValue $recordset $name
  if ($null -eq $value) { return '' }
  return [string]$value
}
function IntValue($recordset, $name) {
  $value = DbValue $recordset $name
  if ($null -eq $value -or [string]$value -eq '') { return 0 }
  try { return [int]$value } catch { return 0 }
}
function BoolLabel($value) {
  if ($value -eq $true -or $value -eq -1 -or $value -eq 1 -or [string]$value -eq 'True') { return 'O' }
  return 'X'
}
function SmsLabel($value) {
  if ($value -eq $true -or $value -eq -1 -or $value -eq 1 -or [string]$value -eq 'True') { return '수신동의' }
  return '미동의'
}
function DateLabel($value) {
  if ($null -eq $value -or [System.DBNull]::Value.Equals($value) -or [string]$value -eq '') { return '' }
  if ($value -is [datetime]) { return $value.ToString('yyyy-MM-dd') }
  return [string]$value
}
function MonthLabel($value) {
  if ($null -eq $value -or [System.DBNull]::Value.Equals($value) -or [string]$value -eq '') { return '' }
  $num = [int]$value
  if ($num -le 0) { return '' }
  $year = [math]::Floor($num / 100)
  $month = $num % 100
  return ('{0:0000}-{1:00}' -f $year, $month)
}
function AddressLabel($city, $gu, $dong, $bunji) {
  return (@($city, $gu, $dong, $bunji) | Where-Object { $_ -and [string]$_ -ne '' }) -join ' '
}
`;
}



function formatAccessDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (num) => String(num).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

async function testConnection(config) {
  if (hasMdbReader()) {
    return runMdbReader([
      'test',
      `--path=${config.filePath}`,
      `--password=${config.password || ''}`,
    ], 60000);
  }

  const script = `
${buildPreamble(config)}
$conn = $null
try {
  $conn = Open-MdbConnection
  $rsTables = $conn.OpenSchema(20)
  $tableCount = 0
  while (-not $rsTables.EOF) {
    if ($rsTables.Fields.Item('TABLE_TYPE').Value -eq 'TABLE') { $tableCount++ }
    $rsTables.MoveNext()
  }
  $rsTables.Close()
  $memberCount = 0
  try {
    $rsMember = $conn.Execute('SELECT COUNT(*) AS C FROM [Member]')
    $memberCount = [int]$rsMember.Fields.Item('C').Value
    $rsMember.Close()
  } catch {}
  Write-JsonResult @{ ok = $true; tableCount = $tableCount; memberCount = $memberCount; driver = 'Microsoft.Jet.OLEDB.4.0 (32-bit)' }
} catch {
  Write-JsonResult @{ ok = $false; error = $_.Exception.Message }
  exit 0
} finally {
  if ($conn -and $conn.State -eq 1) { $conn.Close() }
}
`;
  const output = await runPowerShell(script, 60000);
  return JSON.parse(extractJsonOutput(output));
}

function readMdbRows(config, options) {
  return withJetFilename(config, input => readJetRows(input, options));
}

async function readJetRows(config, options = {}) {
  const since = options.since ? formatAccessDate(options.since) : '';
  const afterReceiveMemberId = Math.max(0, Math.trunc(Number(options.afterReceiveMemberId || 0)));
  if (hasMdbReader()) {
    const args = [
      'sync',
      `--path=${config.filePath}`,
      `--password=${config.password || ''}`,
      `--maxRows=${MAX_SYNC_ROWS}`,
    ];
    if (since) args.push(`--since=${since}`);
    if (afterReceiveMemberId > 0) args.push(`--afterReceiveMemberId=${afterReceiveMemberId}`);
    return runMdbReader(args, 300000);
  }

  const script = `
${buildPreamble(config)}
$since = '${escapePowerShellString(since)}'
$afterReceiveMemberId = ${afterReceiveMemberId}
$where = "1=1"
if ($afterReceiveMemberId -gt 0) {
  $where = "($where) AND rm.ReceiveMemberID > $afterReceiveMemberId"
}
if ($since) {
  $where = "($where) AND (rm.Updatedt >= #$since# OR rm.Createdt >= #$since# OR r.Updatedt >= #$since# OR r.Createdt >= #$since# OR m.UpdateDt >= #$since# OR m.CreateDt >= #$since# OR fi.UpdateDt >= #$since# OR fi.CreateDt >= #$since#)"
}
$conn = $null
try {
  $conn = Open-MdbConnection
  $countSql = "SELECT COUNT(*) AS C FROM ((([ReceiveMember] rm LEFT JOIN [Receive] r ON rm.ReceiveID = r.ReceiveID) LEFT JOIN [Member] m ON rm.MemberID = m.MemberID) LEFT JOIN [FamilyInfo] fi ON r.FamilyInfoID = fi.FamilyInfoID) WHERE $where"
  $rsCount = $conn.Execute($countSql)
  $total = [int]$rsCount.Fields.Item('C').Value
  $rsCount.Close()

  if ($total -gt ${MAX_SYNC_ROWS}) {
    Write-JsonResult @{ ok = $false; tooManyRows = $true; total = $total; maxRows = ${MAX_SYNC_ROWS} }
    exit 0
  }

  # 동참자별 삭제 열이 없는 MDB도 지원한다. 삭제 행은 증분 처리에 필요하다.
  $rmDeleted = '0'
  $schema = $conn.Execute('SELECT * FROM [ReceiveMember] WHERE 1=0')
  try {
    for ($i = 0; $i -lt $schema.Fields.Count; $i++) {
      if ($schema.Fields.Item($i).Name -eq 'Deleted') { $rmDeleted = 'rm.[Deleted]'; break }
    }
  } finally { $schema.Close() }
  $sql = @"
SELECT
  rm.ReceiveMemberID,
  $rmDeleted AS RmDeleted,
  rm.ReceiveID,
  rm.MemberID,
  rm.LocID,
  rm.LocCategory,
  rm.LocLocation,
  rm.LocNum,
  rm.GrpNum,
  rm.RowIndex,
  rm.MemberName AS RmMemberName,
  rm.IsYoungga,
  rm.Ganji,
  rm.Relation,
  rm.Comment AS RmComment,
  rm.Createdt AS RmCreatedt,
  rm.Updatedt AS RmUpdatedt,
  r.ReceiveName,
  r.Category,
  r.SubCategory,
  r.Createdt AS ReceiveCreatedt,
  r.Updatedt AS ReceiveUpdatedt,
  r.Startdt,
  r.Enddt,
  r.Comment AS ReceiveComment,
  r.Deleted AS ReceiveDeleted,
  m.MemberNo,
  m.MemberNumber,
  m.MemberName,
  m.BuddhistName,
  m.Gender,
  m.BirthDate,
  m.BirthLunar,
  m.MobilePhone,
  m.IsSms,
  m.Deleted AS MemberDeleted,
  m.UpdateDt AS MemberUpdatedt,
  fi.FamilyNumber,
  fi.FamilyHolderName,
  fi.FamilyPhone,
  fi.FamilyAddrZip,
  fi.FamilyAddrCity,
  fi.FamilyAddrGu,
  fi.FamilyAddrDong,
  fi.FamilyAddrBunji
FROM ((( [ReceiveMember] rm
  LEFT JOIN [Receive] r ON rm.ReceiveID = r.ReceiveID)
  LEFT JOIN [Member] m ON rm.MemberID = m.MemberID)
  LEFT JOIN [FamilyInfo] fi ON r.FamilyInfoID = fi.FamilyInfoID)
WHERE $where
ORDER BY rm.ReceiveMemberID DESC
"@

  $rs = $conn.Execute($sql)
  $rows = New-Object System.Collections.Generic.List[object]
  $receiveIds = @{}
  while (-not $rs.EOF) {
    $receiveId = IntValue $rs 'ReceiveID'
    if ($receiveId -gt 0) { $receiveIds[[string]$receiveId] = $true }
    $locCategory = StringValue $rs 'LocCategory'
    $locLocation = StringValue $rs 'LocLocation'
    $receiveName = StringValue $rs 'ReceiveName'
    $category = StringValue $rs 'Category'
    $subCategory = StringValue $rs 'SubCategory'
    $locationName = (@($locCategory, $locLocation, $receiveName, $category, $subCategory) | Where-Object { $_ -and [string]$_ -ne '' } | Select-Object -First 1)
    $lampNumber = ([string](StringValue $rs 'LocNum')).Trim()
    if ($lampNumber -eq '0') { $lampNumber = '' }
    $memberName = StringValue $rs 'MemberName'
    if (-not $memberName) { $memberName = StringValue $rs 'RmMemberName' }
    $familyHolder = StringValue $rs 'FamilyHolderName'
    if (-not $familyHolder) { $familyHolder = $memberName }
    $phone = StringValue $rs 'MobilePhone'
    if (-not $phone) { $phone = StringValue $rs 'FamilyPhone' }
    $updatedCandidates = @((DbValue $rs 'RmUpdatedt'), (DbValue $rs 'ReceiveUpdatedt'), (DbValue $rs 'MemberUpdatedt')) | Where-Object { $_ -and -not [System.DBNull]::Value.Equals($_) }
    $updatedAt = ''
    if ($updatedCandidates.Count -gt 0) { $updatedAt = ([datetime]($updatedCandidates | Sort-Object -Descending | Select-Object -First 1)).ToString('o') }
    $deleted = ([string](DbValue $rs 'RmDeleted') -in 'True','1','-1' -or
                [string](DbValue $rs 'ReceiveDeleted') -in 'True','1','-1' -or
                [string](DbValue $rs 'MemberDeleted') -in 'True','1','-1')

    $row = [ordered]@{
      source = 'mdb'
      mdbReceiveMemberId = IntValue $rs 'ReceiveMemberID'
      mdbReceiveId = $receiveId
      mdbMemberId = IntValue $rs 'MemberID'
      mdbLocId = IntValue $rs 'LocID'
      mdbUpdatedAt = $updatedAt
      mdbDeleted = [bool]$deleted
      name = $memberName
      phone = $phone
      status = '활동'
      '인등번호' = $lampNumber
      mdbHasLampNumber = $lampNumber.Length -gt 0
      '위치명' = [string]$locationName
      '등록일' = if (StringValue $rs 'Startdt') { StringValue $rs 'Startdt' } else { DateLabel (DbValue $rs 'ReceiveCreatedt') }
      '신도번호' = if ((StringValue $rs 'MemberNumber')) { StringValue $rs 'MemberNumber' } elseif ((StringValue $rs 'MemberNo') -and (StringValue $rs 'MemberNo') -ne '0') { StringValue $rs 'MemberNo' } else { StringValue $rs 'MemberID' }
      '대주' = $familyHolder
      '영가여부' = BoolLabel (DbValue $rs 'IsYoungga')
      '동참자' = $memberName
      '법명' = StringValue $rs 'BuddhistName'
      '성별' = StringValue $rs 'Gender'
      '접수비고' = if (StringValue $rs 'RmComment') { StringValue $rs 'RmComment' } else { StringValue $rs 'ReceiveComment' }
      '간지' = StringValue $rs 'Ganji'
      '음력' = BoolLabel (DbValue $rs 'BirthLunar')
      '생일' = StringValue $rs 'BirthDate'
      '휴대폰' = $phone
      'DM' = SmsLabel (DbValue $rs 'IsSms')
      '우편번호' = StringValue $rs 'FamilyAddrZip'
      '주소' = AddressLabel (StringValue $rs 'FamilyAddrCity') (StringValue $rs 'FamilyAddrGu') (StringValue $rs 'FamilyAddrDong') (StringValue $rs 'FamilyAddrBunji')
      '주소(동)' = StringValue $rs 'FamilyAddrDong'
      '주소(번지)' = StringValue $rs 'FamilyAddrBunji'
      '가족순서' = if (StringValue $rs 'RowIndex') { StringValue $rs 'RowIndex' } else { StringValue $rs 'GrpNum' }
      '최종납부월' = ''
      '접수명' = $receiveName
      '분류' = $category
      '세부분류' = $subCategory
    }
    if (${options.checkParticipants ? '$true' : '$false'}) {
      $row['mdbParticipantDeleted'] = if ($rmDeleted -eq '0') { $null } else { [string](DbValue $rs 'RmDeleted') -in 'True','1','-1' }
    }
    $rows.Add([pscustomobject]$row)
    $rs.MoveNext()
  }
  $rs.Close()

  $paymentByReceiveId = @{}
  $receiveIdArray = @($receiveIds.Keys | ForEach-Object { [int]$_ })
  for ($offset = 0; $offset -lt $receiveIdArray.Count; $offset += 500) {
    $end = [Math]::Min($offset + 499, $receiveIdArray.Count - 1)
    $chunk = $receiveIdArray[$offset..$end]
    if ($chunk.Count -eq 0) { continue }
    $inList = ($chunk | ForEach-Object { [string]$_ }) -join ','
    $paySql = "SELECT ReceiveID, MAX(ReceiveYr * 100 + ReceiveMon) AS LastYm FROM [ReceiveCollectMonth] WHERE ReceiveID IN ($inList) GROUP BY ReceiveID"
    $payRs = $conn.Execute($paySql)
    while (-not $payRs.EOF) {
      $paymentByReceiveId[[string]$payRs.Fields.Item('ReceiveID').Value] = MonthLabel $payRs.Fields.Item('LastYm').Value
      $payRs.MoveNext()
    }
    $payRs.Close()
  }

  foreach ($row in $rows) {
    $receiveKey = [string]$row.mdbReceiveId
    if ($paymentByReceiveId.ContainsKey($receiveKey)) {
      $row.'최종납부월' = $paymentByReceiveId[$receiveKey]
    }
  }

  $payments = New-Object 'System.Collections.Generic.List[object]'
  if ($since) {
    $payRs = $conn.Execute("SELECT ReceiveID, MAX(ReceiveYr * 100 + ReceiveMon) AS LastYm FROM [ReceiveCollectMonth] WHERE ReceiveID > 0 GROUP BY ReceiveID")
    while (-not $payRs.EOF) {
      $payments.Add(@([int]$payRs.Fields.Item('ReceiveID').Value, [int]$payRs.Fields.Item('LastYm').Value))
      $payRs.MoveNext()
    }
    $payRs.Close()
  }
  Write-JsonResult @{ ok = $true; total = $total; rows = @($rows.ToArray()); payments = $payments; syncedAt = (Get-Date).ToString('o') }
} catch {
  Write-JsonResult @{ ok = $false; error = $_.Exception.Message }
  exit 0
} finally {
  if ($conn -and $conn.State -eq 1) { $conn.Close() }
}
`;
  const output = await runPowerShell(script, 300000);
  return JSON.parse(extractJsonOutput(output));
}

function normalizeRows(rows) {
  return Array.isArray(rows) ? rows : (rows ? [rows] : []);
}

function getMaxReceiveMemberId(rows) {
  return normalizeRows(rows).reduce((max, row) => {
    const value = Number(row?.mdbReceiveMemberId || 0);
    return Number.isFinite(value) && value > max ? value : max;
  }, 0);
}

function getDateWithGrace(value, graceMs = 2 * 60 * 1000) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Date(date.getTime() - graceMs);
}

module.exports = function setupMdbService(ipcMain, memberRepository, settingsStore, app, restoreSafety, update, writer) {
  const write = (method, ...args) => writer ? writer.run(method, ...args) : memberRepository[method](...args);
  let committing = false;
  const assertWritable = () => {
    if (committing) throw new Error('명단 저장이 끝난 뒤 다시 시도해 주세요.');
  };
  let disposed = false;
  let syncTimer = null;
  let debounceTimer = null;
  let activeMdbReader = null;
  let isSyncing = false;
  let syncGeneration = 0;
  let catchUpRequired = false;
  let correctionDue = false;
  let lastObservedMtimeMs;
  let retry = null;
  let pendingConfig = memberRepository.getMeta('pendingMdbConfig');
  let disconnectPending = memberRepository.getMeta('pendingMdbDisconnect') === '1';
  let restorePending = memberRepository.getMeta('pendingRestoreSmsPause') === '1';

  // 설정 파일과 SQLite의 원자적 갱신을 연결하는 복구 표식.
  // 비밀번호는 기존과 같이 설정 파일에만 두고, DB에는 커밋된 설정 ID만 남긴다.
  const finishChanges = () => {
    // 복원은 DB 교체가 끝난 뒤에만 발송 설정을 끈다. 두 설정 파일을 모두
    // 정리하기 전에 종료되면 DB 표식을 보고 다음 로그인 때 같은 작업을 반복한다.
    if (restorePending) restoreSafety.pauseAutoSms();
    if (disconnectPending) {
      settingsStore.set('mdbSync', { ...DEFAULT_CONFIG });
      memberRepository.setMeta('pendingMdbDisconnect', '0');
      disconnectPending = false;
    } else if (pendingConfig) {
      const pending = settingsStore.get('mdbPending');
      if (pending?.id !== pendingConfig || !pending.config?.filePath) {
        throw new Error('완료되지 않은 MDB 연결 설정을 복구할 수 없습니다.');
      }
      settingsStore.set('mdbSync', pending.config);
      memberRepository.setMeta('pendingMdbConfig', '');
      pendingConfig = '';
    }
    if (restorePending) {
      memberRepository.setMeta('pendingRestoreSmsPause', '0');
      restorePending = false;
    }
    if (settingsStore.get('mdbPending')) {
      try { settingsStore.delete('mdbPending'); } catch { /* 완료한 임시 설정은 다음 실행 때 정리 */ }
    }
  };
  const recoveryPending = () => Boolean(disconnectPending || pendingConfig || restorePending);
  const recoveryMessage = '명단 변경은 저장됐지만 연동 설정을 마치지 못해 문자 발송을 보류합니다. 디스크 공간과 쓰기 권한을 확인하고 앱을 다시 열어 주세요.';
  try { finishChanges(); } catch (error) {
    console.error(recoveryMessage, error);
  }

  const getConfig = (includePassword = false) => {
    const saved = recoveryPending() ? {} : settingsStore.get('mdbSync') || {};
    return toPlainConfig({ ...DEFAULT_CONFIG, ...saved }, includePassword);
  };

  const makeConfig = (patch) => {
    const previous = getConfig(true);
    const filePath = patch.filePath ?? previous.filePath;
    return {
      filePath,
      keyword: patch.keyword ?? previous.keyword,
      enabled: patch.enabled ?? previous.enabled,
      password: patch.password || (previous.filePath === filePath ? previous.password : ''),
      pollIntervalSeconds: normalizeSeconds(patch.pollIntervalSeconds ?? previous.pollIntervalSeconds, DEFAULT_CONFIG.pollIntervalSeconds, 3),
      updateScanIntervalSeconds: normalizeSeconds(patch.updateScanIntervalSeconds ?? previous.updateScanIntervalSeconds, DEFAULT_CONFIG.updateScanIntervalSeconds, 30),
    };
  };
  let lastStatus = {
    state: recoveryPending() ? 'error' : 'idle',
    message: recoveryPending() ? recoveryMessage : 'MDB 동기화 대기 중',
    syncedAt: recoveryPending() ? '' : settingsStore.get('mdbSync.lastSyncAt') || '',
    rowCount: recoveryPending() ? 0 : update?.status().corrected && getConfig().filePath
      ? memberRepository.count() : settingsStore.get('mdbSync.lastRowCount') || 0,
    error: recoveryPending() ? recoveryMessage : '',
  };

  const canSend = () => {
    if (disposed || recoveryPending() || update?.pending() || isSyncing || catchUpRequired || correctionDue) return false;
    try {
      const config = getConfig();
      if (!config.enabled) return true;
      return !!config.filePath && fs.statSync(config.filePath).mtimeMs === lastObservedMtimeMs;
    } catch { return false; }
  };

  const stopPolling = () => {
    // 이미 실행 중인 MDB 읽기가 완료되더라도 이후 DB에 반영하지 못하게 한다.
    syncGeneration += 1;
    if (syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (activeMdbReader && !activeMdbReader.killed) activeMdbReader.kill();
    lastObservedMtimeMs = 0;
  };

  const emitStatus = (patch) => {
    if (disposed) return;
    lastStatus = { ...lastStatus, autoChanged: false, canSend: patch.state === 'idle' && !recoveryPending(), ...patch };
    if (update?.pending()) lastStatus.canSend = false;
    BrowserWindow.getAllWindows().forEach((window) => {
      if (!window.isDestroyed()) window.webContents.send('mdb-sync-status', lastStatus, ipcMain.sessionId);
    });
  };

  const getStoredMaxReceiveMemberId = () => {
    const value = Number(settingsStore.get('mdbSync.maxReceiveMemberId') || 0);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  };

  const getUpdateScanCursor = () => (
    settingsStore.get('mdbSync.lastUpdateScanAt')
    || settingsStore.get('mdbSync.lastFullSyncAt')
    || settingsStore.get('mdbSync.lastSyncAt')
    || ''
  );

  const shouldRunUpdateScan = (config) => {
    const cursor = getUpdateScanCursor();
    if (!cursor) return false;
    const lastScanMs = new Date(cursor).getTime();
    if (Number.isNaN(lastScanMs)) return false;
    const intervalMs = normalizeSeconds(
      config.updateScanIntervalSeconds,
      DEFAULT_CONFIG.updateScanIntervalSeconds,
      30,
    ) * 1000;
    return Date.now() - lastScanMs >= intervalMs;
  };

  const getFailureMessage = (result) => {
    if (result.tooManyRows) {
      return `동기화 대상이 ${result.total.toLocaleString()}건입니다. 너무 많습니다.`;
    }
    if (!result.error) return 'MDB 동기화에 실패했습니다.';
    
    const msg = String(result.error).toLowerCase();
    if (msg.includes('not a valid password')) {
      return '비밀번호가 올바르지 않습니다.';
    }
    if (msg.includes('cannot open any more databases')) {
      return '데이터베이스 파일이 이미 사용 중입니다. 열려있는 파일을 닫아주세요.';
    }
    if (msg.includes('not a valid path') || msg.includes('could not find file')) {
      return 'MDB 파일을 찾을 수 없거나 파일 경로가 잘못되었습니다.';
    }
    if (msg.includes('file already in use') || msg.includes('exclusive')) {
      return '데이터베이스 파일이 다른 프로그램에 의해 잠겨 있습니다. (엑세스 거부됨)';
    }
    if (msg.includes('unrecognized database format')) {
      return '알 수 없는 데이터베이스 형식입니다. 정상적인 MDB 파일인지 확인하세요.';
    }
    return result.error;
  };

  const syncNow = async (draft) => {
    const manual = Boolean(draft);
    if (disposed) return { ok: false, cancelled: true };
    if (recoveryPending()) return { ok: false, error: recoveryMessage };
    if (!manual && update?.pending()) return { ok: false, error: update.status().message };
    if (isSyncing) return { ok: false, error: '이미 MDB 동기화가 진행 중입니다.' };

    if (manual && restoreSafety?.isSending()) return { ok: false, error: busyMessage };
    const config = draft || getConfig(true);
    const active = getConfig();
    const startedAt = Date.now();
    const scanStartedAt = new Date(startedAt).toISOString();
    const runGeneration = syncGeneration;
    const stale = () => disposed || runGeneration !== syncGeneration;
    const checkActive = () => {
      if (stale()) throw new Error('MDB 동기화가 취소되었습니다.');
    };
    isSyncing = true;
    let autoChanged = false;
    let initialMtime;
    emitStatus({ state: 'syncing', message: manual ? 'MDB 파일에서 데이터를 읽고 분석하는 중입니다...' : 'MDB 변경 사항을 확인하고 있습니다...', error: '' });
    try {
      if (!config.filePath || !fs.existsSync(config.filePath)) throw new Error('선택한 MDB 파일을 찾을 수 없습니다.');
      initialMtime = fs.statSync(config.filePath).mtimeMs;
      const readRows = async (options, apply) => {
        let processed = 0;
        let maxId = 0;
        let paymentCount = 0;
        const readPayments = entries => {
          checkActive();
          if (!Array.isArray(entries)) throw new Error('MDB 납부 내역을 읽을 수 없습니다.');
          paymentCount += entries.length;
          return write('stageMdbPayments', entries);
        };
        const consume = (data, total) => {
          checkActive();
          const rows = normalizeRows(data);
          processed += rows.length;
          maxId = Math.max(maxId, getMaxReceiveMemberId(rows));
          return apply(rows, processed, total);
        };
        if (hasMdbReader()) {
          const complete = await streamMdbRows(config, { ...options, since: options.since ? formatAccessDate(options.since) : '',
            pageSize: manual ? MDB_FULL_PAGE_SIZE : MDB_SYNC_PAGE_SIZE }, {
            onChild: child => { activeMdbReader = child; },
            onPage: event => consume(event.rows, Number(event.total)),
            onPayments: options.since ? readPayments : undefined,
          });
          checkActive();
          if (Number(complete.processed) !== processed || Number(complete.total) !== processed ||
              (options.since && complete.paymentCount !== paymentCount)) {
            throw new Error('MDB 조회 건수가 일치하지 않습니다. 다시 동기화해 주세요.');
          }
        } else {
          const result = await readMdbRows(config, options);
          checkActive();
          if (!result.ok) throw new Error(getFailureMessage(result));
          if (normalizeRows(result.rows).length !== Number(result.total)) {
            throw new Error('MDB 조회 건수가 일치하지 않습니다. 다시 동기화해 주세요.');
          }
          await consume(result.rows, Number(result.total));
          if (options.since) await readPayments(result.payments);
        }
        return { processed, maxId };
      };

      if (manual) {
        const syncId = require('node:crypto').randomUUID();
        if (writer) await writer.run('beginMdbFullSync', syncId);
        else memberRepository.beginMdbFullSync(syncId);
        checkActive();
        let committed = false;
        try {
          let storageChecked = false;
          let rowCount = 0;
          const full = await readRows({}, async (rows, processed, total) => {
            if (!storageChecked && rows.length && total && memberRepository.getStorageInfo) {
              const storage = memberRepository.getStorageInfo();
              if (storage?.availableBytes != null) {
                const bytesPerRow = Buffer.byteLength(JSON.stringify(rows), 'utf8') / rows.length;
                const required = Math.ceil(bytesPerRow * total * 1.35 + storage.databaseBytes * 1.2 + 128 * 1024 * 1024);
                if (storage.availableBytes < required) {
                  throw new Error('MDB 동기화에 필요한 디스크 공간이 부족합니다. 약 ' + Math.ceil(required / 1024 / 1024).toLocaleString() + 'MB 이상 확보해 주세요.');
                }
              }
              storageChecked = true;
            }
            rowCount = await write('stageMdbRows', syncId, rows);
            checkActive();
            emitStatus({
              state: 'syncing', message: '데이터 읽는 중... (' + processed.toLocaleString() + ' / ' + total.toLocaleString() + '건)',
              rowCount: processed, error: '',
            });
          });
          checkActive();
          if (fs.statSync(config.filePath).mtimeMs !== initialMtime) {
            throw new Error('조회 중 MDB가 변경되어 기존 명단을 유지했습니다. 다시 시도해 주세요.');
          }
          const preparedAt = new Date().toISOString();
          const next = {
            ...config, maxReceiveMemberId: full.maxId, lastUpdateScanAt: scanStartedAt,
            lastFullSyncAt: preparedAt, lastSyncAt: preparedAt, lastRowCount: rowCount, lastElapsedMs: 0,
          };
          if (restoreSafety?.isSending()) throw new Error(busyMessage);
          const pauseSms = !!restoreSafety && !sameMdbSource(active, config);
          settingsStore.set('mdbPending', { id: syncId, config: next });
          update?.beforeChange();
          committing = true;
          emitStatus({ state: 'syncing', message: '직전 명단 보관 및 새 명단 저장 중...', canSend: false });
          try {
            rowCount = await write('commitMdbFullSync', syncId, { pendingConfig: syncId, pauseSms });
          } catch (error) {
            // The worker might have exited after COMMIT but before replying.
            if (disposed || memberRepository.getMeta('pendingMdbConfig') !== syncId) throw error;
            rowCount = memberRepository.count();
          }
          committed = true;
          checkActive();
          if (writer) memberRepository.recordWorkerCommit();
          const elapsedMs = Date.now() - startedAt;
          const syncedAt = new Date().toISOString();
          pendingConfig = syncId;
          restorePending = pauseSms || Boolean(update?.pending());
          let warning;
          try {
            settingsStore.set('mdbPending', { id: syncId, config: {
              ...next, lastFullSyncAt: syncedAt, lastSyncAt: syncedAt, lastElapsedMs: elapsedMs,
            } });
            finishChanges();
            update?.replaced();
          } catch { warning = recoveryMessage; }
          restartPolling(initialMtime);
          emitStatus({
            state: warning ? 'error' : 'idle', message: warning || 'MDB 동기화 완료: ' + rowCount.toLocaleString() + '건',
            rowCount, syncedAt, elapsedMs, error: warning || '',
          });
          return { ok: true, warning, config: toPlainConfig(next), autoSmsPaused: pauseSms, rowCount, sourceRows: full.processed, total: full.processed, incremental: false, elapsedMs, syncedAt, maxReceiveMemberId: full.maxId };
        } finally {
          if (!committed && !disposed) {
            await write('discardMdbFullSync', syncId);
            if (!disposed && settingsStore.get('mdbPending')?.id === syncId) {
              try { settingsStore.delete('mdbPending'); } catch { /* DB 표식이 없으므로 재시작 시 무시 */ }
            }
          }
        }
      }

      const watermark = getStoredMaxReceiveMemberId();
      const since = getDateWithGrace(getUpdateScanCursor());
      if (!since || (!watermark && !settingsStore.get('mdbSync.lastFullSyncAt'))) {
        throw new Error('MDB 연결에 전체 동기화 기록이 없습니다. 전체 동기화를 먼저 실행해 주세요.');
      }
      const scan = catchUpRequired || shouldRunUpdateScan(config);
      let incoming, correction, paymentChanges;
      await write('beginMdbDelta');
      checkActive();
      try {
        const stage = rows => write('stageMdbDelta', rows);
        incoming = await readRows({ afterReceiveMemberId: watermark }, stage);
        checkActive();
        correction = scan ? await readRows({ since }, stage) : null;
        checkActive();
        if (fs.statSync(config.filePath).mtimeMs !== initialMtime) {
          throw new Error('조회 중 MDB가 변경되어 기존 명단을 유지했습니다. 다음 감지 주기에 다시 시도합니다.');
        }
        committing = true;
        paymentChanges = await write('commitMdbDelta', scan);
        autoChanged = Boolean(incoming.processed || correction?.processed || paymentChanges);
        if (writer && autoChanged && !disposed) memberRepository.recordWorkerCommit();
      } finally {
        if (!disposed) await write('discardMdbDelta');
      }
      checkActive();
      const elapsedMs = Date.now() - startedAt;
      const syncedAt = new Date().toISOString();
      const rowCount = memberRepository.count();
      // 보정은 최근 수정된 일부 행만 조회한다. 보정에서 본 신규 ID로 커서를 건너뛰지 않는다.
      const maxReceiveMemberId = Math.max(watermark, incoming.maxId);
      settingsStore.set('mdbSync', {
        ...settingsStore.get('mdbSync'), maxReceiveMemberId, lastSyncAt: syncedAt,
        lastRowCount: rowCount, lastElapsedMs: elapsedMs,
        ...(scan ? { lastUpdateScanAt: scanStartedAt } : {}),
      });
      lastObservedMtimeMs = initialMtime;
      retry = null;
      catchUpRequired = fs.statSync(config.filePath).mtimeMs !== initialMtime;
      correctionDue = !scan;
      const newRows = incoming.processed;
      const correctionRows = (correction?.processed || 0) + paymentChanges;
      const message = correctionDue || catchUpRequired
        ? 'MDB 수정 보정이 끝날 때까지 문자 발송을 보류합니다.'
        : 'MDB 신규 ' + newRows.toLocaleString() + '건 / 보정 ' + correctionRows.toLocaleString() + '건 반영 완료';
      emitStatus({ state: 'idle', message, syncedAt, rowCount, elapsedMs, error: '', autoChanged, canSend: !catchUpRequired && !correctionDue });
      return { ok: true, rowCount, sourceRows: newRows + correctionRows, newRows, correctionRows, incremental: true, updateScanRan: scan, maxReceiveMemberId, elapsedMs, syncedAt };
    } catch (error) {
      if (stale()) return { ok: false, cancelled: true, error: 'MDB 연동이 해제되었습니다.' };
      if (!manual || (active.enabled && active.filePath === config.filePath)) catchUpRequired = true;
      const message = error.message || 'MDB 동기화에 실패했습니다.';
      if (!manual) {
        // 일시적인 실패는 다음 주기에 한 번 더 확인한다. 같은 원본이 같은 오류를
        // 반복하면 대용량 납부 집계를 매 감시 주기마다 다시 실행하지 않는다.
        const failures = retry?.mtime === initialMtime && retry?.message === message ? retry.failures + 1 : 1;
        const delay = failures === 1 ? 0 : Math.min(300000, 30000 * 2 ** (failures - 2));
        retry = { mtime: initialMtime, message, failures, after: Date.now() + delay };
      }
      emitStatus({ state: 'error', message, error: message, autoChanged });
      return { ok: false, error: message };
    } finally {
      committing = false;
      isSyncing = false;
      // 엑셀 교체나 초기화가 진행 중인 읽기를 무효화한 경우, 새 명단의 발송 상태를 다시 알린다.
      if (!disposed && stale()) emitStatus({ state: lastStatus.state, canSend: canSend() });
    }
  };

  const scheduleAutoSync = () => {
    if (debounceTimer || disposed || recoveryPending()) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void syncNow().catch(error => {
        catchUpRequired = true;
        emitStatus({ state: 'error', message: error.message, error: error.message });
      });
    }, SYNC_DEBOUNCE_MS);
  };

  const restartPolling = (verifiedMtime) => {
    if (syncTimer) clearInterval(syncTimer);
    if (debounceTimer) clearTimeout(debounceTimer);
    syncTimer = debounceTimer = null;
    correctionDue = false;
    retry = null;
    const config = getConfig();
    lastObservedMtimeMs = verifiedMtime;
    catchUpRequired = config.enabled && verifiedMtime === undefined;
    if (update?.pending() || !config.enabled || !config.filePath) return;

    // 로그인 시 파일 수정 시각만 초기화하면 로그아웃 중 변경이 사라진다.
    // 신규 ID와 기존 행 수정을 함께 확인하기 전까지는 문자를 보내지 않는다.
    if (catchUpRequired) scheduleAutoSync();
    syncTimer = setInterval(() => {
      if (disposed || isSyncing || recoveryPending()) return;
      try {
        const current = fs.statSync(config.filePath).mtimeMs;
        if (retry?.mtime === current && Date.now() < retry.after) return;
        if (catchUpRequired || current !== lastObservedMtimeMs || (correctionDue && shouldRunUpdateScan(config))) {
          scheduleAutoSync();
        }
      } catch (error) {
        catchUpRequired = true;
        if (lastStatus.error !== error.message) {
          emitStatus({ state: 'error', message: 'MDB 파일 감시 중 오류가 발생했습니다.', error: error.message });
        }
      }
    }, normalizeSeconds(config.pollIntervalSeconds, DEFAULT_CONFIG.pollIntervalSeconds, 3) * 1000);
  };

  // 업데이트 검사는 납부월과 일반 증분 커서를 건드리지 않고 전체 신청을 대조한다.
  const readParticipants = async (config, stage) => {
    if (!hasMdbReader()) {
      const result = await readMdbRows(config, { checkParticipants: true });
      if (!result.ok || !Array.isArray(result.rows)) throw new Error('MDB 조회 실패');
      stage(result.rows);
      return result.total;
    }
    const complete = await streamMdbRows(config, {}, {
      checkParticipants: true,
      onChild: child => { activeMdbReader = child; },
      onPage: page => {
        if (disposed || !page.ok) throw new Error('MDB 검사 중단');
        stage(page.rows);
      },
    });
    if (complete.total !== complete.processed) throw new Error('MDB 검사 건수 불일치');
    return complete.total;
  };

  const checkUpdate = async () => {
    if (!update?.pending() || isSyncing || disposed) return;
    stopPolling();
    isSyncing = true;
    const generation = syncGeneration;
    const current = () => !disposed && syncGeneration === generation;
    const config = getConfig(true);
    try {
      const sameConnection = () => current() && getConfig().filePath === config.filePath;
      const work = update.run(config, readParticipants, sameConnection, () => {
        settingsStore.set('mdbSync', { ...settingsStore.get('mdbSync'), enabled: false });
      });
      emitStatus({ state: 'syncing', message: update.status().message, error: '', canSend: false });
      await work;
    } finally {
      isSyncing = false;
    }
    if (!current()) return;
    const result = update.status();
    if (!update.pending()) restartPolling();
    emitStatus({
      state: update.pending() || recoveryPending() ? 'error' : 'idle',
      message: recoveryPending() ? recoveryMessage : result.message,
      error: recoveryPending() ? recoveryMessage : update.pending() ? result.message : '',
      rowCount: memberRepository.count(), autoChanged: result.corrected > 0, canSend: canSend(),
    });
  };
  ipcMain.handle('get-update-check', () => update?.status());
  ipcMain.handle('retry-update-check', async () => {
    await checkUpdate();
    return update?.status();
  });
  ipcMain.handle('select-mdb-file', async () => {
    const result = await dialog.showOpenDialog({
      title: 'MDB 파일 선택',
      properties: ['openFile'],
      filters: [{ name: 'Access Database', extensions: ['mdb', 'accdb'] }],
    });
    if (disposed || result.canceled || !result.filePaths[0]) return null;
    // 선택은 초안이다. 이전 연결과 커서는 새 파일의 전체 조회·저장에 성공해야 교체한다.
    return toPlainConfig(makeConfig({ filePath: result.filePaths[0] }));
  });

  ipcMain.handle('get-mdb-config', () => getConfig(false));
  ipcMain.handle('save-mdb-config', (_, patch = {}) => {
    if (disposed || isSyncing || recoveryPending()) throw new Error('MDB 처리 중에는 설정을 바꿀 수 없습니다.');
    const config = makeConfig(patch);
    const old = getConfig();
    if (!old.filePath || config.filePath !== old.filePath || config.keyword !== old.keyword) {
      throw new Error('새 파일은 전체 동기화를 완료한 후에 연결됩니다.');
    }
    settingsStore.set('mdbSync', { ...settingsStore.get('mdbSync'), ...config });
    restartPolling();
    emitStatus({
      state: 'idle', canSend: canSend(), error: '',
      message: config.enabled ? 'MDB 변경 사항을 확인하고 있습니다.' : 'MDB 변경 자동 감지가 꺼졌습니다.',
    });
    return toPlainConfig(config);
  });

  ipcMain.handle('test-mdb-connection', async (_, patch = {}) => {
    const config = makeConfig(patch);
    if (!config.filePath) return { ok: false, error: 'MDB 파일을 먼저 선택해 주세요.' };
    try { return await withJetFilename(config, testConnection); }
    catch { return { ok: false, error: 'MDB 파일을 열 수 없습니다. 파일 경로와 사용 권한을 확인하세요.' }; }
  });
  ipcMain.handle('sync-mdb-now', (_, patch = {}) => syncNow(makeConfig(patch)));
  ipcMain.handle('get-mdb-sync-status', () => ({
    ...lastStatus, canSend: canSend(),
    rowCount: !isSyncing && getConfig().filePath ? memberRepository.count() : lastStatus.rowCount,
  }));

  const disconnect = (commit, message, restoring = false) => {
    if (committing) return { ok: false, error: '명단 저장이 끝난 뒤 다시 시도해 주세요.' };
    if (update?.status().state === 'checking') return { ok: false, error: '업데이트 검사가 끝난 뒤 명단을 변경해 주세요.' };
    if (restoreSafety?.isSending()) return { ok: false, error: busyMessage };
    // 삭제·엑셀 교체와 해제 표식을 같은 트랜잭션에서 저장한다. 이후 설정 저장이
    // 실패해도 원본 MDB의 자동 감시를 재개하거나 성공한 교체를 실패로 알리지 않는다.
    if (recoveryPending()) return { ok: false, error: recoveryMessage };
    let result;
    try {
      update?.beforeChange();
      result = commit();
    } catch (error) { return { ok: false, error: error.message }; }
    disconnectPending = true;
    restorePending = restoring || Boolean(update?.pending()) || memberRepository.getMeta('pendingRestoreSmsPause') === '1';
    stopPolling();
    catchUpRequired = correctionDue = false;
    let warning;
    try {
      update?.replaced(restoring);
      finishChanges();
      if (update?.pending()) warning = update.status().message;
    } catch { warning = recoveryMessage; }
    const count = restoring ? result.count : 0;
    emitStatus({ state: warning ? 'error' : 'idle', message: warning || message, rowCount: count, syncedAt: '', error: warning || '' });
    return restoring ? { ok: true, warning, count } : { ok: true, warning };
  };
  ipcMain.handle('get-restore-preview', () => {
    assertWritable();
    return memberRepository.getRestorePreview();
  });
  ipcMain.handle('restore-previous-members', (_, token) => {
    if (isSyncing) return { ok: false, error: 'MDB 동기화가 끝난 뒤 명단을 다시 확인해 주세요.' };
    if (!restoreSafety || restoreSafety.isSending()) {
      return { ok: false, error: '문자 발송이 끝난 뒤 명단을 다시 확인해 주세요.' };
    }
    return disconnect(() => memberRepository.restorePreviousMembers(token, update?.verifyRestoreBackup), '직전 명단 복원 완료', true);
  });
  ipcMain.handle('clear-mdb-data', () => disconnect(() => memberRepository.clearMdbMembers(), '화면 데이터 초기화 완료'));
  ipcMain.handle('activate-excel-source', (_, members) => {
    return disconnect(() => memberRepository.replaceFromExcel(members, {
      pauseSms: !!restoreSafety,
    }), 'MDB 연동 해제됨');
  });

  ipcMain.handle('get-mdb-sync-logs', (_event, options) => {
    return memberRepository.getMdbSyncLogs(options);
  });

  ipcMain.handle('clear-mdb-sync-logs', () => {
    assertWritable();
    update?.beforeChange();
    return memberRepository.clearMdbSyncLogs();
  });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    app.removeListener('before-quit', dispose);
    stopPolling();
  };

  dispose.canSend = canSend;
  dispose.assertWritable = () => {
    assertWritable();
    // A manual edit during staging could be silently replaced by the incoming rows.
    if (isSyncing) throw new Error('MDB 동기화가 끝난 뒤 회원을 변경해 주세요.');
  };
  dispose.restorePending = () => restorePending;
  if (update?.pending()) void checkUpdate();
  else restartPolling();
  app.on('before-quit', dispose);
  return dispose;
};
