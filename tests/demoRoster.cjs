const assert=require('node:assert/strict');
const XLSX=require('xlsx');
module.exports=async({run,step,click,clickButton:b,closeModal,waitFor,waitForText:see,fill,chapter,press,select,textItem,sleep,win})=>{
  const logs=()=>b('동기화 이력');
  await logs();
  await see('MDB 동기화 이력');
  await step('동기화 이력에는 개별 삭제로 정정된 신청이 기록됩니다.');
  const tab=t=>press(textItem('div.fixed button',t));
  for(const t of ['신규','수정','삭제'])await tab(t);
  await step('신규·수정·삭제 내역을 나누어 확인합니다.',1450);
  await tab('전체');
  await b('새로고침');
  await closeModal();

  await chapter('MDB 연동','MDB 설정에서 정정 결과와 백업 폴더를 확인합니다.');
  await b('MDB 연동');
  await see('update-backups/mdb-participant-v1');
  await step('',2100);
  await click('button:has(svg.lucide-info)');
  await see('자동 동기화 안내');
  await step('도움말에서 변경 감지와 수정 보정 주기의 차이를 확인합니다.');
  await click('button:has(svg.lucide-info)');
  await tab('선택');
  await see('전체 동기화가 완료되면');
  await step('연동할 MDB를 선택합니다. 원본 명단은 읽기 전용으로 열립니다.');
  await b('전체 동기화');
  await see('동기화 완료 7건');
  await step('전체 동기화를 마치면 실제로 가져온 건수가 표시됩니다.',1900);
  await click('div.fixed input[type=checkbox]');
  await fill('div.fixed input[min="3"]','15');
  await step('변경 감지 간격을 조정합니다. 자동 감지가 필요 없으면 체크를 해제하고 저장합니다.');
  await click('div.fixed input[type=checkbox]');
  await b('설정 저장');
  await see('설정을 저장했습니다.');
  await closeModal();
  await chapter('엑셀 관리','전체 명단을 엑셀로 저장한 후 새 파일을 불러옵니다.');
  await b('엑셀 백업');
  await see('엑셀 백업 완료');
  await step('백업이 끝나면 저장된 회원 수를 확인합니다.');
  await b('확인');
  const list=[
    ['대웅전','김가영 이서준 한지우 윤도현 최유진 박선우 정세은 신하늘 홍민우 배수아 조민재 허지안'],
    ['관음전','박서윤 권하연 송여름 이지호'],
    ['지장전','윤지우 김민호 한별'],
    ['극락전','이수현 박은하'],
    ['약사전','김보람'],
  ].flatMap(([hall,names],h)=>names.split(' ').map((name,i)=>({
    위치명:hall,인등번호:'ABCDE'[h]+'-'+String(name==='최유진'?4:i+1).padStart(3,'0'),동참자:name,
    신도번호:String(5000-100*h-i),대주:name,휴대폰:'0100000'+String(1000+h*20+i),
    최종납부월:['2027-12','2027-06','2027-03','2025-10','2026-12'][i%5],DM:i===8?'미동의':'수신동의',
  })));
  async function importSheet(data){
    await b('엑셀 불러오기');
    const book=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(data),'명단');
    const bytes=XLSX.write(book,{bookType:'xlsx',type:'base64'});
    await run(`{
      const transfer=new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob('${bytes}'),c=>c.charCodeAt(0))],'연화사_시연명단.xlsx'));
      const input=document.querySelector('input[accept*=".xlsx"]');
      input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
    }`);
    await see('기존 데이터를 교체');
    await step('새 명단의 인원과 열을 확인합니다. 교체 전 명단은 복원용으로 남습니다.',2100);
    await b('기존 데이터를 교체');
    await see('엑셀 가져오기 완료');
    await step('명단을 엑셀로 교체하면 이전 MDB 연결이 해제됩니다.',1650);
    await b('확인');
    await waitFor('button[data-label-member]');
  }
  await importSheet(list);
  assert.equal((await run('api.loadMembers()')).length,list.length);
  await chapter('명단 조회','법당별 카드에서 인원과 납부 상태를 살펴봅니다.');
  const hall=name=>press(textItem('h3',name));
  await hall('대웅전');
  await see('1-12 표시');
  await step('',1250);
  const filter=name=>press('[...document.querySelectorAll("h3")].find(h=>h.innerText==="대웅전").parentElement.querySelectorAll("button")['+name+']');
  for(const n of [1,2,3,4,0]){await filter(n);await step('',520);}
  await step('사용 중, 만료 예정, 만료 상태에 맞춰 명단이 달라집니다.');
  await hall('관음전'); await see('1-4 표시');
  await hall('대웅전'); await see('1-12 표시');
  await b('카드 펼치기');await step('법당이 많을 때는 카드를 펼쳐서 확인합니다.',1350);await b('카드 접기');
  const search='input[placeholder^="이름"]';
  await fill(search,'김가영');await see('1-1 표시');
  await step('이름이나 전화번호를 입력해 회원을 찾습니다.',1450);
  await fill(search,'');await see('1-12 표시');
  await press(textItem('.sticky.grid > div','동참자'));
  await step('열 제목을 눌러 정렬 기준을 바꿉니다.',1350);
  await press(textItem('.sticky.grid > div','신도번호'));
  await press(select('button:has(svg.lucide-settings-2)'),true);
  await waitFor('[role=menuitemcheckbox]');
  await step('화면에 표시할 항목을 선택할 수 있습니다.',1300);
  await press(textItem('[role=menuitemcheckbox]','대주'),true);
  await sleep(200);
  const escape=()=>{win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});};
  escape();await sleep(280);
  await press(select('button[role=combobox]'),true);
  await waitFor('[role=option]');
  await press(textItem('[role=option]','10'),true);
  await see('1-10 표시');
  await b('2');await see('11-12 표시');
  await step('페이지당 10명씩 표시하고 다음 페이지로 이동합니다.',1450);
  await b('1');await see('1-10 표시');
  const label=async name=>{
    const id=await run('api.loadMembers().then(rows=>rows.find(m=>m.동참자==='+JSON.stringify(name)+').index)');
    const sel='button[data-label-member="'+id+'"]';
    if(!await run('!!document.querySelector('+JSON.stringify(sel)+')')){
      await press(textItem('.sticky.grid > div','신도번호'));
      await sleep(220);
    }
    await click(sel);await waitFor('[data-label-dialog]');
  };
  await chapter('전자라벨','명패 설정에서 실제 동참자와 인등번호를 먼저 확인합니다.');
  await label('김가영');
  await fill('#label-device-id','99.99.33.35');await click('#label-confirm');
  await step('라벨 ID와 표시 내용을 확인합니다. 연결 정보만 이 PC에 저장됩니다.',2000);
  await b('연결 저장');await see('연결 변경');
  await step('연결을 저장하면 명단에 설정 완료가 표시됩니다.');
  await b('닫기');
  await label('윤도현');await see('여러 명');
  await step('같은 자리에 동참자가 두 명이면 잘못된 연결을 막습니다.');
  await b('닫기');
  await b('전체 명패 목록');await waitFor('[data-label-list]');
  await fill('#label-search','김가영');await step('전체 명패 목록에서 이름이나 라벨 ID로 검색합니다.');
  await click('[data-label-list] button[data-label-member]');
  await b('연결 변경');await fill('#label-device-id','99.99.33.36');await click('#label-confirm');
  await b('연결 저장');await see('라벨 연결을 저장했습니다.');
  await step('라벨을 교체할 때는 연결된 ID를 수정합니다.');
  await tab('닫기'); await sleep(200);
  if(await run('!!document.querySelector("[data-label-list]")'))await b('닫기');
  await label('김가영');await b('연결 해제');await see('해제 확정');
  await step('연결만 해제해도 회원 명단은 그대로 유지됩니다.');
  await b('해제 확정');await sleep(180);
  if(await run('!!document.querySelector("[data-label-dialog]")'))await b('닫기');
  await chapter('명단 복원','개별 삭제와 명단 교체는 복구 범위가 다릅니다.');
  await press('document.querySelector(".group.grid button:has(svg.lucide-trash-2)")');
  await see('이 회원을 삭제하시겠습니까?');
  await step('개별 삭제는 직전 명단 복원 대상이 아니므로 여기서는 취소합니다.');
  await b('취소');
  await click('.group.grid [role=checkbox]'); await b('선택 삭제');
  await step('삭제할 인원을 확인합니다. 선택을 바꾸려면 취소를 누르세요.',1500);
  await b('취소'); await click('.group.grid [role=checkbox][aria-checked=true]');
  const restore=async text=>{
    await b('명단 복원');await waitFor('[data-stage=preview]');
    await step(text,2300);
    await b('복원 전 확인');await step('복원하면 자동 문자가 꺼지고 MDB 연결이 해제됩니다.',1650);
    await b('복원 실행');await waitFor('[data-stage=success]');
    await step('복원이 끝났습니다. 결과와 인원을 확인합니다.',1400);
    await b('닫기');
  };
  await restore('현재 22명과 직전 7명을 비교하고 직전 명단으로 복원합니다.');
  await see('1-7 표시');
  await restore('한 번 더 복원하면 방금 교체한 엑셀 명단 22명으로 되돌릴 수 있습니다.');
  await hall('대웅전');await waitFor('button[data-label-member]');
};
