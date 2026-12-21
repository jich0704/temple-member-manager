[연등 신청자 관리 시스템]

# 개발 스택

- Electron
- React
- TypeScript
- Vite (build)
- Tailwind CSS v4
- shadcn (ui)
- lucide-react
- react-window
- react-virtualized-auto-sizer
- xlsx

# 프로젝트 구조

src/
├─ components/
│ ├─ header.tsx
│ ├─ memberTable.tsx
│ └─ ui/ (shadcn 컴포넌트)
│
├─ hooks/
│ ├─ useMembers.ts
│ └─ useSms.ts
│ └─ useDebounce.ts
│
├─ service/
│ └─ excelService.ts
│
├─ types/
│ └─ member.ts
│
└─ App.tsx

# 실행방법

1.  루트경로 진입
2.  npm install
3.  npm run dev

## 사찰별 자료 분리 후 첫 실행

- 이전 버전의 명단에 사찰 구분값이 없으므로 로그인 후 표시되는 사찰명과 실제 자료의 소유 사찰을 대조합니다. 여러 사찰 자료가 섞였거나 소유 사찰이 불분명하면 **취소**합니다. 앱에서 혼합된 자료를 자동 분류하지 않습니다.
- **이 사찰에 복사**를 선택하고 한 번 더 확인하면 회원 DB, MDB 설정, 문자 설정과 이력을 복사합니다. 원본은 그대로 남습니다. **다른 사찰 자료입니다**를 선택하면 해당 사찰은 빈 저장소로 시작하고 이전 자료는 다른 사찰이 연결할 수 있도록 남겨 둡니다. 기존 저장소에 덮어쓰거나 합치지 않습니다.
- 복사 직후에는 자동 문자가 꺼집니다. 회원 명단, 수신 동의, 위치별 발송 설정, 문구와 발신번호를 확인한 후 필요한 경우 자동 발송 설정에서 다시 켭니다. 예약 시각이 지난 경우 당일 발송될 수 있습니다.
- 같은 PC에서 같은 사찰에 소속된 계정들은 자료를 공유합니다. 다른 PC로는 회원 명단이나 중복 발송 방지 기록이 동기화되지 않으므로 같은 명단의 자동 발송은 한 PC에서만 켜는 것이 좋습니다.
- 앱을 완전히 종료한 뒤 Electron의 `userData` 폴더 전체를 백업하면 이전 자료와 새 자료를 함께 보관할 수 있습니다. 새 자료는 `temples` 아래에 있으며, 처음 복사한 자료는 `temples/imported`에 있습니다. 각 폴더의 `owner` 파일도 함께 보관합니다. 이전 버전으로 돌아가면 복사 이후의 변경 사항은 그 버전에서 보이지 않습니다.
- 복사 오류가 발생하면 디스크 여유 공간과 파일 권한을 확인하고 이전 버전의 앱을 종료한 뒤 다시 시도합니다. 기존 DB나 설정 파일을 삭제하지 마세요.
- 이전 자료를 아직 어느 사찰에도 복사하지 않았고 현재 사찰에 회원을 저장한 적이 없으면 다음 로그인 때 선택을 바로잡을 수 있습니다. 이때 빈 저장소의 설정과 이력은 `temples/before-import-*`에 별도로 남습니다. 이미 복사를 완료한 자료는 자동으로 재배정하지 않습니다.

## 기존 사용자 업데이트 백업과 동참자 검사

- 이번 업데이트를 적용한 PC에서 사찰별 기존 저장소를 처음 열 때 한 번 실행합니다. 구버전 공용 자료라면 소유 사찰 확인 후 **이 사찰에 복사**를 선택한 시점에 백업합니다. 빈 저장소로 새로 시작한 사찰은 검사하지 않습니다.
- 사찰 데이터 폴더의 `update-backups/mdb-participant-v1`에 회원 DB, 기존 직전 명단과 명패 연결, 설정, 문자 이력, 중복 방지 기록, 소유자 정보 중 존재하는 자료를 보관합니다. SQLite 변경 기록은 백업 사본에 합칩니다. 무결성과 파일별 SHA-256을 확인하며 기존 백업을 덮어쓰지 않습니다. 설정에 인증 정보가 포함될 수 있으므로 백업 폴더도 원본과 같은 수준으로 보호하세요. 외부 MDB는 읽기 전용으로 대조하며 별도로 백업하지 않습니다.
- MDB 자동 감지가 꺼져 있어도 기존 MDB 신청이 있다면 저장된 원본에 한 번 연결합니다. 신청·접수·회원 ID를 대조하고, 개별 삭제가 표시된 신청은 동참자·위치·인등번호까지 확인합니다. 확인된 행은 회원 DB의 `corrected_participants_v1`에 원형대로 보관하고 현재 명단에서 제외합니다. 정정과 완료 기록은 한 번에 저장하며 **명단 복원**의 직전 명단은 그대로 둡니다.
- 백업 실패 시 자동 정정 전에 중단합니다. MDB를 읽을 수 없거나 신청이 누락·중복됐거나 전체가 삭제 대상으로 보이면 정정을 보류합니다. 검사 중과 보류 중에는 문자 발송과 일반 자동 동기화도 보류합니다. 원본을 확인한 후 **다시 검사**를 누르거나 다시 로그인합니다. **MDB 연동**에서 결과와 백업 위치를 확인할 수 있습니다. 파일을 바꾸는 수동 전체 동기화는 명단을 교체하므로 원본이 맞는지 먼저 확인하세요.
- 접수 또는 회원만 삭제된 신청이 남아 있거나 숫자 ID 이외의 대조 근거가 부족하면 자동 정정을 보류합니다. 보류 중에는 자동 문자를 끌 수 있습니다. 보류 중 명단을 교체하거나 초기화하면 기존 자동 발송도 꺼지므로 새 명단과 발송 설정을 확인해 주세요.
- 직전 명단을 복원할 때는 보관 당시의 검사 상태도 함께 복원합니다. 검사 도입 전에 보관한 MDB 명단은 미검증으로 처리합니다. 이 경우 복원 전에 업데이트 백업을 검증하며, 복원 후에는 **MDB 연동 → 원본 선택 → 전체 동기화**로 다시 연결해야 합니다. 저장된 연결이 없는 경우에는 **다시 검사**가 표시되지 않습니다.
- 직전 명단 복원은 이 업데이트 백업을 복구하는 기능과 별개입니다. 전체 복구가 필요하다면 앱 종료 후 현재 사찰 폴더를 별도로 보존하고, 동일한 소유자와 백업 파일의 무결성을 확인한 복사본에서 먼저 검증하세요. 이전 시점의 명단과 문자 기록으로 되돌리면 삭제된 신청이 다시 보이거나 발송 기록이 누락될 수 있습니다.

