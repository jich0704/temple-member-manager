// Run only from the isolated demo harness with synthetic profiles and mocked transport.
const assert = require('node:assert/strict');

module.exports = async ({ run, clickButton, waitFor, waitForText, step, click, closeModal }) => {
  const editor = 'div.fixed textarea[placeholder^="여기에 문자를"]';
  const historyRow = 'div.fixed button.text-left:has(svg.lucide-users)';
  const globalSwitch = 'div.fixed input[type=checkbox].peer';
  const firstRule = 'div.fixed .space-y-4 input[type=checkbox].peer';
  const field = (selector, text, append = false) => run(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    const value = (${append} ? input.value : '') + ${JSON.stringify(text)};
    input.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (input.tagName === 'TEXTAREA') input.setSelectionRange(value.length, value.length);
  })()`);
  const toggle = async (selector, checked) => {
    await waitFor(selector);
    if (await run(`document.querySelector(${JSON.stringify(selector)}).checked`) !== checked) {
      await click(selector + ' + div');
    }
  };
  const macro = async key => {
    const n = await run(`Array.from(document.querySelectorAll('div.fixed [data-slot=badge].cursor-pointer'))
      .findIndex(el => el.innerText.trim() === ${JSON.stringify('{' + key + '}')})`);
    assert.ok(n >= 0, 'Missing SMS macro ' + key);
    await click('div.fixed [data-slot=badge].cursor-pointer:nth-child(' + (n + 1) + ')');
  };
  const preview = async caption => {
    await clickButton('발송 전 미리보기');
    await waitForText('실제 발송 화면 미리보기');
    await step(caption, 2400);
    // Deliberately leave through the editor. Never click the final send button.
    await clickButton('이전으로');
    await waitFor(editor);
    await clickButton('취소');
    await waitForText('발송 전 미리보기', false);
  };
  const countHistory = () => run('api.getSmsHistory({ page: 1, limit: 10, filter: "all" }).then(page => page.totalCount)');

  await waitFor('button[data-label-member]');
  assert.ok(await run('api.loadSettings().then(s => /demo|test|시연/i.test(s.solapiApiKey || ""))'), 'Use a dummy sender key');
  assert.equal(await run('api.getAutoSmsConfig().then(c => Boolean(c?.enabled))'), false);
  const before = await countHistory();
  await clickButton('문자 연동 설정');
  await waitForText('사찰 문자 서비스 연동');
  await step('문자 연동 설정에서 등록한 발신 번호를 확인합니다.');
  await clickButton('연동 가이드 보기');
  await waitForText('솔라피(SOLAPI) 연동 가이드');
  await step('처음 설정할 때는 연동 가이드에서 등록 순서를 확인하세요.');
  await closeModal();
  await waitForText('솔라피(SOLAPI) 연동 가이드', false);
  await clickButton('취소');

  const ids = await run(`api.loadMembers().then(rows => {
    const allowed = new Set(rows.filter(r => r.DM === '수신동의' && r.동참자).map(r => String(r.index)));
    return Array.from(document.querySelectorAll('button[data-label-member]'), b => b.dataset.labelMember)
      .filter(id => allowed.has(id)).slice(0, 2);
  })`);
  assert.equal(ids.length, 2, 'Show two consenting demo members on this page');
  const row = id => '.group.grid:has(button[data-label-member="' + id + '"])';
  const checkbox = id => row(id) + ' [role=checkbox]';
  const selected = '.group.grid [role=checkbox][aria-checked=true]';
  const selectedCount = await run(`document.querySelectorAll('${selected}').length`);
  for (let i = 0; i < selectedCount; i++) await click(selected);
  await click(row(ids[0]) + ' button.text-blue-500');
  await waitFor(editor);
  await waitForText('총 1명');
  await macro('동참자');
  await field(editor, '님, 안녕하세요.\n', true);
  await step('회원 한 명의 말풍선을 누르고 동참자 변수를 넣습니다.');
  await macro('위치명');
  await field(editor, ' 인등 ', true);
  await macro('인등번호');
  await field(editor, '번이 등록되었습니다.', true);
  await step('위치와 인등번호도 목록에서 바로 넣을 수 있습니다.');
  await preview('미리보기에서 이름과 인등번호가 제대로 들어갔는지 확인합니다.');

  for (const id of ids) await click(checkbox(id));
  await waitForText('선택 회원 문자 발송');
  await step('여러 회원에게 같은 안내를 보낼 때는 먼저 대상을 선택합니다.');
  await clickButton('선택 회원 문자 발송');
  await waitFor(editor);
  await waitForText('총 2명');
  await field(editor, '{동참자}님, 인등 납부 내역을 안내드립니다.\n\n{위치명} 인등 {인등번호}번\n최종 납부월은 {최종납부월}입니다.\n감사합니다.');
  await waitForText('LMS (장문)');
  await step('선택 인원과 문자 길이를 확인하고 공통 문구를 작성합니다.');
  await preview('첫 번째 수신자의 미리보기에서 이름과 납부월을 확인합니다.');
  for (const id of ids) await click(checkbox(id));
  await waitForText('선택 회원 문자 발송', false);

  await clickButton('자동 발송 설정');
  await waitForText('자동 발송 활성화');
  await toggle(globalSwitch, true);
  await waitFor('div.fixed input[type=time]');
  await field('div.fixed input[type=time]', '09:30');
  await step('자동 발송 시각을 오전 9시 30분으로 지정해 봅니다.');
  await click('div.fixed button[title="치환 변수 보기"]');
  await waitForText('사용 가능한 치환 변수');
  await step('자동 안내에는 만료일과 남은 일수를 넣을 수 있습니다.');
  await click('div.fixed button[title="치환 변수 보기"]');
  await toggle(firstRule, true);
  await waitFor('div.fixed textarea');
  await field('div.fixed textarea', '{대주}님, {위치명} 인등 만료일은 {만료일}입니다.\n만료까지 {남은일수}일 남았습니다.');
  await run('document.querySelector("div.fixed textarea").scrollIntoView({block:"nearest"})');
  await step('만료까지 남은 기간에 따라 다른 안내 문구를 설정합니다.');
  await clickButton('위치별 설정');
  await waitForText('위치명별로 자동 발송 대상');
  await toggle(globalSwitch, true);
  await waitForText('발송 포함');
  await step('자동 문자를 받을 위치만 따로 지정할 수 있습니다.');
  await clickButton('발송 설정');
  await waitForText('자동 발송 활성화');
  await toggle(globalSwitch, false);
  await waitForText('발송 시간 설정', false);
  assert.equal(await run(`document.querySelector('${globalSwitch}').checked`), false);
  await step('자동 발송을 사용하지 않을 때는 스위치를 끄고 저장합니다.');
  await clickButton('저장');
  await waitForText('자동 발송 활성화', false);
  const saved = await run('api.getAutoSmsConfig()');
  assert.ok(!saved.enabled && saved.time === '09:30' && saved.rules[0].enabled);

  await clickButton('발송 이력');
  await waitFor(historyRow);
  await step('발송 이력에서 접수 결과와 수신 인원을 확인합니다.');
  await clickButton('성공');
  await waitFor(historyRow);
  await step('성공한 접수만 모아 볼 수 있습니다.', 1300);
  await clickButton('실패 및 확인 필요');
  await waitFor(historyRow);
  await click(historyRow);
  await waitForText('발송 대상자 목록');
  await step('실패하거나 확인이 필요한 내역은 펼쳐서 대상자와 상세 내용을 확인합니다.', 2300);
  await closeModal();
  assert.equal(await countHistory(), before);

  await clickButton('색상 설정');
  await waitForText('상태 표시 색상 설정');
  await click('div.fixed .grid.grid-cols-4 button:nth-child(5)');
  await step('사용 중인 인등과 만료가 가까운 인등을 색상으로 구분합니다.');
  await clickButton('취소');
  await clickButton('폰트 설정');
  await waitForText('리스트 폰트 크기');
  await click('div.fixed .grid.grid-cols-4 button:nth-child(3)');
  await click('div.fixed .border-t.space-y-3 .grid.grid-cols-4 button:nth-child(2)');
  await step('명단과 메뉴의 글자 크기는 따로 조절할 수 있습니다.');
  await clickButton('취소');
};
