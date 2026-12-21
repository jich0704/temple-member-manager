import {useState} from 'react';
import {Dialog} from 'radix-ui';
import {db} from '../service/firebaseConfig';
import {readOwner,assignOwner} from '../service/autoSmsOwner';
import {Button} from './ui/button';
import {Input} from './ui/input';

export function AutoSmsOwnerDialog({id,name,disabled}:{id:string;name:string;disabled:boolean}) {
  const [open,setOpen]=useState(false);
  const [current,setCurrent]=useState<{name:string;epoch:string}>();
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [done,setDone]=useState(false);
  async function toggle(next:boolean) {
    if (saving || !db) return;
    setOpen(next);
    if (!next) return;
    setCurrent(undefined);
    setError('');
    setDone(false);
    try { setCurrent(await readOwner(db,id)); }
    catch { setError('담당 PC를 조회할 수 없습니다. 연결 및 권한을 확인하세요.'); }
  }
  return <Dialog.Root open={open} onOpenChange={toggle}>
    <Dialog.Trigger asChild><Button size="sm" variant="outline" disabled={disabled || !db}>자동 발송 PC</Button></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40"/>
      <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[95vw] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-xl bg-white p-6 shadow-xl">
        <Dialog.Title className="text-lg font-bold">자동 발송 담당 PC</Dialog.Title>
        <Dialog.Description className="my-3 break-all text-sm text-slate-600">{name} · {id}</Dialog.Description>
        {current && <p className="mb-4 rounded-lg bg-slate-100 px-3 py-2 text-sm">현재 담당 · {current.name || '미지정'}</p>}
        {done ? <p role="status">지정했습니다. 새 PC의 자동 발송 설정에서 백업을 확인한 뒤 발송을 켜세요.</p> :
        current && <form className="space-y-4 text-sm" onSubmit={async e=>{
          e.preventDefault();
          if(!db || saving) return;
          const values=new FormData(e.currentTarget);
          const label=String(values.get('pc')).trim();
          setSaving(true);setError('');
          try {
            await assignOwner(db,id,current.epoch,String(values.get('device')).trim().toLowerCase(),label);
            setDone(true);setCurrent({name:label,epoch:''});
          } catch {setError('지정하지 못했습니다. 창을 다시 열어 현재 담당 PC와 등록 코드를 확인하세요.');}
          finally {setSaving(false);}
        }}>
          <label className="block">PC 이름<Input name="pc" required maxLength={40} placeholder="종무소 PC 1"/></label>
          <label className="block">새 PC 등록 코드<Input name="device" type="password" required autoComplete="off" pattern="[0-9A-Fa-f]{32}" placeholder="자동 발송 설정에서 복사한 코드"/></label>
          <p className="text-amber-800">이미 접수된 문자는 취소되지 않습니다. 담당 PC를 변경하면 이전 PC의 자동 발송이 중지됩니다.</p>
          <label className="block"><input type="checkbox" required/> 대상 사찰과 담당 PC를 확인했습니다.</label>
          <Button type="submit" disabled={saving}>{saving?'처리 중…':current.epoch?'담당 변경':'담당 지정'}</Button>
        </form>}
        {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
        <Dialog.Close asChild><Button className="mt-3" variant="outline" disabled={saving}>닫기</Button></Dialog.Close>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