## 명단 교체와 발송 보류

- MDB 파일을 선택한 뒤 **전체 동기화**가 끝나야 원본 경로와 명단이 함께 바뀝니다. 엑셀은 첫 시트의 미리보기와 건수를 확인하고 교체합니다. 교체가 성공하면 MDB 연결이 해제됩니다.
- MDB 연결 확인과 동기화는 읽기 전용으로 진행합니다. 연결 확인의 회원 수는 `Member` 기준이고, 실제 명단은 `ReceiveMember` 신청을 기준으로 합니다. 회원이나 접수가 삭제되면 관련 신청을 제외하고, 개별 동참자에만 삭제 표시가 있으면 그 신청만 제외합니다. 이전 버전에서 이미 삭제된 신청이 남아 있다면 원본과 현재 명단을 먼저 확인하세요. 오래된 삭제 표시는 수정 시각 기준의 자동 감지 범위 밖이라 전체 동기화가 필요할 수 있습니다.
- 엑셀 교체 또는 수동 MDB 전체 동기화 직전의 명단 한 세대가 같은 사찰 `members.db`의 `previous_members`에 남습니다. 자동 증분 동기화나 개별 수정·삭제로는 보관본이 바뀌지 않습니다. 회원 한 명을 삭제한 직후의 상태나 특정 날짜로 되돌리는 기능은 아닙니다.
- 자동 감지를 켠 경우 로그인 후 신규·수정·납부 내역 확인이 끝날 때까지 발송을 보류합니다. 원본이 사라지거나 기존 납부 내역이 누락되거나 전체 회원이 삭제 대상으로 나오면 원본 상태를 확인하세요. MDB에서 삭제 표시 없이 행을 직접 지웠거나 같은 경로에 다른 파일을 덮어쓴 경우에는 원본을 확인한 뒤 전체 동기화가 필요합니다. 자동 감지를 끄면 현재 앱에 저장된 명단이 기준이 됩니다.
- 잘못된 날짜는 **날짜 확인**으로 표시하고 사용중·종료 집계 및 자동 발송에서 제외합니다. 같은 위치와 인등에 수신 대상이나 동의 여부가 충돌하면 문자 발송 이력에서 사유를 확인할 수 있습니다.
- 한 요청에 최대 1만 건씩 접수합니다. 자동 발송에서 개별 접수 실패가 확정된 경우 당일 15분 후 한 번 재시도합니다. 요청 자체가 거절되거나 결과가 불명확하면 자동 재전송하지 않습니다. 재발송 전 솔라피에서 접수 결과를 확인하세요.
- 기존 `sms-history.json`은 그대로 두고 이력을 `sms-history.db`로 한 번 옮깁니다. 화면의 이력 삭제는 새 DB에만 적용됩니다. 과거 이력에서 인등을 구분할 근거가 부족하면 해당 회원의 최근 발송일이 비어 보일 수 있습니다.

## 직전 명단 복원

1. **데이터 관리 → 명단 복원**에서 로그인한 사찰, 현재 명단과 직전 명단의 건수, 출처, 이름 예시, 보관 시각을 확인합니다. 이전 버전의 보관본은 시각이 표시되지 않을 수 있습니다.
2. **복원 전 확인**을 누른 뒤 원하는 명단이 맞으면 **복원 실행**을 누릅니다. 실행 전에 취소하면 자료를 변경하지 않습니다. 미리보기 후 명단이 바뀌면 다시 확인해야 합니다. 동기화나 문자 발송 중에는 복원을 시작할 수 없습니다.
3. 복원 후 **명단 복원**을 다시 열면 복원하기 전의 명단을 선택할 수 있습니다. 가장 최근 명단 하나만 보관하므로 다음 엑셀 교체나 MDB 전체 동기화 전에 되돌리세요. 복원할 때 현재 명단이 비어 있었다면 직전 명단을 그대로 보관합니다.
4. 복원 시 기존 MDB 연결은 해제하고 자동 문자는 끕니다. 원본 파일, 문자 문구, 발송 이력과 중복 방지 기록은 유지됩니다. 복원한 명단과 수신 동의를 확인한 뒤 필요한 기능을 다시 설정하세요. MDB 전체 동기화는 화면 명단을 다시 교체합니다.
5. 복원 완료 후 설정 처리 경고가 뜨면 디스크 공간과 권한을 확인하고 앱을 다시 열어 주세요. 설정 복구가 끝나기 전에는 발송을 보류합니다. 명단을 다시 복원하면 정상적으로 복원한 결과를 되돌릴 수 있습니다.

## 전자라벨 · 명패 연결

