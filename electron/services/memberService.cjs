const { isDeepStrictEqual } = require('node:util');

// 최근발송일은 useMembers가 이력에서 계산하는 표시값이다. 그 외 동적 엑셀
// 열은 문자 매크로로 쓸 수 있으므로 전화번호뿐 아니라 행 전체를 비교한다.
function storedFields(member) {
  const { 최근발송일, ...fields } = member;
  return fields;
}

// 화면에만 누락 여부를 표시한다. 원본 행과 내보내기용 자료는 바꾸지 않는다.
function forDisplay(member) {
  const empty = value => !String(value ?? '').trim() || String(value).trim() === '-';
  const hasMonthColumn = member.source === 'mdb' || Object.hasOwn(member, '최종납부월') || Object.hasOwn(member, '납부만료월');
  if (hasMonthColumn && empty(member['최종납부월']) && empty(member['납부만료월'])
    && empty(member['상태']) && (empty(member.status) || member.status === '활동')) {
    return { ...member, status: '납부월 확인' };
  }
  return member;
}

module.exports = function setupMemberService(ipcMain, memberRepository, beforeChange = () => {}, reader) {
  function validateTargets(targets) {
    if (!Array.isArray(targets) || !targets.length) throw new Error('선택한 회원이 없습니다.');
    const seen = new Set();
    for (const target of targets) {
      const id = target?.index;
      if (!Number.isSafeInteger(id) || seen.has(id)) {
        throw new Error('선택한 회원을 확인할 수 없습니다. 명단에서 다시 선택해 주세요.');
      }
      seen.add(id);
      const current = memberRepository.getMemberById(id);
      if (!current || (!isDeepStrictEqual(storedFields(current), storedFields(target))
        && !isDeepStrictEqual(storedFields(forDisplay(current)), storedFields(target)))) {
        throw new Error('선택한 회원 정보가 변경되었거나 삭제되었습니다. 최신 명단에서 다시 선택해 주세요.');
      }
    }
  }

  ipcMain.handle('add-members', (_event, payload) => {
    beforeChange();
    // 전체 교체는 MDB 설정 복구를 함께 처리하는 activate-excel-source에서만 허용한다.
    if (payload?.mode && payload.mode !== 'append') {
      throw new Error('명단을 교체하려면 엑셀 불러오기를 사용해 주세요.');
    }
    const newMembers = Array.isArray(payload) ? payload : payload?.data;
    if (!Array.isArray(newMembers)) throw new Error('추가할 회원 명단이 올바르지 않습니다.');
    memberRepository.addMembers(newMembers, 'append');
    return true;
  });

  ipcMain.handle('delete-members', (_event, items, options) => {
    // Report a rejected write before validation separately from stale selections.
    try { beforeChange(); }
    catch (error) {
      return { blocked: true, message: error.message || '잠시 후 다시 시도해 주세요.' };
    }
    validateTargets(items);
    return memberRepository.deleteMembers(items, { summaryOnly: options?.summaryOnly === true });
  });

  ipcMain.handle('load-members', () => {
    return memberRepository.loadAll();
  });

  ipcMain.handle('get-members-page', (_event, options) => {
    const display = page => ({ ...page, members: page.members.map(forDisplay) });
    if (reader) return reader.run('getMembersPage', options).then(display);
    return display(memberRepository.getMembersPage(options));
  });

  ipcMain.handle('get-location-stats', (_event, options) => {
    return reader ? reader.run('getLocationStats', options) : memberRepository.getLocationStats(options);
  });

  return { validateTargets };
};
