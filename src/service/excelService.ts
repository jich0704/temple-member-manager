import type { Member } from '@/types/member';
import * as XLSX from 'xlsx';

type ExcelRawRow = Record<string, string | number | boolean | Date | undefined>;
type FormattedRow = Record<string, string | number | boolean | undefined>;

const isPaddedLamp = (lamp: unknown, display: unknown): display is string =>
  typeof lamp === 'number' && Number.isSafeInteger(lamp) && lamp >= 0 &&
  typeof display === 'string' && /^0\d+$/.test(display) && Number(display) === lamp;

const formatDate = (value: Date) => {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const normalizePaymentMonth = (value: string | number | boolean | Date | undefined) => {
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
  }
  // 일자가 잘못된 문자열을 여기서 잘라내면 DB가 유효성을 판별할 수 없다.
  return typeof value === 'string' ? value.trim() : value;
};

const normalizeExcelValue = (key: string, value: string | number | boolean | Date | undefined) => {
  if (key === '최종납부월' || key === '납부만료월') return normalizePaymentMonth(value);
  if (value instanceof Date) return formatDate(value);
  if (typeof value !== 'string') return value;

  if (key === '영가여부') {
    if (value === 'Checked') return 'O';
    if (value === 'Unchecked') return 'X';
  }

  if (key === '음력') {
    if (value === 'Checked') return '음력';
    if (value === 'Unchecked') return '양력';
  }

  if (key === 'DM') {
    if (value === 'Checked') return '수신동의';
    if (value === 'Unchecked') return '미동의';
  }

  return value;
};

export const parseExcel = (file: File): Promise<Member[]> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = (evt) => {
      try {
        const result = evt.target?.result;
        if (!(result instanceof ArrayBuffer)) {
          throw new Error('엑셀 파일을 읽을 수 없습니다.');
        }

        const workbook = XLSX.read(result, { type: 'array', cellDates: true });
        const firstSheetName = workbook.SheetNames[0];
        if (!firstSheetName || !workbook.Sheets[firstSheetName]) {
          throw new Error('읽을 수 있는 시트가 없습니다.');
        }
        const sheet = workbook.Sheets[firstSheetName];
        let lampColumn: number | undefined;
        // SheetJS는 중복된 제목 뒤에 _1을 붙인다. DM이나 연락처가 두 개면 어느 값도 임의로 택하지 않는다.
        if (sheet['!ref']) {
          const range = XLSX.utils.decode_range(sheet['!ref']);
          const headers = new Set<string>();
          for (let c = range.s.c; c <= range.e.c; c++) {
            const cell = sheet[XLSX.utils.encode_cell({ r: range.s.r, c })];
            const title = String(cell?.v ?? '').trim();
            if (!title) continue;
            if (headers.has(title)) throw new Error('중복된 열 제목이 있습니다. ' + title);
            headers.add(title);
            if (title === '인등번호') lampColumn = c;
          }
        }
        const data = XLSX.utils.sheet_to_json<ExcelRawRow>(sheet, { defval: '' });
        if (data.length === 0) {
          throw new Error('회원 데이터가 없는 엑셀 파일입니다.');
        }

        const parsed: Member[] = data.map((row) => {
          const formattedRow: FormattedRow = {};

          Object.keys(row).forEach((key) => {
            const header = key.trim();
            if (header === 'excelLampDisplay') {
              throw new Error('excelLampDisplay는 앱에서 사용하는 열 이름입니다. 엑셀 열 제목을 변경해 주세요.');
            }
            if (Object.hasOwn(formattedRow, header)) throw new Error('중복된 열 제목이 있습니다. ' + header);
            formattedRow[header] = normalizeExcelValue(header, row[key]);
          });

          // 빈 행은 가져오기에서 빠지므로 SheetJS의 실제 행 번호로 표시 형식을 확인한다.
          const lamp = formattedRow['인등번호'];
          if (lampColumn !== undefined && typeof row.__rowNum__ === 'number' && typeof lamp === 'number') {
            const cell = sheet[XLSX.utils.encode_cell({ r: row.__rowNum__, c: lampColumn })];
            if (cell?.t === 'n' && cell.v === lamp && isPaddedLamp(lamp, cell.w)) {
              // 기존 발송 이력과 자동 문자 중복 방지 키는 원래 숫자를 사용한다.
              formattedRow.excelLampDisplay = cell.w;
            }
          }

          const phone = String(formattedRow['휴대폰'] || formattedRow['전화번호'] || formattedRow['연락처'] || '').trim();
          const name = String(formattedRow['동참자'] || formattedRow['대주'] || formattedRow['이름'] || formattedRow['성명'] || '').trim();

          return {
            ...formattedRow,
            name,
            phone,
            status: String(formattedRow['상태'] || '활동'),
          } as Member;
        });

        if (!parsed.some(row => row.name || row.phone || String(row['신도번호'] ?? '').trim() || String(row['인등번호'] ?? '').trim())) {
          throw new Error('이름, 연락처, 신도번호 또는 인등번호가 있는 회원 명단인지 확인해 주세요.');
        }
        resolve(parsed);
      } catch (error) {
        reject(error instanceof Error ? error : new Error('엑셀 파일을 처리하지 못했습니다.'));
      }
    };

    reader.onerror = () => reject(new Error('엑셀 파일을 읽는 중 오류가 발생했습니다.'));

    reader.readAsArrayBuffer(file);
  });
};

export const exportToExcel = (members: Member[]) => {
  if (members.length === 0) return;

  const exportData = members.map((member) => {
    const { name, phone, status, ...rest } = member;
    for (const key of ['index', 'source', 'sourceKey', 'mdbUpdatedAt', 'mdbDeleted', 'mdbReceiveMemberId',
      'mdbReceiveId', 'mdbMemberId', 'mdbLocId', 'mdbHasLampNumber']) delete rest[key];

    const row: Record<string, unknown> = {
      이름: name || member['동참자'] || member['대주'] || '',
      전화번호: phone || member['휴대폰'] || '',
      상태: status || member['상태'] || '',
      ...rest,
    };
    const lamp = member['인등번호'];
    if (isPaddedLamp(lamp, member.excelLampDisplay)) {
      row['인등번호'] = { t: 'n', v: lamp, z: '0'.repeat(member.excelLampDisplay.length) };
      delete row.excelLampDisplay;
    }
    // 구버전의 접수번호가 엑셀을 거친 뒤 실제 인등번호로 오인되지 않게 한다.
    if (member.source === 'mdb' && member.mdbHasLampNumber !== true &&
      String(lamp ?? '').trim() && !String(row['인등번호 확인 필요'] ?? '').trim()) {
      row['인등번호 확인 필요'] = 'MDB 원본 확인';
    }
    return row;
  });

  const worksheet = XLSX.utils.json_to_sheet(exportData);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, '회원목록');

  const today = formatDate(new Date());
  XLSX.writeFile(workbook, `신도인등_백업_${today}.xlsx`);
};