1. 신청자 행의 **명패 설정**에서 현장의 라벨 ID를 직접 입력하고, 미리보기의 법당·인등번호·동참자와 대조한 후 **연결 저장**을 누릅니다. 앞자리 0과 구분 기호를 유지하세요. 엑셀 숫자 7이 서식에 따라 007로 보이면 표와 명패에는 007을 표시하고, 기존 문자 발송 이력과 중복 방지에는 숫자 7을 사용합니다. 회원 엑셀 백업에는 숫자와 서식을 함께 보존합니다. 이미 가져온 자료에 빠진 자릿수는 추측하지 않습니다.
2. **설정 완료**를 누르면 연결을 변경하거나 확인을 거쳐 해제할 수 있습니다. 해제는 해당 자리의 연결만 제거합니다. **전자라벨 → 전체 명패 목록**에서 법당을 고르거나 동참자, 인등번호, 라벨 ID로 검색할 수 있습니다.
3. **확인 필요**가 보이면 원본을 확인하세요. 같은 법당의 같은 인등번호에 신청자가 여럿이거나 실제 인등번호를 판단할 수 없을 때는 연결을 막습니다. 구버전 MDB에서 확인하지 못한 번호는 엑셀 백업의 **인등번호 확인 필요** 열에도 표시합니다. 원본과 대조해 번호를 바로잡은 후 해당 표시를 지우세요. 명패에는 동참자 열만 사용합니다. 동참자가 바뀌면 이름을 대조하고 같은 ID를 다시 저장할 수 있습니다.
4. 연결은 첫 저장 시 현재 PC의 사찰별 `members.db`에 별도 `label_bindings` 표로 저장합니다. 신청자가 삭제되거나 명단이 교체·복원되어도 연결은 남습니다. 기존 회원 엑셀 백업과 직전 명단 복원 대상에는 라벨 연결이 포함되지 않습니다.
5. 현재는 현장 장비를 연결하지 않고 사용할 수 있는 기능만 제공합니다. **설정 완료**는 이 PC에 연결을 저장한 상태입니다. 업체 장비 조회와 실제 명패 전송은 비활성 상태입니다.

## 검증

- `npm test`는 임시 DB와 모의 문자 발송으로 동작합니다.
- `node_modules\.bin\electron.cmd tests/desktopSmoke.cjs`는 Windows에서 임시 프로필과 로컬 테스트 계정으로 자료 이전, 계정 전환, 명단 복원, 전자라벨 연결과 해제를 확인합니다.
- 배포 빌드에는 운영 Firebase 환경변수가 필요합니다. 로그인 시 Electron도 같은 프로젝트에서 계정의 사찰 소속을 확인합니다.

# exe 추출

1.  npm run dist
2.  setup 파일 실행 및 설치
3.  exe 실행

# 엑셀업로드 1000건 테스트 방법

1. 프로젝트 루트경로
2. node makeDummy.js 실행
3. 프로젝트내에 xlsx 파일생성

---

# 개발된 업무

# [ ~ 2.20]
- 엑셀업로드 기능
- 엑셀업로드 컬럼 동적 처리
- 컬럼 테이블 ROW에 선택적 표출 가능 (최소 3개)
- 컬럼 정렬처리(한글, 숫자 대응)
- 종료일에 따른 활성상태 색상표현
- 통합검색기능
- 회원통계 (활동/비활동 관련 통계VIEW) + 토글형식 ON/OFF 가능
- 업로드데이터 로컬PC 영구저장
- 목록 페이징처리
- 리스트에 표출된 회원 삭제 기능
- ROW마다 SMS발송버튼 추가(개별발송)

# [ ~ 3.12]
- 통계UI에 만료임박 통계 추가
- 만료임박 조건날짜 및 뱃지색상 커스텀 추가
- 사용PC 변경 혹은 데이터 CLEAR 대비해서 회원백업 기능 추가

# [ ~ 05.09]

## 1. MMS 이미지 전송 안정성 확보
- 기존 파일 경로 방식에서 벗어나, 앱 내부에서 이미지를 즉시 압축하고 포맷을 완벽한 `JPEG(300KB 이하)`로 강제 변환하여 솔라피 서버로 전송하도록 아키텍처 개편.
- MMS 발송 시 자동으로 메시지 내용이 제목으로 복사되어 두 번 전송되는 현상을 막기 위해, 제목을 투명 공백으로 고정 처리.

## 2. 문자 발송 내역(이력) 및 UI 고도화
- 이력 모달에서 차감된 잔액 및 건수가 `[object Object]`로 표시되던 오류 수정 및 천 단위 콤마 적용.
- MMS 발송 이력 모달에서 첨부 이미지 썸네일 직접 확인 가능 (Base64 로컬 저장).

## 3. 문자 연동 가이드 및 매크로 변수 동적 지원
- 엑셀 데이터 기반의 동적 치환 변수 뱃지 UI 추가 (일반 발송 및 자동 발송 모달 모두 적용).
- 초보자를 위한 솔라피 연동 가이드 창 제작 (가입 → 번호 등록 → API 키 생성 과정 상세 안내).

## 4. 엑셀 중복 판단 조건 강화
- `신도번호 + 대주 + 동참자` 세 가지 요소가 완벽히 일치해야만 중복으로 간주하도록 강화.

## 5. 자동 발송 스케줄러 기능
- 매일 지정된 시간에 "만료 1개월 전", "2주 전", "1주 전" 대상자에게 자동으로 안내 문자 발송 스케줄러 구현.
- 앱이 꺼져 있다가 켜지면 놓친 문자를 1회 한정 즉시 발송하는 보정 로직 적용.
- `auto-sms-log.json` 기록으로 동일 조건 중복 발송 완벽 차단.

---

# [ ~ 05.17]

## 1. 테이블 셀 마지막 문자발송 날짜 표기 추가

## 2. 카드섹션 위치별로 분리

## 3. 설정기능 제외 모두 밖으로
- 설정 내부에 있던 버튼을 모두 메인화면 헤더로 옮긴 뒤 박스별로 소제목 추가

## 4. MDB 파일 구조 분석 시작

---

# [ ~ 05.29]

## 1. MDB 실시간 연동 및 자동 동기화 스케줄러
- Access MDB 파일(`ReceiveMember`, `Receive`, `Member`, `FamilyInfo` 4개 테이블 JOIN)을 읽어 회원 데이터를 SQLite로 동기화하는 백엔드 서비스 구현 (`mdbService.cjs`)
- 신규 감지: `ReceiveMemberID > lastSyncedId` 기준으로 신규 추가된 회원 자동 감지
- 수정 감지: `Updatedt >= lastCheckedAt` 기준으로 기존 회원 정보 변경 자동 감지 (납부월 변경 등)
- 실시간 스케줄러 설정 모달: 감지 주기(초), 수정 보정 주기(초), 자동 동기화 ON/OFF 설정 가능
- 모달 헤더 옆 ⓘ 버튼으로 각 설정 항목 안내 팝업 제공

