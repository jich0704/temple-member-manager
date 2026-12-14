// Local Electron demo only. Record the isolated app surface, never the user's desktop.
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

function showGuide() {
  const style = document.createElement('style');
  style.textContent = '.h-screen{height:calc(100vh - 78px)!important}.min-h-screen{min-height:calc(100vh - 78px)!important}.fixed.inset-0{bottom:78px!important}input[readonly][placeholder*="MDB"]{color:transparent!important}';
  document.head.append(style);
  const host = document.createElement('aside');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  document.body.append(host);
  const ui = host.attachShadow({mode:'closed'});
  ui.innerHTML = `<style>
    *{box-sizing:border-box;font-family:"Malgun Gothic",sans-serif;-webkit-font-smoothing:antialiased}
    footer{position:absolute;bottom:0;left:0;right:0;height:78px;display:flex;align-items:center;color:#fffdf5;background:#072e28;padding:0 32px;gap:24px}
    .tag{font-size:17px;color:#f5d698;font-weight:700;letter-spacing:.3px;display:flex;align-items:center;gap:11px;white-space:nowrap}
    .tag b{font:700 17px Arial;color:#082f28;background:#f7db9e;border-radius:7px;padding:5px 7px}
    .cap{flex:1;font-size:21px;font-weight:600;border-left:1px solid #517065;padding-left:24px;letter-spacing:-.6px}
    .brand{display:flex;align-items:center;gap:10px;font-size:15px;letter-spacing:-.3px;color:#fcf4da;font-weight:600}
    .cursor{position:absolute;left:0;top:0;transition:transform .38s cubic-bezier(.25,.6,.35,1);filter:drop-shadow(0 2px 2px #13294a4d);transform:translate(1290px,610px)}
    .pulse{position:absolute;width:42px;height:42px;left:-21px;top:-21px;border-radius:50%;background:#1d70fd30;border:2px solid #0062ec;opacity:0}
    .cover{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#fff9e9;background:radial-gradient(ellipse at 50% 22%,#185244,#07352e 56%,#03221e);overflow:hidden}
    .logo{width:254px;filter:drop-shadow(0 16px 24px #021e1e66)}
    h1{font-size:72px;margin:28px 0 0;letter-spacing:-4px;line-height:1.28}
    .sub{display:flex;align-items:center;gap:20px;font-size:30px;font-weight:bold;color:#edce8f;letter-spacing:3px;margin-top:17px}
    .sub:before,.sub:after{content:'';width:58px;height:1px;background:#b79d66}
    .file{position:fixed;font-size:14px;color:#334155}
  </style>
  <div class="file"></div><footer><span class="tag"><b></b><span></span></span><span class="cap"></span><span class="brand"><img alt="" src="/icon.png" width="37">연등관리시스템</span></footer>
  <div class="cursor"><div class="pulse"></div><svg width="28" height="36" viewBox="0 0 28 36"><path d="M2 2L25 21L15 22L21 32L15 35L9 24L2 31Z" fill="#0a50c3" stroke="white" stroke-width="2.3" stroke-linejoin="round"/></svg></div>
  <div class="cover"><img class="logo" src="/icon.png" alt="연등관리시스템">
    <h1>연등관리시스템</h1><div class="sub">사용 가이드</div></div>`;
  const get = q => ui.querySelector(q);
  const cursor = get('.cursor');
  const cover = get('.cover');
  window.guide = {
    chapter(n,title) { get('.tag b').textContent = n; get('.tag span').textContent = title; },
    caption(value) { get('.cap').textContent = value; },
    move(x,y) { cursor.style.transform = 'translate('+x+'px,'+y+'px)'; },
    tap() { get('.pulse').animate([{opacity:1,transform:'scale(.36)'},{opacity:0,transform:'scale(1.5)'}],400); },
    start() { cover.animate([{opacity:1},{opacity:0}],{duration:420,fill:'forwards'}); },
    finish() {
      cover.replaceChildren(get('.logo'));
      cover.animate([{opacity:0},{opacity:1}],{duration:420,fill:'forwards'});
    },
  };
  setInterval(() => {
    const input = document.querySelector('input[readonly][placeholder*="MDB"]');
    const file = get('.file');
    if(!input?.value) {file.innerText='';return;}
    const r=input.getBoundingClientRect();
    file.style.left=(r.left+14)+'px';file.style.top=(r.top+(r.height-20)/2)+'px';
    file.innerText='연화사_신청명단.mdb';
  },80);
  return get('.logo').decode().then(()=>true);
}

module.exports = function recorder(win, directory, run) {
  const timeline = { frames: [], chapters: [], taps: [], subtitles: [] };
  const slow = Boolean(directory);
  const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
  let epoch, timer, pending, last, stopped = false;
  const time = () => Math.round(performance.now()-epoch);
  async function capture(){
    const start = time();
    const image = await win.webContents.capturePage();
    if (!image.isEmpty()) {
      const bytes=image.toJPEG(97);
      if(!last || !bytes.equals(last)){
        const n=timeline.frames.length;
        fs.writeFileSync(path.join(directory,n+'.jpg'),bytes,{flag:'wx'});
        timeline.frames.push(start);
        last=bytes;
      }
    }
    if(!stopped)timer=setTimeout(()=>{pending=capture()},Math.max(1,62-(time()-start)));
  }
  const step = async (caption,ms=1850)=>{
    if(caption){
      await run('guide.caption('+JSON.stringify(caption)+')');
      timeline.subtitles.push([time(), caption]);
    }
    if(ms)await sleep(slow?ms:Math.min(ms,125));
  };
  const chapter = async (title, text, number=timeline.chapters.length+1) => {
    console.log('Chapter',title);
    timeline.chapters.push([time(),title]);
    await run('guide.chapter('+JSON.stringify(String(number).padStart(2,'0'))+','+JSON.stringify(title)+')');
    await step(text,0);
  };
  return {
    sleep, step, chapter,
    async start() {
      await run('('+showGuide.toString()+')()');
      await run('document.fonts.ready.then(()=>true)');
      await sleep(300);
      epoch=performance.now();
      if(slow){fs.mkdirSync(directory,{recursive:true}); pending=capture();}
      await chapter('로그인','사찰 계정의 아이디와 비밀번호를 입력하고 로그인합니다.');
      await step('',3150);
      timeline.startAt=time();
      await run('guide.start()');
      await step('',720);
    },
    async aim(x,y) {
      await run('guide.move('+x+','+y+')');
      await sleep(slow?440:15);
      timeline.taps.push(time());
      await run('guide.tap()');
      await sleep(slow?105:10);
    },
    async stop(success){
      if(success) {timeline.finishAt=time();await run('guide.finish()');await step('',1950);}
      if(!slow)return;
      stopped=true;clearTimeout(timer);await pending;
      timeline.duration=time();
      fs.writeFileSync(path.join(directory,'timeline.json'),JSON.stringify(timeline));
      console.log('Recorded',timeline.frames.length,'frames',timeline.taps.length,'clicks',timeline.duration,'ms');
    }
  };
};
