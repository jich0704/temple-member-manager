import { doc, getDocFromServer, runTransaction, type Firestore } from 'firebase/firestore';

const ownerRef = (db: Firestore, temple: string) => doc(db,'temples',temple,'config','smsOwner');
export async function readOwner(db: Firestore, temple: string) {
  const row = (await getDocFromServer(ownerRef(db,temple))).data();
  return {name: String(row?.name || ''), epoch: String(row?.epoch || '')};
}

// Compare both the confirmed assignment and the most recent backup. A racing
// checkpoint forces a retry; an already changed assignment requires fresh consent.
export async function assignOwner(db: Firestore, temple: string, expected: string, device: string, name: string) {
  if (!/^[a-f0-9]{32}$/.test(device) || !name.trim() || name.length > 40) throw Error('PC 이름과 등록 코드를 확인하세요.');
  const control = ownerRef(db,temple);
  const ref = (id:string) => doc(db,'temples',temple,'smsNodes',id);
  const epoch = crypto.randomUUID();
  const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), n=>n.toString(16).padStart(2,'0')).join('');
  await runTransaction(db, async tx => {
    const old = (await tx.get(control)).data();
    if ((old?.epoch ?? '') !== expected) throw Error('담당 PC가 변경됐습니다. 다시 확인하세요.');
    if (old?.device === device) throw Error('이미 지정된 PC입니다.');
    const prior = old ? (await tx.get(ref(old.device))).data() : null;
    if (old && (!prior || prior.epoch !== old.epoch || !prior.key)) throw Error('이전 백업 정보를 확인할 수 없습니다.');
    const info = {name:name.trim(),epoch};
    tx.set(control,{...info,device});
    tx.set(ref(device),{...(prior || {key, head:'', previous:'', older:'', stage:'', trash:'', manifest:'{}'}), ...info});
    if (old) tx.delete(ref(old.device));
  });
}