## 2. MDB 동기화 이력 모달 (`mdbSyncLogsModal.tsx`)
- 최근 30일 동기화 이력을 SQLite(`mdb_sync_logs`)에 저장하고 조회
- **전체 / 신규 / 수정 / 삭제** 탭으로 유형별 필터링 (백엔드 WHERE 쿼리 적용)
- 각 이력 행은 기본 한 줄 요약(토글), 클릭 시 상세 펼침
  - 신규: 테이블에서 표시되는 주요 컬럼만 표시 (이름, 휴대폰, 위치명 등)
  - 수정: 변경 전 → 변경 후 화살표 형식으로 모든 변경 필드 표시
- 페이지당 20건 숫자 버튼 페이지네이션
- 시간 표기 로컬 시간 기준 정상화 (`ko-KR` 포맷)
- `mdbUpdatedAt` 같은 ISO 날짜 문자열 자동 포맷 변환
- 모달 열 때마다 탭 초기값 "전체"로 리셋
- 신도번호 앞의 `mdb:receive-member:` 접두사 제거 후 숫자만 표시

## 3. 테이블 로딩 UX 개선
- 카드 선택, 검색, 페이지 변경, 페이지당 항목 수 변경 시 중앙 로딩 오버레이(스피너) 표시
- 페이지/항목 수 변경 시 스크롤 위치 자동 초기화 (테이블 상단으로 이동)
- `isLoading` 초기값 `true`로 설정 → 마운트 직후 "데이터 없음" 깜빡임 방지

## 4. 초기 로딩 이중 실행 버그 수정
- `smsLatestDates`, `settings`를 `useRef`로 관리하여 `reloadMembers` 불필요한 재생성 방지
- `isInitialized` ref 가드: 초기화 완료 전 `useEffect` 실행 차단
- `suppressEffect` ref: 초기화 직후 `useEffect` 이중 실행 억제
- `setTimeout(0)` 활용으로 React 위치 자동 선택 처리 후 1회만 데이터 로드
- `locationInitialized` ref: 초기 위치 자동 설정이 카드 클릭 시 재발동되지 않도록 방지

## 5. 위치 카드 뱃지 UI 개선
- 선택된 카드 / 미선택 카드 모두 동일한 뱃지 색상 유지
  - 총인원(회색), 사용중(초록), 1달전(황색), 2주전(주황), 만료(빨강)
- 현재 선택된 필터 뱃지에만 `ring-2` 테두리 강조 표시

## 6. 문자 자동 발송 - 위치별 발송 설정
- 자동 발송 설정 모달에 **발송 설정 / 위치별 설정** 탭 분리
- 위치별 설정 탭에서 각 위치명별로 발송 포함/미발송 개별 토글 설정 가능
- 기본값: **미발송** (명시적으로 ON한 위치만 발송 대상)
- 백엔드(`autoSmsService.cjs`)에서도 `locationEnabled` 설정값을 읽어 실제 발송 시 위치 필터링 반영
- 모달 열 때 전체 회원 `loadMembers()` 호출 제거 → 설정값만 로드하여 즉각 반응

## 7. 모달 UX 통일 및 안정화
- MDB 연동 모달, 스케줄러 설정 모달: `rounded-2xl` + `overflow-hidden` 적용으로 다른 모달과 테두리 스타일 통일
- MDB 스케줄러 모달의 ⓘ 팝업: `fixed` 포지셔닝으로 변경하여 `overflow-hidden`에 의한 잘림 방지
- `ErrorBoundary` 추가(`main.tsx`): React 런타임 오류 발생 시 흰 화면 대신 오류 메시지 화면에 표시

---

# [ ~ 10.18]

## 1. 위치 카드 디자인 및 접기/펼치기 높이 동적 개선
- 선택된 위치 카드의 배경을 어두운 차콜 톤에서 밝은 블루 포인트 톤(`bg-blue-50/90`, `border-blue-500`)으로 개선
- `ResizeObserver`로 첫 줄 카드의 실제 높이를 측정하여, 메뉴 폰트 크기 변경 시에도 접힌 상태에서 1줄 카드가 잘리지 않고 카드 높이에 맞게 표시되도록 수정

## 2. 문자 발송(수동/자동) 안정성 및 날짜 파싱 보완
- MDB 연동 회원의 전화번호(`phone`, `휴대폰`, `전화번호`, `연락처`) 및 이름(`동참자`, `대주`, `이름`) 필드를 모두 인식하도록 수정 및 발송 실패 이력 기록 추가
- 자동 문자 발송(`autoSmsService.cjs`) 시 전체 회원 로딩 대신 만료 임박 대상자만 SQLite에서 조회하도록 개선하고, `YYYY-MM` / `YYYY.MM` 포맷 및 월말 기준 남은 일수 계산 반영

## 3. 이력 모달(문자 발송 이력 / MDB 동기화 이력) 페이징 및 UI 통일
- 문자 발송 이력 모달(`smsHistoryModal.tsx`): **전체 / 성공 / 실패** 탭 필터, 페이지당 10건 페이지네이션, 클릭 시 상세(전문/MMS 이미지/오류 원인/수신자 명단) 펼침 UI 적용
- MDB 동기화 이력 모달(`mdbSyncLogsModal.tsx`): 첫 페이지/마지막 페이지 이동이 가능한 페이지네이션 UI로 통일

## 4. 리스트 정렬, 검색 페이징 및 MDB 데이터 초기화 버그 수정
- 기본 정렬 기준을 `신도번호`로 통일하고 숫자 크기순 정렬(`CAST AS INTEGER`) 및 헤더 정렬 방향 아이콘(`↑`/`↓`) 표시 적용
- 검색어 입력 후 페이지 이동 시 검색어가 초기화되던 버그 수정
- MDB 데이터 초기화(`clear-mdb-data`) 시 SQLite 즉시 삭제(`clearMdbMembers`) 및 프론트엔드 위치 카드 통계·회원 목록 즉시 갱신 처리

