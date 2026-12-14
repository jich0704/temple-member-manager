import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LabelDesign, LabelItem } from '../../types/label';

type Key = 'hall' | 'lamp' | 'name' | 'caption';
interface Props {
  design: LabelDesign;
  item: Pick<LabelItem,'hall'|'lamp'|'name'>;
  selected?: Key;
  onMove?: (key:Key,x:number,y:number)=>void;
  onSelect?: (key:Key)=>void;
  onWarning?: (message:string)=>void;
}

export function ClassicLabel({item,onSelect,onMove}:Pick<Props,'item'|'onSelect'|'onMove'>) {
  const drag=useRef<Key | null>(null);
  return <div className="rounded-xl border border-slate-200 bg-slate-100 p-4">
    <div className="mx-auto max-w-[334px] rounded-[14px] border border-stone-400 bg-gradient-to-b from-white to-stone-200 p-3 shadow-lg">
      <div data-classic-label="" className="flex min-h-32 touch-none select-none flex-col items-center justify-center gap-2 break-all rounded-md border border-stone-700 bg-[#f2f2e9] px-5 py-4 text-center shadow-inner"
        onPointerDown={e=>{
          const key=(e.target as HTMLElement).dataset.field as Key;
          if(!key || !onMove) return;
          drag.current=key;
          onSelect?.(key);
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerUp={e=>{
          if(!drag.current || !onMove) return;
          const r=e.currentTarget.getBoundingClientRect();
          const x=Math.round((e.clientX-r.left)*400/r.width);
          const y=Math.round(150+(e.clientY-r.top-r.height/2)*400/r.width);
          if(!document.elementFromPoint(e.clientX,e.clientY)?.matches('[data-field="'+drag.current+'"]'))
            onMove(drag.current,Math.max(0,Math.min(400,x)),Math.max(0,Math.min(300,y)));
          drag.current=null;
        }}
        onLostPointerCapture={()=>{drag.current=null;}}>
        <span className="w-full border-b-2 border-stone-800 pb-2 text-lg font-bold text-red-700"><span data-field="hall">{item.hall}</span> <span className="mx-2">/</span> <span data-field="lamp">{item.lamp}</span></span>
        <strong data-field="name" className="pl-[0.22em] text-3xl tracking-[0.22em] text-stone-950">{item.name}</strong>
      </div>
    </div>
  </div>;
}

export function LabelFace({design,item,selected,onMove,onSelect,onWarning}:Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const png=design.background?.png;
  const [image,setImage]=useState<HTMLImageElement>();
  useEffect(()=>{
    if(!png) {setImage(undefined);return;}
    const source=new Image();
    source.onload=()=>setImage(source);
    source.src=png;
    return ()=>{source.onload=null;};
  },[png]);
  const drag = useRef<{key:Key; dx:number; dy:number} | undefined>(undefined);
  const boxes = useRef<{key:Key;x:number;y:number;w:number;h:number}[]>([]);
  useLayoutEffect(()=>{
    const ctx = ref.current!.getContext('2d')!;
    ctx.fillStyle=design.background ? '#fff' : '#f2f2e9';
    ctx.fillRect(0,0,400,300);
    const background=design.background;
    const ready=!background || image?.src===background.png;
    ctx.canvas.dataset.ready=String(ready);
    if (background && image && ready) {
      const scale=(background.fit==='cover'?Math.max:Math.min)(400/image.width,300/image.height);
      const w=image.width*scale, h=image.height*scale;
      ctx.save();
      ctx.globalAlpha=background.opacity/100;
      if(design.mono) ctx.filter='grayscale(1)';
      ctx.drawImage(image,(400-w)/2,(300-h)/2,w,h);
      ctx.restore();
    }
    ctx.fillStyle='#000';
    if (design.line) ctx.fillRect(design.classic?27:20,design.line,design.classic?346:360,2);
    ctx.textAlign='center';
    ctx.textBaseline='middle';
    boxes.current=[];
    let overlap=false;
    let scaled=false;
    for (const key of ['hall','lamp','name','caption'] as const) {
      const text=key==='caption'?design.text:item[key];
      if(!text.trim()) continue;
      const layer=design[key];
      ctx.letterSpacing=design.classic && key==='name' ? '8px' : '0px';
      let size=layer.size;
      do {
        ctx.font=(layer.bold?'bold ':'')+size+'px "Malgun Gothic",sans-serif';
        if(ctx.measureText(text).width<=388 || size===12) break;
        size--;
      } while(size>0);
      const width=Math.min(ctx.measureText(text).width,388);
      const height=size*1.18;
      const x=Math.max(width/2+4,Math.min(396-width/2,layer.x));
      const y=Math.max(height/2+2,Math.min(298-height/2,layer.y));
      if(size!==layer.size || ctx.measureText(text).width>388) scaled=true;
      if(boxes.current.some(b=>Math.abs(x-b.x)<(width+b.w)/2 && Math.abs(y-b.y)<(height+b.h)/2)
        || (design.line && Math.abs(design.line-y)<height/2)) overlap=true;
      boxes.current.push({key,x,y,w:width,h:height});
      ctx.fillStyle=layer.red && !design.mono?'#b91c1c':'#000';
      if(design.classic && key==='hall') ctx.fillText('/',200,y);
      ctx.fillText(text,x,y,388);
    }
    onWarning?.(overlap?'문구나 구분선이 겹칩니다. 위치를 조정해 주세요.':scaled?'긴 문구를 화면 너비에 맞춰 축소했습니다.':'');
  },[design,item,onWarning,image]);
  function pos(e:React.PointerEvent<HTMLCanvasElement>) {
    const r=e.currentTarget.getBoundingClientRect();
    return {x:(e.clientX-r.left)*400/r.width,y:(e.clientY-r.top)*300/r.height};
  }
  return <canvas ref={ref} width={400} height={300} aria-label="명패 디자인 미리보기"
    data-label-face="" className={'block w-full '+(onMove?'touch-none cursor-move':'')}
    onPointerDown={e=>{
      if (!onMove || !selected) return;
      const p=pos(e);
      const b=[...boxes.current].reverse().find(b=>Math.abs(p.x-b.x)<=b.w/2+4 && Math.abs(p.y-b.y)<=b.h/2+4);
      const key=b?.key ?? selected;
      onSelect?.(key);
      drag.current={key,dx:b?b.x-p.x:0,dy:b?b.y-p.y:0};
      e.currentTarget.setPointerCapture(e.pointerId);
      if (!b) onMove(key,p.x,p.y);
    }}
    onPointerMove={e=>{
      const d=drag.current;
      if(!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const p=pos(e);
      onMove?.(d.key,p.x+d.dx,p.y+d.dy);
    }}
    onLostPointerCapture={()=>{drag.current=undefined;}}/>;
}
