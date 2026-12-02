import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { createTempleAccount } from '../../service/firebaseSyncService';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  allowGrantCreatePermission?: boolean;
}

export const MasterAdminModal = ({ isOpen, onClose, allowGrantCreatePermission = false }: Props) => {
  const [loginId, setLoginId] = useState('');
  const [templeName, setTempleName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [canCreateTemple, setCanCreateTemple] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const normalizedId = loginId.trim();
    if (!/^[A-Za-z0-9._-]{3,64}$/.test(normalizedId)) {
      setMessage({ type: 'error', text: '아이디는 영문, 숫자, 점, 밑줄, 하이픈으로 3~64자여야 합니다.' });
      return;
    }
    if (!templeName.trim()) {
      setMessage({ type: 'error', text: '사찰명을 입력해 주세요.' });
      return;
    }
    if (password.length < 10) {
      setMessage({ type: 'error', text: '초기 비밀번호는 10자 이상이어야 합니다.' });
      return;
    }
    if (password !== confirmPassword) {
      setMessage({ type: 'error', text: '비밀번호 확인이 일치하지 않습니다.' });
      return;
    }

    setIsSubmitting(true);
    setMessage(null);
    try {
      const created = await createTempleAccount({
        loginId: normalizedId,
        templeName: templeName.trim(),
        password,
        canCreateTemple: allowGrantCreatePermission ? canCreateTemple : false,
      });
      setMessage({ type: 'success', text: `${created.templeName} 계정을 만들었어요. (${created.loginId})` });
      setLoginId('');
      setTempleName('');
      setPassword('');
      setConfirmPassword('');
      setCanCreateTemple(false);
    } catch (error) {
      setMessage({
        type: 'error',
        text: error instanceof Error ? error.message : '사찰 계정을 만들지 못했습니다.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[500] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-[400px] overflow-hidden rounded-2xl bg-white shadow-[0_16px_48px_rgba(0,0,0,0.16)]"
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-3">
          <div>
            <h2 className="whitespace-nowrap text-[17px] font-bold tracking-tight text-[#191F28]">
              사찰 계정 만들기
            </h2>
            <p className="mt-0.5 text-xs text-[#8B95A1]">새 사찰 로그인 계정과 프로필을 생성해요</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#8B95A1] transition-colors hover:bg-[#F2F4F6] hover:text-[#191F28]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 px-6 py-2">
          <div className="rounded-xl bg-[#F2F4F6] px-3.5 py-2.5 text-xs leading-5 text-[#4E5968]">
            생성 즉시 계정이 활성화됩니다. 초기 비밀번호는 저장되지 않으니 사찰 담당자에게 안전하게 전달해 주세요.
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-[#4E5968]">사찰명</span>
            <input
              value={templeName}
              onChange={(event) => setTempleName(event.target.value)}
              disabled={isSubmitting}
              placeholder="예: 조계사"
              maxLength={100}
              className="h-10 w-full rounded-xl border border-[#E5E8EB] bg-[#F9FAFB] px-3.5 text-sm text-[#191F28] placeholder-[#B0B8C1] outline-none transition-all focus:border-[#3182F6] focus:bg-white focus:ring-2 focus:ring-[#3182F6]/15"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-[#4E5968]">로그인 아이디</span>
            <input
              value={loginId}
              onChange={(event) => setLoginId(event.target.value)}
              disabled={isSubmitting}
              placeholder="예: jogyesa"
              autoComplete="off"
              maxLength={64}
              className="h-10 w-full rounded-xl border border-[#E5E8EB] bg-[#F9FAFB] px-3.5 text-sm text-[#191F28] placeholder-[#B0B8C1] outline-none transition-all focus:border-[#3182F6] focus:bg-white focus:ring-2 focus:ring-[#3182F6]/15"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-[#4E5968]">초기 비밀번호 (10자 이상)</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={isSubmitting}
              autoComplete="new-password"
              placeholder="10자 이상 입력"
              className="h-10 w-full rounded-xl border border-[#E5E8EB] bg-[#F9FAFB] px-3.5 text-sm text-[#191F28] placeholder-[#B0B8C1] outline-none transition-all focus:border-[#3182F6] focus:bg-white focus:ring-2 focus:ring-[#3182F6]/15"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-[#4E5968]">초기 비밀번호 확인</span>
            <input
              type="password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              disabled={isSubmitting}
              autoComplete="new-password"
              placeholder="비밀번호 재입력"
              className="h-10 w-full rounded-xl border border-[#E5E8EB] bg-[#F9FAFB] px-3.5 text-sm text-[#191F28] placeholder-[#B0B8C1] outline-none transition-all focus:border-[#3182F6] focus:bg-white focus:ring-2 focus:ring-[#3182F6]/15"
            />
          </label>

          {allowGrantCreatePermission && (
            <div className="flex items-center justify-between rounded-xl border border-[#E5E8EB] bg-[#F9FAFB] px-3.5 py-2.5">
              <div>
                <p className="text-xs font-semibold text-[#191F28]">계정 생성 권한 부여</p>
                <p className="mt-0.5 text-[11px] text-[#8B95A1]">
                  이 계정이 다른 사찰 계정을 발급할 수 있어요
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={canCreateTemple}
                disabled={isSubmitting}
                onClick={() => setCanCreateTemple((prev) => !prev)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-200 ease-out focus:outline-none disabled:opacity-50 ${
                  canCreateTemple ? 'bg-[#34C759]' : 'bg-[#D1D6DB]'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.2)] transition-transform duration-200 ease-out ${
                    canCreateTemple ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          )}

          {message && (
            <div
              className={`rounded-xl px-3.5 py-2.5 text-[13px] font-medium ${
                message.type === 'success'
                  ? 'bg-[#E8F3FF] text-[#1B64DA]'
                  : 'bg-[#FFEEEE] text-[#F04452]'
              }`}
            >
              {message.text}
            </div>
          )}
        </div>

        <div className="mt-3 flex items-center justify-end gap-2 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="h-9 whitespace-nowrap rounded-xl px-4 text-[13px] font-semibold text-[#4E5968] transition-colors hover:bg-[#F2F4F6]"
          >
            닫기
          </button>
          <button
            type="submit"
            disabled={isSubmitting}
            className="h-9 whitespace-nowrap rounded-xl bg-[#3182F6] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1B64DA] active:scale-[0.98] disabled:opacity-50"
          >
            {isSubmitting ? '계정 만드는 중...' : '사찰 계정 만들기'}
          </button>
        </div>
      </form>
    </div>
  );
};