## 5. 사찰 계정 로그인 화면 및 Firebase 클라우드 동기화 아키텍처 구축
- **로그인 화면(`LoginPage.tsx`)**: Firebase Auth 사찰 아이디/비밀번호 로그인, 실제 Firebase 세션 기반 자동 로그인, 헤더 계정 표시 및 로그아웃 기능 추가 (로컬 테스트 로그인은 개발 서버에서 명시적으로 활성화한 경우에만 허용)
- **하이브리드 데이터 구조(`firebaseSyncService.ts`)**:
  - 48만 건의 대용량 MDB 원본 회원 데이터는 로컬 SQLite(`members.db`)에서 고속 처리
  - Firestore(`temples/{uid}`)에는 관리자 승인 사찰 계정 정보(`isActive`), 현재 설치된 앱 버전(`appVersion`), 실시간 요약 통계(`locationStats`), 솔라피 잔액(`solapiBalance`), MDB 동기화 상태(`mdbStatus`), 환경설정(`config/settings`), 문자 발송 이력용 경로(`sms_history`), 통합 오류 이력(`error_logs`)만 경량 동기화

## 6. 원격 자동 업데이트(`electron-updater`) 및 앱 버전 표기 적용
- 로그인 화면 우측 상단 및 메인 대시보드 우측 상단 헤더에 현재 앱 버전(`v1.0.0`) 표기 추가
- `electron-updater` 및 GitHub Releases(`jich0704/temple-member-manager`) 연동으로 사찰 PC에서 앱 실행 시 새 버전을 자동 감지·다운로드 후 재시작 안내 팝업 제공

---

## Dropbox에서 자동 업데이트 배포하기

Windows PC에서 배포판을 빌드하고 Dropbox에 파일을 올리면 됩니다. 설치된 앱은 Dropbox에서 새 버전을 확인하고, 설치 파일을 백그라운드에서 내려받아 SHA-512를 검증합니다. 사용자가 지금 재시작하거나 앱을 종료할 때 설치합니다.

### 최초 설정

빌드 PC의 프로젝트 폴더에 기존 Firebase 설정을 담은 `.env`를 준비합니다. 아래 Firebase 운영 인증 및 배포 가이드에서 설정 항목을 확인할 수 있습니다.

1. Dropbox에 `dropbox-latest.json` 파일을 만들고 다운로드 가능한 **보기용 파일 공유 링크**를 복사합니다. 첫 배포 전에 파일을 아래 절차로 생성한 정상적인 업데이트 정보로 채웁니다.
2. Windows PowerShell에서 공유 링크를 설정하고 로컬 빌드를 실행합니다. 설치 파일은 `release/dropbox/`에 생성됩니다.

   ```powershell
   $env:DROPBOX_UPDATE_MANIFEST_URL = '<dropbox-latest.json 공유 링크>'
   npm run dist:dropbox
   ```

3. 아래 배포 절차에 따라 첫 설치 파일과 업데이트 정보를 Dropbox에 올립니다. 각 PC에서 첫 설치 파일을 한 번 직접 실행하면 이후 버전부터 앱이 Dropbox를 통해 자동 업데이트합니다.

### 새 버전 배포

1. 새 버전이라면 `npm version patch --no-git-tag-version`으로 버전을 올린 뒤 `npm run dist:dropbox`를 실행합니다. 새 PowerShell 세션에서는 최초 설정과 같은 공유 링크를 지정합니다.
2. 설치 파일을 Dropbox에 올리고 다운로드 가능한 보기용 파일 공유 링크를 복사합니다.
3. 설치 파일을 사용해 업데이트 정보를 생성합니다.

   ```powershell
   npm run dropbox:manifest -- "release/dropbox/연등관리시스템 Setup 1.0.2.exe" "<설치 파일의 Dropbox 공유 링크>"
   ```

4. 생성된 `release/dropbox/dropbox-latest.json`을 기존 Dropbox 파일에 덮어씁니다. 기존 공유 링크가 새 내용을 내려주는지 로그아웃 상태에서 확인합니다. 이 파일과 설치 파일의 편집 권한은 배포 담당자에게만 부여합니다.

Dropbox용 설치 파일과 업데이트 정보는 배포 담당자가 업로드합니다. Windows PC에서 이전 버전을 실행해 다운로드 안내를 확인하고, 재시작 후 표시 버전이 올라갔는지 확인합니다.

---

# 원격 자동 업데이트 (Auto-Update) 배포 및 테스트 가이드

사찰 PC에 매번 `.exe` 파일을 직접 전달하지 않아도, 개발자가 **GitHub Releases**에 새 버전만 올리면 사찰 PC가 앱을 켤 때 자동으로 새 버전을 감지하여 업데이트합니다.

## 1. 동작 원리
1. `package.json`의 `"build.publish"` 설정이 본인의 GitHub 저장소(`jich0704/temple-member-manager`)를 바라보도록 세팅되어 있습니다.
2. 빌드(`npm run dist`)가 실행되면 `release/` 폴더 안에 아래 3가지 핵심 파일이 생성됩니다:
   - `연등관리시스템 Setup X.X.X.exe` (설치 파일)
   - `연등관리시스템 Setup X.X.X.exe.blockmap` (변경된 부분만 빠르게 다운로드하기 위한 블록맵 파일)
   - `latest.yml` (**가장 중요**: 최신 버전 번호와 파일 해시 정보가 적힌 메타데이터 파일)
3. 사찰 PC에서 앱을 실행하면 3초 뒤 자동으로 GitHub Releases의 `latest.yml`을 확인합니다.
4. 내 PC의 버전(예: `1.0.1`)보다 GitHub의 버전(예: `1.0.2`)이 높으면 백그라운드에서 조용히 다운로드한 뒤, **"새로운 버전(v1.0.2)이 다운로드되었습니다. 지금 재시작하여 업데이트를 적용하시겠습니까?"** 알림창을 띄웁니다. (기존 SQLite 회원 DB와 설정값은 그대로 유지됩니다.)

