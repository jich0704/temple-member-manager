const { locateStorage, prepareStorage } = require('./templeStorage.cjs');

// Firestore가 토큰과 읽기 권한을 검증한다. 렌더러가 전달한 사찰 ID로 바로 DB를 열지 않는다.
async function verifyAccount({ uid, templeId, token, local }, { projectId, allowLocal, fetch }) {
  if (local && allowLocal && typeof uid === 'string' && uid.startsWith('local-')) {
    return { templeId: uid, local: true };
  }
  if (local || !projectId || !token || !uid || !templeId) throw new Error('로그인 정보를 확인해 주세요.');
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  if (claims.sub !== uid || claims.aud !== projectId || claims.masterAdmin) throw new Error('계정 정보가 일치하지 않습니다.');
  async function getProfile(id) {
    const response = await fetch(
      'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(projectId)
        + '/databases/(default)/documents/temples/' + encodeURIComponent(id),
      { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(15000), redirect: 'error' },
    );
    if (!response.ok) throw new Error('사찰 계정 권한을 확인하지 못했습니다.');
    return (await response.json()).fields;
  }
  const profile = await getProfile(uid);
  if (!profile?.isActive?.booleanValue || profile.retired?.booleanValue || profile.accountDeletedAt?.timestampValue ||
      profile.creationPending?.booleanValue || profile.kind?.stringValue === 'temple' || profile.templeDeletedAt ||
      profile.deletionPending?.booleanValue || (profile.templeId?.stringValue ?? uid) !== templeId) {
    throw new Error('사찰 소속이 변경되었거나 비활성화된 계정입니다.');
  }
  const temple = uid === templeId ? profile : await getProfile(templeId);
  if (!temple || temple.templeDeletedAt) throw new Error('삭제된 사찰입니다.');
  return {
    reissuedUid: profile.replaces?.stringValue || profile.reviewSms?.booleanValue ? uid : undefined,
    templeId, name: temple.templeName?.stringValue || templeId, local: false,
    electronicLabel: temple.features?.mapValue?.fields?.electronicLabel?.booleanValue === true,
  };
}

function registerTempleSessions({ ipcMain, root, verify, choose, initialize, mount, trusted, smsTransport }) {
  let active;
  function close(sender) {
    if (!active || (sender && active.sender !== sender)) return;
    const previous = active;
    active = undefined;
    for (const channel of previous.channels) ipcMain.removeHandler(channel);
    previous.dispose?.();
    return previous.presence?.close();
  }

  ipcMain.handle('close-temple', (event, id) => {
    if (id === active?.id) {
      const closing = close(event.sender);
      if (closing) return Promise.race([closing, new Promise(resolve => setTimeout(resolve, 1200))]);
    }
  });
  ipcMain.handle('open-temple', async (event, id, credentials) => {
    if (!trusted(event) || !id) throw new Error('앱에서 다시 로그인해 주세요.');
    close();
    const session = { id, sender: event.sender, channels: new Set() };
    active = session;
    try {
      const account = await verify(credentials);
      if (active !== session) return false;
      const { templeId, local } = account;
      const location = locateStorage(root, templeId, local);
      require('./memberJobs.cjs').assertReady(location.directory);
      const choice = location.needsChoice ? await choose(account, location.exists) : 'empty';
      if (active !== session) return false;
      if (!choice) {
        close();
        return false;
      }
      const directory = prepareStorage(root, templeId, local, choice, initialize);
      const scopedIpc = {
        reissuedUid: account.reissuedUid,
        sessionId: id,
        electronicLabel: account.electronicLabel === true,
        onLabelChange(callback) { session.changeLabels = callback; },
        removeHandler(channel) {
          if (active === session && session.channels.delete(channel)) ipcMain.removeHandler(channel);
        },
        handle(channel, handler) {
          ipcMain.handle(channel, (request, lease, ...args) => {
            if (active !== session || request.sender !== session.sender || lease !== id || !trusted(request)) {
              throw new Error('로그인 세션이 변경되었습니다.');
            }
            return handler(request, ...args);
          });
          session.channels.add(channel);
        },
      };
      let smsToken = credentials.token;
      scopedIpc.handle('refresh-sms-token', (_, token) => { smsToken = token; });
      if (!local) {
        if (smsTransport) {
          const { deviceCode } = require('./autoSmsCloud.cjs');
          scopedIpc.smsCloud = {
            projectId:smsTransport.projectId, templeId,
            active:()=>active===session,
            code:()=>deviceCode(root,templeId,smsTransport.safeStorage),
            request:(url,options)=>smsTransport.fetch(url,{...options,headers:{
              Authorization:'Bearer '+smsToken,'Content-Type':'application/json',
            }}),
          };
        }
        // Never rely on the renderer's network indicator or a cached role for a paid action.
        scopedIpc.authorizeSms = async () => {
          if (active !== session) return false;
          try {
            const verified = await verify({ uid: credentials.uid, templeId, token: smsToken });
            return active === session && verified?.templeId === templeId && !verified.local;
          } catch { return false; }
        };
      }
      scopedIpc.handle('electronic-label-enabled', () => scopedIpc.electronicLabel);
      let version = 0;
      scopedIpc.handle('refresh-label-access', async (_, token) => {
        const current = ++version;
        // A renderer may disable access, but only a fresh server check can enable it.
        const checked = token ? await verify({ uid: credentials.uid, templeId, local, token }) : null;
        if (session !== active || current !== version) return false;
        const enabled = checked?.templeId === templeId && checked.electronicLabel === true;
        if (enabled !== scopedIpc.electronicLabel) {
          session.changeLabels(enabled);
          scopedIpc.electronicLabel = enabled;
        }
        return enabled;
      });
      session.dispose = mount(scopedIpc, directory);
      if (scopedIpc.smsCloud && smsTransport.version) {
        session.presence = require('./pcPresence.cjs').startPresence(scopedIpc.smsCloud,
          credentials.uid, smsTransport.version, smsTransport.hostname);
        scopedIpc.handle('reply-pc-check', (_, checkId) => session.presence.reply(checkId));
      }
      return true;
    } catch (error) {
      if (active === session) close();
      throw error;
    }
  });
  return close;
}

module.exports = { verifyAccount, registerTempleSessions };
