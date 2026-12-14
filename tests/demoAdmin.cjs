// Video chapter for the isolated Vite harness. MasterAdminPreview supplies every
// admin action in memory. Never use the production page's default actions.
const assert = require('node:assert/strict');

module.exports = async ({ run, click, clickButton, waitFor, waitForText, step }) => {
  await run(`(async () => {
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) ||
        window.api?.sessionId?.() || window.__closeAdminPreview) {
      throw new Error('The admin chapter requires a signed-out local demo');
    }
    if ((await import('/src/service/firebaseConfig.ts')).isFirebaseConfigured) {
      throw new Error('Firebase must be disabled for the admin demo');
    }
    // Reuse the renderer and React instance from the running Vite page.
    const urls = performance.getEntriesByType('resource').map(entry => new URL(entry.name));
    const dependency = async name => {
      const url = urls.find(item => item.origin === location.origin && item.pathname.endsWith('/' + name + '.js'));
      if (!url) throw new Error('Missing Vite dependency ' + name);
      const mod = await import(url.href);
      return mod.default || mod;
    };
    const React = await dependency('react');
    const { createRoot } = await dependency('react-dom_client');
    const { default: Preview } = await import('/src/components/MasterAdminPreview.tsx?demo=' + crypto.randomUUID());
    const login = document.getElementById('root');
    const host = document.createElement('div');
    host.id = 'root';
    const root = createRoot(host);
    login.replaceWith(host);
    window.__closeAdminPreview = () => {
      root.unmount();
      host.replaceWith(login);
      delete window.__closeAdminPreview;
    };
    root.render(React.createElement(Preview));
  })()`);

  const dialog = '[role="dialog"]';
  const submit = () => click(dialog + ' button[type="submit"]');
  const input = async (name, value) => {
    const selector = dialog + ' input[name="' + name + '"]';
    await waitFor(selector);
    await run(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      field.focus();
      const value = ${JSON.stringify(value)} ?? crypto.randomUUID().slice(0, 12);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  };
  const temple = '#root main section:first-child';
  const checkTemple = async () => {
    assert.equal(await run(`document.querySelector('${temple} h2').textContent`), '가람사');
  };
  try {
    await waitForText('개발 미리보기');
    await waitFor('#root main section button[aria-label="yeonhwa.office 계정 삭제"]');
    await step('마스터 관리자는 사찰별 소속 계정과 솔라피 잔액을 확인합니다.', 2400);
    await clickButton('새로고침');
    await clickButton('사찰 추가');
    await input('templeName', '가람사');
    await step('먼저 사찰명을 입력하고 추가합니다.');
    await submit();
    await waitForText('가람사');
    await checkTemple();
    await step('새로 등록한 사찰에는 아직 소속 계정이 없습니다.');

    await click(temple + ' button[data-variant="outline"]');
    await waitForText('초기 비밀번호');
    await input('loginId', 'yeonhwa.office');
    await input('password', null);
    await step('계정을 만들 때는 아이디와 초기 비밀번호가 필요합니다.');
    await submit();
    await waitForText('이미 사용 중인 아이디입니다.');
    await step('다른 사찰에서 이미 쓰는 아이디는 등록할 수 없습니다.');
    await input('loginId', 'garam.demo');
    await submit();
    const account = temple + ' button[aria-label="garam.demo 계정 삭제"]';
    await waitFor(account);
    await step('다른 아이디로 등록하면 해당 사찰 아래에 계정이 표시됩니다.');
    const remove = temple + ' button[data-variant="ghost"]:not([aria-label])';
    await waitFor(remove + ':disabled');
    await step('소속 계정이 있는 동안에는 사찰 삭제 버튼이 잠깁니다.');

    await click(account);
    await waitForText('로그인 권한이 사라집니다.');
    await step('삭제할 아이디를 확인합니다. 계정을 삭제하면 로그인 권한이 사라집니다.', 2500);
    await submit();
    await waitFor(remove + ':enabled');
    await checkTemple();
    await step('소속 계정을 모두 삭제하면 사찰도 삭제할 수 있습니다.');
    await click(remove);
    await waitForText('사찰을 목록에서 삭제할까요?');
    assert.equal(await run(`document.querySelector('${dialog} strong').textContent`), '가람사');
    await step('사찰명을 한 번 더 확인한 뒤 삭제합니다.');
    await submit();
    await waitForText('가람사', false);
    assert.equal(await run("document.querySelectorAll('#root main section').length"), 2);
    await step('삭제한 사찰은 목록에서 사라집니다.', 2200);
  } finally {
    // The preview's logout navigates the entire document. Restore the signed-out
    // root in place instead so the recording overlay stays mounted.
    await run('window.__closeAdminPreview?.()');
  }
};