---

## 2. 새 버전 배포 방법 (Git 푸시와 동시에 버전 업 + 자동 배포)

Dropbox 운영 배포는 [고객사별 Firebase 규칙 및 앱 배포](docs/SITE_RELEASE.md) 참고. 아래 GitHub Releases 태그 배포와 별도 경로이며, 고객사별 자동 원복은 production 워크플로에서 실행됩니다.

`.github/workflows/release.yml` (GitHub Actions)과 `package.json`의 `release` 스크립트가 세팅되어 있어, **명령어 한 줄**로 버전 증가부터 Git 푸시, `.exe` 빌드 및 GitHub Releases 등록까지 자동으로 처리할 수 있습니다.

### 방법 A (추천): 명령어 한 줄로 버전 업 + Git 푸시 + 자동 빌드 배포 (`npm run release`)
1. 수정한 코드들을 평소처럼 커밋합니다:
   ```bash
   git add .
   git commit -m "기능 수정 내역"
   ```
2. 아래 명령어 중 하나를 실행합니다:
   - **패치 버전 업 (`1.0.0` → `1.0.1`)**:
     ```bash
     npm run release
     ```
   - **마이너 버전 업 (`1.0.1` → `1.1.0`)**:
     ```bash
     npm run release:minor
     ```
   - **메이저 버전 업 (`1.1.0` → `2.0.0`)**:
     ```bash
     npm run release:major
     ```
3. **자동으로 일어나는 일**:
   - `package.json`의 `"version"`이 자동으로 올라가고(`1.0.1` → `1.0.2`), 버전 커밋과 Git 태그(`v1.0.2`)가 생성된 뒤 GitHub로 코드와 태그가 함께 Push됩니다.
   - GitHub의 **Actions** 탭에서 자동으로 Windows 빌드가 시작되며(약 2~3분 소요), 완료되면 **GitHub Releases**에 `.exe`, `.blockmap`, `latest.yml`이 올라갑니다.
   - *(참고: GitHub Actions가 만든 릴리즈가 Draft(임시저장) 상태로 올라간 경우, GitHub Releases 페이지에서 **[Publish release]** 버튼만 한 번 눌러주면 즉시 모든 사찰 PC에 배포됩니다.)*

### 방법 B: 내 PC에서 직접 빌드해서 GitHub 웹페이지에 올리기
1. `package.json`의 `"version"` 값을 `"1.0.2"`로 수정한 뒤 터미널에서 `npm run dist`를 실행합니다.
2. GitHub 저장소(`https://github.com/jich0704/temple-member-manager/releases`)에서 **[Draft a new release]** 클릭 → 태그 `v1.0.2` 입력
3. 프로젝트 `release/` 폴더 안에 생성된 3개 파일(`연등관리시스템 Setup 1.0.2.exe`, `연등관리시스템 Setup 1.0.2.exe.blockmap`, `latest.yml`)을 드래그해서 올리고 **[Publish release]**를 클릭합니다.

> **주의**: GitHub 저장소가 `Private`(비공개)이면 사찰 PC에서 토큰 없이 다운로드할 수 없으므로, 저장소는 `Public`으로 두어야 합니다.

---

## 3. 자동 업데이트 직접 테스트해보는 방법 (`1.0.1` → `1.0.2`)

내 PC 한 대에서도 실제로 자동 업데이트가 작동하는지 바로 테스트해볼 수 있습니다.

1. **`1.0.1` 버전 설치하기**
   - `package.json`의 `"version"`을 `"1.0.1"`로 맞춘 뒤 `npm run dist`를 실행합니다.
   - 생성된 `release/연등관리시스템 Setup 1.0.1.exe`를 실행하여 내 PC에 설치합니다.
   - 설치된 앱이 켜지면 로그인 화면과 상단 헤더에 **`v1.0.1`**로 표시되는지 확인하고 앱을 종료합니다.
2. **`1.0.2` 버전 자동 배포하기**
   - 터미널에서 아래 명령어를 실행합니다:
     ```bash
     npm run release
     ```
   - 자동으로 버전이 `1.0.2`로 바뀌고 GitHub로 푸시됩니다.
   - GitHub 저장소의 **Actions** 탭에서 빌드가 완료된 후, **Releases** 탭에 `v1.0.2` 릴리즈가 게시(Published)되었는지 확인합니다. (Draft 상태라면 **[Publish release]** 클릭)
3. **자동 업데이트 확인**
   - 바탕화면(또는 시작 메뉴)에 설치되어 있던 **`1.0.1` 버전 앱(`연등관리시스템`)**을 실행합니다.
   - 실행 후 약 5~15초 뒤(백그라운드 다운로드 완료 직후) **"업데이트 준비 완료 - 새로운 버전(v1.0.2)이 다운로드되었습니다. 지금 재시작하여 업데이트를 적용하시겠습니까?"** 창이 자동으로 뜹니다.
   - **[지금 재시작]**을 누르면 앱이 자동으로 재설치 후 다시 켜지며, 상단 버전 표기가 **`v1.0.2`**로 바뀐 것을 확인할 수 있습니다.

---


# Firebase 운영 인증 및 배포 가이드

운영 로그인은 **Firebase Authentication 사용자**와 **Firestore의
`temples/{uid}` 승인 프로필**이 모두 있어야 가능합니다. Firebase Auth 사용자만
만들어서는 앱에 접근할 수 없습니다. 운영 빌드에 Firebase 설정이 없으면 로그인 화면을
우회하지 않고 설정 오류를 표시합니다.

마스터 관리자는 사찰을 등록하고 각 사찰에 로그인 계정을 추가하거나 삭제할 수 있습니다.
사찰을 삭제하려면 먼저 소속 계정을 삭제하세요. 계정 삭제는 Firebase Auth 로그인 권한을
제거하며 기존 Firestore 운영 이력은 보존합니다.

