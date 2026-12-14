import { MasterAdminPage, type TempleAdminActions } from './MasterAdminPage';
import type { ManagedTemple } from '../service/firebaseSyncService';

let temples: ManagedTemple[] = [
  {
    id: 'sample-1',
    name: '연화사',
    electronicLabel: false,
    solapiBalance: 32500,
    accounts: [
      { uid: 'sample-user-1', loginId: 'yeonhwa.office', isActive: true },
      { uid: 'sample-user-2', loginId: 'yeonhwa.desk', isActive: true },
    ],
  },
  { id: 'sample-2', name: '보현사', electronicLabel: false, solapiBalance: null, accounts: [] },
];

const previewActions: TempleAdminActions = {
  listTemples: async () => ({ temples }),
  setTempleElectronicLabel: async (id, electronicLabel) => {
    temples = temples.map(t => t.id === id ? { ...t, electronicLabel } : t);
  },
  createTemple: async (name) => {
    temples = [...temples, { id: crypto.randomUUID(), name, electronicLabel: false, solapiBalance: null, accounts: [] }]
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  },
  createTempleAccount: async ({ templeId, loginId }) => {
    if (temples.some((temple) => temple.accounts.some((account) => account.loginId.toLowerCase() === loginId.toLowerCase()))) {
      throw Object.assign(new Error('이미 사용 중인 아이디입니다.'), { code: 'functions/already-exists' });
    }
    const account = { uid: crypto.randomUUID(), loginId, isActive: true };
    temples = temples.map((temple) => temple.id === templeId
      ? { ...temple, accounts: [...temple.accounts, account].sort((a, b) => a.loginId.localeCompare(b.loginId)) }
      : temple);
  },
  deleteTemple: async (templeId) => {
    if (temples.some((temple) => temple.id === templeId && temple.accounts.length > 0)) {
      throw new Error('소속 계정을 모두 삭제한 뒤 사찰을 삭제해 주세요.');
    }
    temples = temples.filter((temple) => temple.id !== templeId);
  },
  deleteTempleAccount: async (uid) => {
    temples = temples.map((temple) => ({ ...temple, accounts: temple.accounts.filter((account) => account.uid !== uid) }));
  },
};

export default function MasterAdminPreview() {
  return (
    <>
      <p className="border-b border-amber-200 bg-amber-50 px-6 py-2 text-center text-sm text-amber-900">
        개발 미리보기 · 예시 데이터로 동작하며 페이지를 다시 열면 초기화됩니다.
      </p>
      <MasterAdminPage
        account={{ uid: 'preview', loginId: '미리보기', templeName: '마스터 관리자', isActive: true }}
        actions={previewActions}
        onLogout={() => window.location.assign(window.location.pathname)}
      />
    </>
  );
}
