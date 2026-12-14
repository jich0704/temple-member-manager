import { useEffect, useRef, useState } from 'react';
import { Bold, Download, ImagePlus, RotateCcw, Save, Trash2 } from 'lucide-react';
import type { LabelConfig, LabelDesign, LabelLayer } from '../../types/label';
import { LabelFace, ClassicLabel } from './labelFace';
import { LabelDialog } from './labelDialog';
import { Button } from './button';

const layer=(x:number,y:number,size:number,red=false)=>({x,y,size,red,bold:true});
const initial:LabelDesign={classic:true,hall:layer(139,115,23,true),lamp:layer(261,115,23,true),
  name:layer(200,181,39),caption:layer(200,218,16),text:'',mono:false,line:145};
const fields={hall:'법당명',lamp:'인등번호',name:'동참자'};
const labels={hall:'법당명',lamp:'인등번호',name:'동참자',caption:'고정 문구'};
type Key=keyof typeof labels;

export function LabelDesigner({onClose}:{onClose:()=>void}) {
  const [d,set]=useState(initial);
  const [key,select]=useState<Key>('name');
  const [busy,setBusy]=useState(true);
  const [error,fail]=useState('');
  const [warning,warn]=useState('');
  const [config,configure]=useState<LabelConfig>();
  const [locked,lock]=useState(false);
  const [tab,setTab]=useState<'layout'|'fields'>('layout');
  const fileInput=useRef<HTMLInputElement>(null);
  const [invalid,setInvalid]=useState('');
  useEffect(()=>{
    let closed=false;
    Promise.all([window.api.getLabelDesign(),window.api.labelConfig()]).then(([v,info])=>{
      if(closed) return;
      configure(info.config);
      lock(info.active || !!info.pending.length || !!info.deferred.length);
      if(v) set(v);
    })
      .catch(()=>fail('저장한 디자인을 불러오지 못했습니다.')).finally(()=>{if(!closed)setBusy(false);});
    return ()=>{closed=true;};
  },[]);
  useEffect(()=>{
    if(!config) return;
    let closed=false;
    const timer=setTimeout(()=>{
      window.api.validateLabelTemplate({...config,captionText:config.captionKey?d.text:''})
        .then(message=>{if(!closed)setInvalid(message);})
        .catch(()=>{if(!closed)setInvalid('전송 항목을 확인하지 못했습니다.');});
    },120);
    return ()=>{closed=true; clearTimeout(timer);};
  },[config,d.text]);
  async function upload(file?:File) {
    if(!file) return;
    fail('');
    if(!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size>10*1024*1024){
      fail('10MB 이하의 PNG, JPG 또는 WebP 파일을 선택해 주세요.');
      return;
    }
    setBusy(true);
    try {
      const bitmap=await createImageBitmap(file);
      try {
        const canvas=document.createElement('canvas');
        const scale=Math.min(1,800/Math.max(bitmap.width,bitmap.height));
        canvas.width=Math.max(1,Math.round(bitmap.width*scale));
        canvas.height=Math.max(1,Math.round(bitmap.height*scale));
        canvas.getContext('2d')!.drawImage(bitmap,0,0,canvas.width,canvas.height);
        const png=canvas.toDataURL('image/png');
        set(prev=>({...prev,background:{png,fit:'cover',opacity:100}}));
      } finally { bitmap.close(); }
    } catch { fail('배경 이미지를 읽지 못했습니다. 다른 파일을 선택해 주세요.'); }
    finally {setBusy(false);}
  }
  function field(k:'style'|'mapping'|'name'|'hall'|'lamp'|'captionKey'|'imageKey'|'imageName',label:string) {
    if(!config) return null;
    const number=k==='style'||k==='mapping';
    return <label className="block min-w-0 text-sm font-medium">{label}
      <input id={'template-'+k} disabled={locked || busy} value={config[k] || ''}
        className="mt-1 h-9 w-full rounded-md border border-slate-300 px-2 font-mono disabled:bg-slate-100"
        type={number?'number':'text'} min={number?1:undefined} onChange={e=>{
          fail('');
          configure({...config,[k]:number?Number(e.target.value):k==='imageName'?e.target.value:e.target.value.trim()});
        }}/>
    </label>;
  }
  const value=d[key];
  function change(delta:Partial<LabelLayer>,field=key) {
    set(prev=>({...prev,classic:false,[field]:{...prev[field],...delta}}));
  }
  function slider(title:string,amount:number,min:number,max:number,apply:(n:number)=>void) {
    return <label className="grid grid-cols-[70px_1fr_44px] items-center gap-2">
      {title}<input type="range" className="min-w-0 w-full accent-blue-700" min={min} max={max} value={amount}
        aria-label={title} onChange={e=>apply(Number(e.target.value))}/>
      <span className="text-right tabular-nums">{amount}px</span>
    </label>;
  }
  async function save(){
    if(!config) return;
    setBusy(true);
    try { await window.api.saveLabelDesign(d,{...config,captionText:config.captionKey?d.text:''}); onClose(); }
    catch (e) {fail(e instanceof Error?e.message:'디자인 저장에 실패했습니다.');setBusy(false);}
  }
  function download(background:boolean) {
    const canvas=document.querySelector<HTMLCanvasElement>(background?'#label-background canvas':'#label-studio canvas');
    if(canvas?.dataset.ready!=='true') {fail('배경을 불러온 후 다시 시도해 주세요.');return;}
    fail('');
    const a=document.createElement('a');
    a.download=background?'ESLS_배경_400x300.png':'전자명패_시안.png';
    a.href=canvas.toDataURL('image/png');
    a.click();
  }
  const fixed=!!config?.captionKey && locked;
  const bg=d.background;
  return <LabelDialog title="명패 디자인" description="ESLS 템플릿 · 사찰 공통 · 400 × 300 px"
    busy={busy} onClose={onClose} footer={<>
      <Button variant="ghost" disabled={busy} onClick={()=>set({...initial,text:d.text,background:bg,mono:d.mono})}><RotateCcw/>배치 초기화</Button>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy || !config} onClick={()=>download(false)}><Download/>시안 PNG</Button>
        <Button variant="outline" disabled={busy || !config} onClick={()=>download(true)}><Download/>배경 PNG</Button>
        <Button variant="outline" disabled={busy} onClick={onClose}>취소</Button>
        <Button disabled={!config || busy || !!invalid || warning.includes('겹칩니다')} onClick={save}><Save/>설정 저장</Button>
      </div>
    </>}>
    <div className="overflow-y-auto p-6" id="label-studio">
      <div className="mb-4 flex flex-wrap items-center gap-3 border-b">
        {(['layout','fields'] as const).map(t=><button key={t} aria-pressed={tab===t}
          onClick={()=>setTab(t)} className="border-b-2 border-transparent px-2 pb-2 font-semibold aria-pressed:border-blue-700 aria-pressed:text-blue-700">
          {t==='layout'?'명패 배치':'ESLS 전송 필드'}</button>)}
        {config && <span className="ml-auto pb-2 text-slate-500">템플릿 {config.style} · 매핑 {config.mapping}</span>}
      </div>
      <div className="grid items-start gap-6 md:grid-cols-[1.1fr_1fr]">
        <div>
          <div className="mb-3 flex items-center justify-between">
            <strong>명패 미리보기</strong>
            <label className="flex items-center gap-2"><input type="checkbox" checked={d.mono}
              onChange={e=>set({...d,mono:e.target.checked})}/>흑백 모델</label>
          </div>
          {d.classic && !bg && !d.text && !d.mono && <ClassicLabel item={fields} onSelect={select} onMove={(k,x,y)=>change({x,y},k)}/>}
          <div hidden={d.classic && !bg && !d.text && !d.mono} className="overflow-hidden rounded-lg border-4 border-stone-700">
            <LabelFace item={fields} design={d} selected={key} onSelect={select} onWarning={warn}
              onMove={(field,x,y)=>change({x:Math.round(Math.min(400,Math.max(0,x))),y:Math.round(Math.min(300,Math.max(0,y)))},field)}/>
          </div>
          {warning && <p role="alert" className="mt-2 text-amber-800">{warning}</p>}
          {tab==='layout' && <fieldset disabled={busy} className="mt-3 space-y-3">
            <input ref={fileInput} type="file" hidden accept="image/png,image/jpeg,image/webp"
              onChange={e=>{void upload(e.target.files?.[0]); e.target.value='';}}/>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={()=>fileInput.current?.click()}><ImagePlus/>{bg?'배경 변경':'배경 추가'}</Button>
              {bg && <>
                <select aria-label="배경 맞춤" className="h-9 rounded-md border px-2" value={bg.fit}
                  onChange={e=>set({...d,background:{...bg,fit:e.target.value==='cover'?'cover':'contain'}})}>
                  <option value="cover">화면 채우기</option><option value="contain">전체 맞춤</option>
                </select>
                <Button variant="outline" size="icon-sm" aria-label="배경 삭제" title="배경 삭제"
                  onClick={()=>{set({...d,background:undefined});fail('');}}><Trash2/></Button>
              </>}
            </div>
            {bg && <label className="flex items-center gap-3">배경 농도
              <input type="range" aria-label="배경 농도" className="min-w-0 flex-1 accent-blue-700"
                value={bg.opacity} min={0} max={100} onChange={e=>set({...d,background:{...bg,opacity:Number(e.target.value)}})}/>
              <span className="w-12 text-right tabular-nums">{bg.opacity}%</span>
            </label>}
          </fieldset>}
          <div hidden id="label-background">
            <LabelFace design={{...d,text:config?.captionKey?'':d.text}} item={{name:'',lamp:'',hall:''}}/>
          </div>
          {tab==='fields' && <p className="mt-2 break-all text-sm text-slate-600">
            {config?.imageName && '등록 이미지: '+config.imageName+' (미리보기 제외)'}
          </p>}
        </div>
        {tab==='fields' ? <div className="min-w-0 space-y-3">
          {locked && <p className="text-amber-800">연동 중지 및 미확인 건 점검 후 변경할 수 있습니다.</p>}
          <div className="grid grid-cols-2 gap-3">
            {field('style','템플릿 ID')}{field('mapping','매핑 ID')}
            {field('hall','법당명')}{field('lamp','인등번호')}
            {field('name','동참자')}{field('captionKey','문구 필드 (선택)')}
            {field('imageKey','이미지 필드 (선택)')}{field('imageName','ESLS 등록 이미지명')}
          </div>
          {config?.captionKey && <label className="block">전송 문구
            <input className="mt-1 w-full rounded-md border p-2" maxLength={40} disabled={fixed || busy}
              value={d.text} onChange={e=>set({...d,text:e.target.value})}/>
          </label>}
        </div> : <fieldset disabled={busy} className="min-w-0 space-y-4">
          <div className="grid grid-cols-4 rounded-md bg-slate-100 p-1">
            {(Object.keys(labels) as Key[]).map(k=><button key={k} aria-pressed={key===k}
              onClick={()=>select(k)} className={'rounded py-2 font-semibold '+(key===k?'bg-white text-blue-700 shadow-sm':'')}>{labels[k]}</button>)}
          </div>
          {key==='caption' && <input maxLength={40} disabled={fixed} className="w-full rounded-md border px-3 py-2"
            aria-label="고정 문구 내용" placeholder="고정 문구 입력" value={d.text} onChange={e=>set({...d,text:e.target.value})}/>}
          <div className="flex items-center gap-3">
            <Button variant={value.bold?'default':'outline'} title="굵게" aria-label="굵게" aria-pressed={value.bold}
              size="icon-sm" onClick={()=>change({bold:!value.bold})}><Bold/></Button>
            {[false,true].map(red=><button key={String(red)} disabled={d.mono && red} title={red?'빨강':'검정'}
              aria-label={red?'빨강':'검정'} aria-pressed={(value.red&&!d.mono)===red} onClick={()=>change({red})}
              className={'size-6 rounded-full ring-blue-600 ring-offset-2 aria-pressed:ring-2 disabled:opacity-25 '+(red?'bg-red-700':'bg-black')}/>)}
          </div>
          {slider('글자 크기',value.size,12,96,size=>change({size}))}
          {slider('가로 위치',value.x,0,400,x=>change({x}))}
          {slider('세로 위치',value.y,0,300,y=>change({y}))}
          <label className="flex items-center gap-2 border-t pt-3"><input type="checkbox" checked={!!d.line}
            onChange={e=>set({...d,classic:false,line:e.target.checked?145:0})}/>구분선</label>
          {!!d.line && slider('선 위치',d.line,1,299,line=>set({...d,classic:false,line}))}
        </fieldset>}
      </div>
      <p className="mt-5 rounded-md bg-blue-50 p-3 text-blue-900">{tab==='layout'
        ? '배경 PNG에는 배경 이미지, 구분선, 고정 문구가 포함됩니다. 장비에 적용할 배경은 ESLS에 별도로 등록해 주세요.'
        : '저장한 ID와 필드명은 실제 전송에 사용됩니다. 이미지 파일 대신 ESLS에 등록한 이름만 전송합니다.'}</p>
      {invalid && <p role="alert" className="mt-2 text-red-700">{invalid}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </LabelDialog>;
}