같은 사찰의 계정은 솔라피 인증 정보, 발신번호, 잔액을 공유합니다. 기존 Firebase에
저장된 솔라피 설정은 처음 로그인하거나 해당 사찰에 계정을 추가할 때 이어받습니다.
PC에만 저장된 솔라피 설정은 로그인 후 사찰 문자 서비스 연동에서 한 번 저장해야 합니다.
자동 문자는 앱에 로그인한 사찰의 솔라피 설정으로 발송됩니다.
기존 사찰은 이름이 같아도 개별 항목으로 유지됩니다.

기본 구성은 Firebase Authentication과 Firestore를 사용하는 Spark 방식입니다.
새 프로젝트는 Spark용 규칙을 먼저 적용한 뒤 데스크톱 앱을 배포합니다.
기존 Functions 방식은 `VITE_SPARK_ACCOUNTS=false`와 `firebase.legacy.json`을 함께 사용합니다.

## 1. Firebase 콘솔 최초 설정

1. [Firebase 콘솔](https://console.firebase.google.com/)에서 프로젝트를 만들고,
   **Authentication > Sign-in method**에서 **이메일/비밀번호**를 사용 설정합니다.
   일반 사찰은 앱에서 회원가입을 할 수 없습니다. `masterAdmin` 권한의 마스터 계정만 전용 관리 화면에서 사찰 계정을 생성합니다.
2. **Firestore Database**를 `asia-northeast3`(서울) 등 운영 지역으로 생성합니다.
3. **프로젝트 설정 > 내 앱 > 웹 앱**에서 설정 값을 확인하고, 프로젝트 루트의
   `.env.example`을 `.env`로 복사해 모든 `VITE_FIREBASE_*` 값을 입력합니다.
4. Firebase 없이 UI를 점검하는 개발 상황에서만 `.env`에
   `VITE_ENABLE_LOCAL_AUTH_BYPASS=true`를 추가합니다. 이 우회는 `npm run dev`에서만
   동작하며, `npm run build`로 만든 운영 앱에서는 항상 차단됩니다.

## 2. Firestore 보안 규칙 배포

기본 [firebase.json](firebase.json)과 설치용 [firebase.spark.json](firebase.spark.json)은
모두 [firestore.spark.rules](firestore.spark.rules)을 사용합니다. 기존의 모든 하위 경로 쓰기를 허용하는 단순 규칙을 사용하면
안 됩니다.

```bash
npx firebase-tools login
npx firebase-tools use --add
npm run firebase:deploy-rules
```

일반 계정은 본인 프로필과 소속 사찰의 허용된 데이터에 접근할 수 있고, `loginId`,
`templeName`, `isActive` 같은 승인 필드는 앱에서 변경하지 못하게 막습니다. 계정이
비활성화되면 남아 있는 인증 토큰으로도 하위 운영 데이터에 접근할 수 없습니다.

## 3. 사찰 계정 생성·승인·비활성화

사찰 계정은 Firebase 콘솔에서 개별 생성하지 말고, 저장소의 관리자 도구를 사용합니다.
이 도구는 Firebase Auth 사용자와 Firestore 승인 프로필을 한 번에 처리합니다.

1. Google Cloud Console에서 해당 Firebase 프로젝트의 서비스 계정 JSON 키를 만들고,
   관리자 PC의 안전한 경로에만 보관합니다. Git에 올리면 안 됩니다.
2. 서비스 계정 경로를 설정합니다.

```bash
# macOS / Linux
export GOOGLE_APPLICATION_CREDENTIALS="/absolute/path/service-account.json"

# Windows PowerShell
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\secure\service-account.json"
```

3. 프로젝트 의존성을 설치한 뒤 아래 명령으로 계정을 관리합니다. 로그인 아이디
   `jogyesa`는 Firebase 이메일 `jogyesa@temple-manager.app`으로 생성됩니다.

```bash
npm install

# 새 사찰 계정 생성 및 승인
npm run firebase:manage-temple -- --login-id jogyesa --temple-name "조계사" --password "초기-안전-비밀번호"

# 계정 비활성화 또는 재활성화
npm run firebase:manage-temple -- --login-id jogyesa --active false
npm run firebase:manage-temple -- --login-id jogyesa --active true

# 비밀번호 재설정
npm run firebase:manage-temple -- --login-id jogyesa --password "새-안전-비밀번호" --reset-password
```

상세 절차는 [Firebase 운영 배포 문서](docs/firebase-deployment.md)를 참고합니다.
처음 Firebase를 실제 연결하거나 운영 설치본을 검증할 때는
[Firebase 인증 연동: 남은 작업 실행 가이드](docs/firebase-remaining-work.md)를 순서대로 진행하세요.

마스터 관리자 계정 생성과 Cloud Function 배포 절차도 위 Firebase 운영 배포 문서에 포함되어 있습니다.

## 4. Firestore 저장 구조와 권한

- **`temples/{uid}`**: 관리자만 생성·승인 상태를 수정합니다.
  - 관리자 전용: `loginId`, `templeName`, `isActive`, `createdAt`, `updatedAt`
  - 앱 기록용: `lastLoginAt`, `lastActiveAt`, `appVersion`, `solapiBalance`,
    `mdbStatus`, `locationStats`
- **`temples/{uid}/config/settings`**: 사찰별 환경설정 백업입니다. 솔라피 API Secret을
  포함할 수 있으므로 서비스 계정과 사찰 계정을 엄격히 관리해야 합니다.
- **`temples/{uid}/sms_history/{id}`**: 문자 발송 이력용 경로입니다.
- **`temples/{uid}/error_logs/{id}`**: 오류 이력용 경로입니다. 앱에서는 추가만 가능하며
  수정·삭제는 막습니다.

## 5. 운영 배포 전 확인

```bash
npm install
npm run build
```

활성 사찰 계정은 로그인되고, 비활성 계정은 거부되는지 확인합니다. Firebase 환경변수가
없는 운영 빌드에서는 설정 오류 화면이 표시되어야 합니다. 개발 로컬 우회와 운영 배포판을
혼용하지 마세요.

---

# [ ~ 12.01]

## 1. 마스터 관리자 사찰 계정 목록 조회 및 활성/비활성 관리
- **Cloud Functions 추가 및 런타임 업그레이드** (`functions/index.js`, `functions/package.json`):
  - `listTempleAccounts`: 마스터 관리자(`masterAdmin: true`) 권한 검증 후 등록된 사찰 계정 목록(사찰명, 아이디, 활성 상태, 생성일, 최근 접속일) 반환
  - `setTempleAccountActive`: 사찰 계정의 Firebase Auth `disabled` 상태와 Firestore `temples/{uid}.isActive` 상태를 동시에 전환 (비활성화 시 리프레시 토큰 즉시 무효화)
  - Cloud Functions 런타임을 Node.js 20 → **Node.js 22**로 업그레이드
- **마스터 관리자 화면 기능 확장** (`src/components/MasterAdminPage.tsx`, `src/service/firebaseSyncService.ts`):
  - 전체/활성/비활성 사찰 요약 통계 및 등록된 사찰 계정 목록 테이블 추가
  - 목록에서 사찰별 사용 권한을 즉시 켜고 끌 수 있는 ON/OFF 토글 스위치 및 새로고침 기능 추가

## 2. Firebase 원클릭 운영 셋업 스크립트 추가 (`npm run firebase:setup`)
- `scripts/setup-firebase.mjs` 추가: 새 운영 Firebase 프로젝트 연동 시 아래 절차를 명령어 한 줄로 대화형 자동 처리
  1. Firebase CLI 로그인 및 프로젝트 웹 앱 SDK 설정 조회 → `.env` 자동 생성
  2. Firestore 보안 규칙(`firestore.rules`) 및 Cloud Functions 일괄 배포
  3. 서비스 계정 JSON 키를 이용한 운영 마스터 계정 자동 생성
  4. 선택 시 즉시 `npm run dist`로 Windows 운영 설치본(`.exe`) 빌드

## 3. Git 무시 규칙 정리
- `.gitignore`의 `/node_modules`를 `node_modules/`로 변경하여 `functions/node_modules` 등 하위 폴더 의존성이 Git 변경 목록에 포함되지 않도록 수정

---

# 주요사항 체크리스트
- MDB 연동 시 신규 감지 테스트: `ReceiveMember` 테이블에 신규 행 INSERT 후 감지 주기 이후 이력 확인
- MDB 연동 시 수정 감지 테스트: `Member` 테이블 `UpdateDt = Now()` UPDATE 후 수정 보정 주기 이후 이력 확인

---

# 프로젝트 코드 구조

## 1. 백엔드 (`electron/`)
- **`main.cjs`**: 앱 진입점. 창 생성 및 서비스 모듈 조립
- **`preload.cjs`**: 프론트-백엔드 IPC 브릿지
- **`services/memberRepository.cjs`**: SQLite DB 접근 레이어. 회원 페이징 조회, 위치 통계, 동기화 이력 CRUD
- **`services/memberService.cjs`**: 엑셀 업로드 시 중복 검사 및 회원 데이터 저장/삭제
- **`services/smsService.cjs`**: 솔라피(SOLAPI) 문자 발송 및 이력 저장
- **`services/autoSmsService.cjs`**: 1분 주기 시간 감시 스케줄러. 위치별 발송 설정 반영
- **`services/mdbService.cjs`**: Access MDB 파일 폴링으로 신규/수정/삭제 감지 후 SQLite 동기화

## 2. 프론트엔드 (`src/`)
- **`main.tsx`**: 앱 진입점. 로그인 세션 게이트(`AppRoot`) 및 전역 런타임 에러 바운더리(`ErrorBoundary`)
- **`Dashboard.tsx`**: 메인 화면. 회원 테이블, 위치별 카드, 검색, 페이지네이션, 클라우드 요약 동기화
- **`components/LoginPage.tsx`**: 사찰 계정 로그인 화면 (Firebase Auth, 개발 전용 로컬 우회 모드)
- **`service/firebaseConfig.ts`**: Firebase SDK 초기화, 환경변수(`.env`) 검증, 로그인 유지 범위 설정
- **`service/firebaseSyncService.ts`**: Firebase 실제 세션·사찰 승인 상태 인증, 설정 백업, 요약 통계 동기화, 통합 오류 이력(`error_logs`) 기록 서비스
- **`hooks/useMembers.ts`**: 회원 데이터 페이징 로드, 필터/정렬/검색, 로딩 상태, 초기화 로직
- **`components/header.tsx`**: 헤더. 각종 모달 진입점 버튼, 로그인 계정 표시 및 로그아웃
- **`components/memberTable.tsx`**: 회원 테이블. 로딩 오버레이, 스크롤 초기화
- **`components/ui/`**:
  - `mdbSyncModal.tsx`: MDB 연동 설정 + 실시간 스케줄러 설정
  - `mdbSyncLogsModal.tsx`: 동기화 이력 조회 (탭 필터, 토글 상세, 페이지네이션)
  - `autoSmsSettingsModal.tsx`: 자동 발송 설정 (발송 설정 탭 + 위치별 설정 탭)
  - `smsSendModal.tsx` / `smsHistoryModal.tsx`: 문자 발송 / 이력 확인
  - `solapiSetupModal.tsx`: 솔라피 API 연동 가이드
  - `excel-upload-dialog.tsx`: 엑셀 업로드 유효성 검증
- **`utils/macroUtils.ts`**: `{대주}` 등 치환 변수 동적 추출 유틸

## 확인필요사항 ##
- 명단초기화 로직 확인 필요 => 초기화해도 화면상 달라지는점 없음 (10.18 로컬 DB 및 화면 즉시 갱신 완료 / 원본 MDB 파일 영향 없음)
  - 이 프로그램의 리스트 초기화기능 필요여부 논의 필요
- 카드접기/펼치기로 변경되는 카드부분 높이값 펼치기시 카드 높이 기준으로 키우기 (10.18 반영 완료)
- 카드가 2개 이상일떄 전체의 카운팅이 필요할지 논의 필요

