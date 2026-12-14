import { useRef, useState, type ReactNode } from 'react';
import { CircleAlert, PanelsTopLeft, Tag, X } from 'lucide-react';
import { Dialog } from 'radix-ui';

interface Props {
  title: string;
  description: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
  variant?: 'list' | 'warning';
  busy?: boolean;
}

export function LabelDialog({ title, description, onClose, children, footer, variant, busy }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [opener] = useState(() => document.activeElement);
  const list = variant === 'list';
  const Icon = list ? PanelsTopLeft : variant === 'warning' ? CircleAlert : Tag;
  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className={`fixed inset-0 bg-slate-950/40 backdrop-blur-[2px] ${list ? 'z-[508]' : 'z-[510]'}`} />
        <Dialog.Content
          data-label-list={list ? '' : undefined}
          data-label-dialog={list ? undefined : ''}
          onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus(); }}
          onCloseAutoFocus={event => {
            event.preventDefault();
            if (opener instanceof HTMLElement && opener.isConnected) {
              opener.focus();
            } else if (!list) {
              // 목록 갱신으로 기존 버튼이 사라진 경우 포커스를 열린 목록 안으로 돌려보낸다.
              document.getElementById('label-search')?.focus();
            }
          }}
          onInteractOutside={event => { if (busy || !list) event.preventDefault(); }}
          className={`fixed left-1/2 top-1/2 flex max-h-[92vh] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl bg-white text-sm text-slate-700 shadow-2xl outline-none ${list ? 'z-[509] max-w-[1160px]' : 'z-[511] max-w-[882px]'}`}
        >
          <header className="flex shrink-0 items-center gap-3 border-b border-slate-200 bg-slate-50/70 px-6 py-5">
            <div className={`rounded-xl p-3 ${variant === 'warning' ? 'bg-amber-100 text-amber-800' : 'bg-blue-100/70 text-blue-700'}`}>
              <Icon className="size-6" />
            </div>
            <div className="min-w-0 flex-1">
              <Dialog.Title ref={heading} tabIndex={-1} aria-live="polite" className="text-xl font-bold text-slate-900 outline-none">
                {title}
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 break-all text-slate-600">{description}</Dialog.Description>
            </div>
            <Dialog.Close disabled={busy} aria-label="창 닫기" className="rounded-lg p-2 hover:bg-slate-200"><X className="size-5" /></Dialog.Close>
          </header>
          {children}
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
            {footer}
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
