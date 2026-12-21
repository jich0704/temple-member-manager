# 고객사별 Firebase 규칙 및 앱 배포

## 최초 등록

- 기본 시험 프로젝트는 `temple-member-manager`. 기존 GitHub Actions의 `VITE_FIREBASE_*` 6개 Secret과 Dropbox 설정 유지.
- 추가 고객사는 `FIREBASE_SITES_JSON` Secret의 배열에 Firebase 웹 앱 설정(apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId)을 등록. 프로젝트 ID 중복 금지.
- 각 프로젝트는 기본 Firestore 데이터베이스와 기존 규칙이 있어야 함. 이메일/비밀번호 로그인과 최초 관리자 설정은 별도 진행. 기존 규칙 조회가 안 되면 해당 현장 배포 중단.
- 기본 프로젝트를 포함해 프로젝트별로 전용 Google 서비스 계정과 [GitHub OIDC 인증](https://github.com/google-github-actions/auth)을 준비. Firebase Rules API, IAM Service Account Credentials API 사용 가능 여부 확인. 신뢰 조건을 해당 저장소와 `refs/heads/production`으로 한정하고 배포 브랜치의 워크플로 변경 권한을 제한. 해당 GitHub 주체에 한해 서비스 계정의 `roles/iam.workloadIdentityUser` 허용.
- 프로젝트별 배포 계정에는 [Firebase Rules 권한](https://cloud.google.com/iam/docs/roles-permissions/firebaserules) 중 `firebaserules.releases.get`, `firebaserules.releases.update`, `firebaserules.rulesets.get`, `firebaserules.rulesets.create`, `firebaserules.rulesets.test` 부여. 앱에는 배포용 키를 넣지 않음.
- GitHub 저장소의 Settings → Secrets and variables → Actions → **Variables**에 `FIREBASE_RULES_WIF_JSON` 등록. 아래 숫자와 계정명은 예시. provider에는 해당 Workload Identity Pool이 속한 프로젝트 번호를 사용. email은 배포 대상 프로젝트 소속이어야 함.

```json
{
  "temple-member-manager": {
    "provider": "projects/111111111111/locations/global/workloadIdentityPools/github/providers/actions",
    "email": "rules-release@temple-member-manager.iam.gserviceaccount.com"
  },
  "customer-a": {
    "provider": "projects/222222222222/locations/global/workloadIdentityPools/github/providers/actions",
    "email": "rules-release@customer-a.iam.gserviceaccount.com"
  }
}
```

## 배포 및 확인

1. production 푸시 시 전체 프로젝트가 대상. GitHub Actions 수동 실행에서는 production 브랜치에서 프로젝트 ID와 운영체제를 지정할 수 있음.
2. 고객사별로 Windows와 macOS 설치 파일 준비. Dropbox에 실행 번호가 붙은 별도 파일로 올라가며, 이 단계에서는 기존 자동 업데이트 목록을 유지. 링크를 가진 사람은 준비 중인 파일에 접근 가능.
3. 지정한 운영체제의 준비가 모두 끝나면 공개 링크 응답, 설치 정보 해시, 프로젝트, 버전, 기존 Dropbox 리비전을 확인. 전체 설치 파일을 다시 받는 검사는 포함하지 않음.
4. 현행 Firestore 규칙 원문과 규칙 세트 ID 백업. `firebase.spark.json`에 지정된 규칙 컴파일 후 적용 및 원문 재조회. 동일한 규칙이면 교체 생략. Cloud Functions, Auth 계정, 회원 DB 변경 없음.
5. 두 운영체제의 업데이트 목록을 한 번에 반영. 공개 정보와 Firebase 규칙 재확인 후 구버전 정리. 구버전 정리만 실패한 경우 경고로 기록.
6. `npm run deploy:prod`는 로컬에서 Firebase를 먼저 변경하지 않음. 성공 여부는 Actions의 고객사별 publish 결과로 확인. `deploy:prod:app-only`는 버전 커밋 제목 끝에 `[app-only]`를 추가하며, 기존 규칙이 일치할 때만 앱을 공개. 로컬 `dropbox:release`는 이 자동 원복 절차를 거치지 않음.

## 실패 확인

- 준비 중 실패하면 해당 고객사의 기존 규칙과 업데이트 목록 유지. 기본 시험 프로젝트의 설정 누락도 해당 프로젝트만 중단. 전체 현장 목록 JSON 파싱 오류나 공통 Dropbox 설정 누락은 전체 사전 점검에서 중단.
- 공개 후에는 공유 링크와 Dropbox에 저장된 실제 목록을 모두 대조. 실패 시 Dropbox 목록과 Firebase 규칙을 병렬로 복구하고 잠시 후 다시 확인. 작업 중 외부에서 다른 값으로 바꾼 경우 덮어쓰지 않고 오류 표시.
- 활성 규칙 변경 전 [GitHub Actions 아티팩트](https://docs.github.com/en/actions/how-tos/writing-workflows/choosing-what-your-workflow-does/storing-and-sharing-data-from-a-workflow)에 복구용 식별값과 해시를 7일 보관. 규칙 원문·토큰·설치 파일 링크는 포함하지 않음. 저장 확인에 실패하면 공개 중단.
- 실행 서버가 남아 있으면 임시 기록으로 우선 복구. 공개 작업 실패 또는 취소 시 같은 워크플로의 `rescue` 작업이 새 실행 서버에서 복구 기록을 내려받고 다시 인증. 고객사와 실행 번호가 일치할 때만 이전 Firebase 규칙 세트 및 [Dropbox 파일 리비전](https://developers.dropbox.com/dbx-file-access-guide)을 이용해 원복. 이미 원복된 값은 다시 쓰지 않음.
- 복구 프로그램은 즉시 1회, 실패하면 30초·2분·5분·10분 간격으로 최대 4회 추가 시도. 대기 합계 17분 30초에 API 처리 시간이 추가되며 복구 작업 전체 제한은 45분. 기록 저장 전 준비 단계에서 중단된 경우 복구 파일이 없을 수 있으므로 `prepare`와 `backup` 결과를 먼저 확인.
- 워크플로 전체 강제 중단, 복구 서버 기동·인증 실패, 이전 리비전 삭제, 재시도 종료 이후 연결 복구 시 자동 원복은 보장되지 않음. Firebase 규칙 이력과 해당 고객사 Dropbox 폴더의 `dropbox-latest.json` 버전 기록을 대조하고 원복 여부를 확인한 뒤 해당 고객사만 새로 실행. 이미 설치된 앱은 자동으로 이전 버전으로 돌아가지 않음.
- 같은 실행에서 실패한 작업만 재시도할 때는 운영체제별로 성공한 빌드의 시도 번호와 파일 해시를 사용. 준비 파일이 없거나 해시가 다르면 해당 고객사를 지정해 새로 수동 실행.
- 실패한 실행의 준비 파일과 임시 JSON이 Dropbox에 남을 수 있음. 고객사별 폴더와 공개 목록이 참조하는 파일을 확인한 후 정리.
