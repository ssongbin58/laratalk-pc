/* =====================================================================
   🗓 오늘 일정·할 일·스레드 리드·메모 — 왼쪽 사이드바
   이 PC의 dashboard.json 을 읽고 고친다. 화면에서 체크·추가·메모하면
   바로 서버(/api/local/dashboard)에 저장되고, 라라나 SB_CustomerCenter 가
   같은 형식으로 밀어 넣어도 그대로 반영된다.
   ===================================================================== */

const dash = {
  doc: null,
  summary: null,
  open: true,
  noteTimer: null,
  noteDirty: false,
  noteError: false,
  noteRevision: 0,
  writes: Promise.resolve(),
  loading: false,
  lastServerAt: 0,
  // 입력 폼은 평소에 접어 두고, 카드 머리의 ＋ 를 눌렀을 때만 펼친다.
  forms: { event: false, task: false, lead: false },
};

const DASH_WEEK = ['일', '월', '화', '수', '목', '금', '토'];

function dashEsc(v) {
  return window.LaraMD ? window.LaraMD.esc(v) : String(v == null ? '' : v);
}

function dashPad(n) {
  return String(n).padStart(2, '0');
}

function dashDayStr(d) {
  const x = d instanceof Date ? d : new Date(d);
  if (isNaN(x.getTime())) return '';
  return x.getFullYear() + '-' + dashPad(x.getMonth() + 1) + '-' + dashPad(x.getDate());
}

function dashToday() {
  return dashDayStr(new Date());
}

function dashAddDays(dayStr, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayStr || ''));
  if (!m) return dashToday();
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  d.setDate(d.getDate() + n);
  return dashDayStr(d);
}

function dashShortDate(dayStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayStr || ''));
  if (!m) return '';
  const today = dashToday();
  if (dayStr === today) return '오늘';
  if (dayStr === dashAddDays(today, 1)) return '내일';
  return Number(m[2]) + '/' + Number(m[3]);
}

function dashDateLabel() {
  const d = new Date();
  return d.getMonth() + 1 + '/' + dashPad(d.getDate()) + ' (' + DASH_WEEK[d.getDay()] + ')';
}

function dashNewId(prefix) {
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
}

/* ── 요약 계산(서버 summary 와 같은 규칙) ─────────────────────────── */

function dashCalcSummary(doc) {
  const today = dashToday();
  const weekEnd = dashAddDays(today, 7);
  const events = Array.isArray(doc && doc.events) ? doc.events : [];
  const tasks = Array.isArray(doc && doc.tasks) ? doc.tasks : [];
  const leads = Array.isArray(doc && doc.leads) ? doc.leads : [];
  const key = (e) => (e.date || '9999-99-99') + ' ' + (e.time || '99:99');
  const todayEvents = events.filter((e) => e && e.date === today).sort((a, b) => key(a).localeCompare(key(b)));
  const upcomingEvents = events
    .filter((e) => e && e.date && e.date !== today && e.date >= today && e.date <= weekEnd)
    .sort((a, b) => key(a).localeCompare(key(b)));
  const openTasks = tasks.filter((t) => t && !t.done);
  return {
    date: today,
    todayEvents,
    upcomingEvents,
    openTasks: openTasks.length,
    dueTodayTasks: openTasks.filter((t) => t.due === today).length,
    openLeads: leads.length,
    next: [...todayEvents, ...upcomingEvents].find((e) => !e.done) || null,
  };
}

/* ── 그리기 ───────────────────────────────────────────────────────── */

function dashRenderHead() {
  const dateEl = document.getElementById('dashDate');
  const sumEl = document.getElementById('dashSum');
  if (dateEl) dateEl.textContent = dashDateLabel();
  const s = dash.summary || dashCalcSummary(dash.doc || {});
  let html = '';
  if (s.next) {
    const when = (s.next.date && s.next.date !== dashToday() ? dashShortDate(s.next.date) + ' ' : '') + (s.next.time || '');
    html +=
      '<span class="dash-pill hot" title="' + dashEsc((when + ' ' + (s.next.title || '')).trim()) + '">' +
      (s.next.done ? '✔ ' : '다음 · ') +
      '<b>' + dashEsc(when.trim()) + '</b>' +
      (when.trim() ? ' ' : '') +
      dashEsc(s.next.title) +
      '</span>';
  } else {
    html += '<span class="dash-pill">오늘 남은 일정 없음</span>';
  }
  if (s.openTasks) {
    html +=
      '<span class="dash-pill' + (s.dueTodayTasks ? ' warn' : '') + '">할 일 ' + s.openTasks +
      (s.dueTodayTasks ? ' · 오늘 ' + s.dueTodayTasks : '') + '</span>';
  }
  if (s.openLeads) html += '<span class="dash-pill">리드 ' + s.openLeads + '</span>';
  if (sumEl) sumEl.innerHTML = html;
}

/** 카드 머리: 제목 · 개수 · ＋(입력 폼 펼치기). 좁은 사이드바에서 버튼이 눌리지 않게 한 줄로 둔다. */
function dashSecHead(label, count, act, open) {
  return (
    '<h4><span>' + label + '</span>' +
    '<span class="h4-right"><span class="n">' + count + '</span>' +
    '<button class="dash-add-btn" type="button" data-act="' + act + '" aria-expanded="' + (open ? 'true' : 'false') + '" title="' + label + ' 추가" aria-label="' + label + ' 추가">＋</button></span></h4>'
  );
}

function dashEventRow(e) {
  const when = (e.date && e.date !== dashToday() ? dashShortDate(e.date) + ' ' : '') + (e.time || '');
  return (
    '<li class="dash-item' + (e.done ? ' done' : '') + '">' +
    '<input type="checkbox" data-toggle="event" data-id="' + dashEsc(e.id) + '"' + (e.done ? ' checked' : '') + ' aria-label="' + dashEsc(e.title) + '">' +
    '<div class="d-main">' +
    (when ? '<span class="d-when">' + dashEsc(when) + '</span>' : '') +
    '<b>' + dashEsc(e.title) + '</b></div>' +
    '<button class="dash-del" data-act="del-event" data-id="' + dashEsc(e.id) + '" type="button" title="지우기">✕</button>' +
    '</li>'
  );
}

function dashTaskRow(t) {
  const late = t.due && !t.done && t.due < dashToday();
  return (
    '<li class="dash-item' + (t.done ? ' done' : '') + '">' +
    '<input type="checkbox" data-toggle="task" data-id="' + dashEsc(t.id) + '"' + (t.done ? ' checked' : '') + ' aria-label="' + dashEsc(t.text) + '">' +
    '<div class="d-main">' +
    (t.due ? '<span class="d-when">' + dashEsc(dashShortDate(t.due)) + '</span>' : '') +
    dashEsc(t.text) +
    (late ? '<span class="d-sub" style="color:var(--red)">기한 지남</span>' : '') +
    '</div>' +
    '<button class="dash-del" data-act="del-task" data-id="' + dashEsc(t.id) + '" type="button" title="지우기">✕</button>' +
    '</li>'
  );
}

function dashLeadRow(l) {
  return (
    '<li class="dash-item">' +
    '<span class="d-main"><b>' + dashEsc(l.handle || '이름 없음') + '</b>' +
    (l.note ? '<span class="d-sub">' + dashEsc(l.note) + '</span>' : '') +
    '</span>' +
    '<button class="dash-del" data-act="del-lead" data-id="' + dashEsc(l.id) + '" type="button" title="지우기">✕</button>' +
    '</li>'
  );
}

function dashRenderBody() {
  const body = document.getElementById('dashBody');
  if (!body) return;
  const doc = dash.doc || { events: [], tasks: [], leads: [], note: '' };
  const today = dashToday();
  const all = Array.isArray(doc.events) ? doc.events.slice() : [];
  all.sort((a, b) => ((a.date || '') + ' ' + (a.time || '99:99')).localeCompare((b.date || '') + ' ' + (b.time || '99:99')));
  const todays = all.filter((e) => e.date === today);
  const later = all.filter((e) => e.date !== today);
  const tasks = Array.isArray(doc.tasks) ? doc.tasks.slice() : [];
  tasks.sort((a, b) => Number(!!a.done) - Number(!!b.done));
  const leads = Array.isArray(doc.leads) ? doc.leads.slice() : [];

  body.hidden = false;
  body.innerHTML =
    '<div class="dash-sec">' +
    dashSecHead('오늘 일정', todays.length, 'form-event', dash.forms.event) +
    '<ul class="dash-list">' + (todays.length ? todays.map(dashEventRow).join('') : '<li class="dash-empty">오늘 일정이 없어요.</li>') + '</ul>' +
    (later.length
      ? '<h4 class="sub"><span>다음 일정</span><span class="n">' + later.length + '</span></h4>' +
        '<ul class="dash-list">' + later.slice(0, 4).map(dashEventRow).join('') + '</ul>'
      : '') +
    (dash.forms.event
      ? '<div class="dash-add">' +
        '<input id="dashEvTitle" maxlength="120" placeholder="일정 내용 (예: 고객 상담)" aria-label="일정 내용">' +
        '<div class="dash-add-row">' +
        '<input id="dashEvDate" type="date" value="' + today + '" aria-label="날짜">' +
        '<input id="dashEvTime" type="time" aria-label="시각">' +
        '</div>' +
        '<div class="dash-add-actions"><button data-act="cancel-event" type="button" class="dash-cancel">닫기</button>' +
        '<button data-act="add-event" type="button" title="일정 추가">추가</button></div>' +
        '</div>'
      : '') +
    '</div>' +
    '<div class="dash-sec">' +
    dashSecHead('할 일', tasks.filter((t) => !t.done).length, 'form-task', dash.forms.task) +
    '<ul class="dash-list">' + (tasks.length ? tasks.map(dashTaskRow).join('') : '<li class="dash-empty">할 일이 없어요.</li>') + '</ul>' +
    (dash.forms.task
      ? '<div class="dash-add">' +
        '<input id="dashTaskText" maxlength="160" placeholder="할 일 (예: 등록증 사진 받기)" aria-label="할 일 내용">' +
        '<div class="dash-add-row">' +
        '<input id="dashTaskDue" type="date" value="' + today + '" aria-label="기한">' +
        '</div>' +
        '<div class="dash-add-actions"><button data-act="cancel-task" type="button" class="dash-cancel">닫기</button>' +
        '<button data-act="add-task" type="button" title="할 일 추가">추가</button></div>' +
        '</div>'
      : '') +
    '</div>' +
    '<div class="dash-sec">' +
    dashSecHead('스레드 리드', leads.length, 'form-lead', dash.forms.lead) +
    '<ul class="dash-list">' + (leads.length ? leads.map(dashLeadRow).join('') : '<li class="dash-empty">챙길 리드가 없어요.</li>') + '</ul>' +
    (dash.forms.lead
      ? '<div class="dash-add">' +
        '<input id="dashLeadHandle" maxlength="60" placeholder="@아이디" aria-label="스레드 아이디">' +
        '<input id="dashLeadNote" maxlength="300" placeholder="메모 (예: 그랜저 문의)" aria-label="리드 메모">' +
        '<div class="dash-add-actions"><button data-act="cancel-lead" type="button" class="dash-cancel">닫기</button>' +
        '<button data-act="add-lead" type="button" title="리드 추가">추가</button></div>' +
        '</div>'
      : '') +
    '</div>' +
    '<div class="dash-sec">' +
    '<h4><span>메모</span><button class="dash-note-save" id="dashNoteSave" data-act="save-note" type="button">💾 저장</button></h4>' +
    '<textarea class="dash-note" id="dashNote" maxlength="2000" aria-label="메모" aria-describedby="dashNoteStatus" placeholder="오늘 챙길 것, 고객 반응, 스레드 소재…"></textarea>' +
    '<div class="dash-note-status" id="dashNoteStatus" role="status" aria-live="polite"></div>' +
    '<div class="dash-foot">체크·메모는 이 PC에 저장됩니다.</div>' +
    '</div>';
  const note = document.getElementById('dashNote');
  if (note) note.value = doc.note || '';
  dashRenderNoteStatus();
}

function dashRender() {
  dash.summary = dashCalcSummary(dash.doc || {});
  dashRenderHead();
  dashRenderBody();
}

/* ── 저장 ─────────────────────────────────────────────────────────── */

function dashPayload(doc) {
  return {
    events: Array.isArray(doc.events) ? doc.events : [],
    tasks: Array.isArray(doc.tasks) ? doc.tasks : [],
    leads: Array.isArray(doc.leads) ? doc.leads : [],
    note: typeof doc.note === 'string' ? doc.note : '',
  };
}

function dashRenderNoteStatus() {
  const status = document.getElementById('dashNoteStatus');
  if (status) {
    status.dataset.state = dash.noteError ? 'error' : dash.noteDirty ? 'dirty' : 'saved';
    status.textContent = !dash.doc ? '불러오는 중…' : dash.noteError ? '저장 실패 · 다시 저장해 주세요' : dash.noteDirty ? '수정 중…' : '저장됨';
  }
  const button = document.getElementById('dashNoteSave');
  if (button) button.disabled = !dash.doc;
}

// 메모와 체크·추가 저장을 순서대로 보내 오래된 요청이 새 메모를 덮지 않게 한다.
function dashWrite(body) {
  const request = dash.writes.then(() => laraApi('/api/local/dashboard', { method: 'POST', body }));
  dash.writes = request.catch(() => {});
  return request.catch(() => ({ ok: false }));
}

function dashAcceptSaved(r, revision, noteOnly = false) {
  if (!r.ok || !r.data || !r.data.dashboard) return false;
  if (revision === dash.noteRevision) {
    dash.noteDirty = false;
    dash.noteError = false;
  }
  const note = dash.doc && dash.doc.note;
  const saved = noteOnly ? { ...dash.doc, note: r.data.dashboard.note } : r.data.dashboard;
  dash.doc = { ...saved, ...(dash.noteDirty ? { note } : {}) };
  dash.summary = dashCalcSummary(dash.doc);
  dash.lastServerAt = Date.now();
  // 메모를 치는 중이면 다시 그리지 않는다(커서가 튀지 않게).
  if (noteOnly || (document.activeElement && document.activeElement.id === 'dashNote')) dashRenderHead();
  else dashRender();
  const input = document.getElementById('dashNote');
  if (noteOnly && input && document.activeElement !== input) input.value = dash.doc.note || '';
  dashRenderNoteStatus();
  return true;
}

async function dashCommit(next, label) {
  const revision = dash.noteRevision;
  dash.doc = next;
  dashRender();
  const r = await dashWrite({ dashboard: dashPayload(next) });
  if (dashAcceptSaved(r, revision)) {
    if (label) showToast(label);
  } else {
    showToast('요약판을 저장하지 못했어요' + (r.data && r.data.error ? ' · ' + r.data.error : ''));
  }
}

function dashNoteChanged(value) {
  if (!dash.doc) return;
  dash.doc.note = value;
  dash.noteRevision++;
  dash.noteDirty = true;
  dash.noteError = false;
  dashRenderNoteStatus();
  clearTimeout(dash.noteTimer);
  dash.noteTimer = setTimeout(() => dashSaveNote(false), 700);
}

async function dashSaveNote(manual) {
  clearTimeout(dash.noteTimer);
  dash.noteTimer = null;
  if (!dash.doc || (!manual && !dash.noteDirty)) return;
  const revision = dash.noteRevision;
  const r = await dashWrite({ note: dash.doc.note || '' });
  if (dashAcceptSaved(r, revision, true)) {
    if (manual && revision === dash.noteRevision) showToast('메모를 저장했어요');
  } else {
    if (revision === dash.noteRevision) {
      dash.noteDirty = true;
      dash.noteError = true;
      dashRenderNoteStatus();
    }
    showToast('메모를 저장하지 못했어요');
  }
}

function dashAct(act, id) {
  if (act === 'save-note') return dashSaveNote(true);
  const doc = dash.doc || { events: [], tasks: [], leads: [], note: '' };
  const next = {
    events: (doc.events || []).slice(),
    tasks: (doc.tasks || []).slice(),
    leads: (doc.leads || []).slice(),
    note: doc.note || '',
  };
  // 입력 폼 펼치기/접기 — 서버에 보내지 않고 화면만 바꾼다.
  const formKey = act === 'form-event' ? 'event' : act === 'form-task' ? 'task' : act === 'form-lead' ? 'lead' : '';
  if (formKey) {
    dash.forms[formKey] = !dash.forms[formKey];
    dashRenderBody();
    if (dash.forms[formKey]) {
      const el = document.getElementById(formKey === 'event' ? 'dashEvTitle' : formKey === 'task' ? 'dashTaskText' : 'dashLeadHandle');
      if (el) el.focus();
    }
    return;
  }
  const cancelKey = act === 'cancel-event' ? 'event' : act === 'cancel-task' ? 'task' : act === 'cancel-lead' ? 'lead' : '';
  if (cancelKey) {
    dash.forms[cancelKey] = false;
    dashRenderBody();
    return;
  }
  if (act === 'del-event') {
    next.events = next.events.filter((e) => e.id !== id);
    return dashCommit(next, '일정을 지웠어요');
  }
  if (act === 'del-task') {
    next.tasks = next.tasks.filter((t) => t.id !== id);
    return dashCommit(next, '할 일을 지웠어요');
  }
  if (act === 'del-lead') {
    next.leads = next.leads.filter((l) => l.id !== id);
    return dashCommit(next, '리드를 지웠어요');
  }
  if (act === 'add-event') {
    const titleEl = document.getElementById('dashEvTitle');
    const dateEl = document.getElementById('dashEvDate');
    const timeEl = document.getElementById('dashEvTime');
    const title = titleEl ? titleEl.value.trim() : '';
    if (!title) {
      if (titleEl) titleEl.focus();
      showToast('일정 내용을 먼저 적어 주세요');
      return;
    }
    next.events.push({
      id: dashNewId('ev'),
      date: (dateEl && dateEl.value) || dashToday(),
      time: (timeEl && timeEl.value) || '',
      title: title,
      done: false,
      source: 'local',
    });
    dash.forms.event = false;
    return dashCommit(next, '일정을 넣었어요');
  }
  if (act === 'add-task') {
    const textEl = document.getElementById('dashTaskText');
    const dueEl = document.getElementById('dashTaskDue');
    const text = textEl ? textEl.value.trim() : '';
    if (!text) {
      if (textEl) textEl.focus();
      showToast('할 일을 먼저 적어 주세요');
      return;
    }
    next.tasks.push({ id: dashNewId('tk'), text: text, done: false, due: (dueEl && dueEl.value) || dashToday() });
    dash.forms.task = false;
    return dashCommit(next, '할 일을 넣었어요');
  }
  if (act === 'add-lead') {
    const handleEl = document.getElementById('dashLeadHandle');
    const noteEl = document.getElementById('dashLeadNote');
    const handle = handleEl ? handleEl.value.trim() : '';
    const note = noteEl ? noteEl.value.trim() : '';
    if (!handle && !note) {
      if (handleEl) handleEl.focus();
      showToast('아이디나 메모를 적어 주세요');
      return;
    }
    next.leads.push({ id: dashNewId('ld'), handle: handle, note: note, date: dashToday() });
    dash.forms.lead = false;
    return dashCommit(next, '리드를 넣었어요');
  }
  if (act === 'refresh') {
    dashLoad(true);
  }
}

function dashToggle(kind, id, done) {
  const doc = dash.doc || { events: [], tasks: [], leads: [], note: '' };
  const key = kind === 'event' ? 'events' : kind === 'task' ? 'tasks' : null;
  if (!key) return;
  const next = {
    events: (doc.events || []).slice(),
    tasks: (doc.tasks || []).slice(),
    leads: (doc.leads || []).slice(),
    note: doc.note || '',
  };
  next[key] = next[key].map((item) => (item.id === id ? { ...item, done: !!done } : item));
  dashCommit(next, done ? '체크했어요' : '체크를 풀었어요');
}

/* 사이드바에서는 요약판이 늘 펼쳐져 있다(옛 접기 버튼 호환용). */
function dashToggleOpen(force) {
  dash.open = true;
  dashRenderHead();
  dashRenderBody();
}

/* ── 서버와 연결 ─────────────────────────────────────────────────── */

async function dashLoad(manual) {
  if (dash.loading) return;
  dash.loading = true;
  const r = await laraApi('/api/local/dashboard');
  dash.loading = false;
  if (r.ok && r.data && r.data.dashboard) {
    dash.doc = { ...r.data.dashboard, ...(dash.noteDirty ? { note: dash.doc.note } : {}) };
    dash.summary = dashCalcSummary(dash.doc);
    dashRender();
    if (manual) showToast('오늘 일정을 새로 불러왔어요');
  } else if (manual) {
    showToast('오늘 일정을 불러오지 못했어요');
  }
}

/** 다른 곳(라라·SB_CustomerCenter)이나 다른 창에서 바뀐 값이 SSE 로 온다. */
function dashOnServer(doc) {
  if (!doc || typeof doc !== 'object') return;
  // 방금 내가 저장한 것이면 그대로 둔다.
  if (Date.now() - dash.lastServerAt < 800) return;
  dash.doc = { ...doc, ...(dash.noteDirty ? { note: dash.doc.note } : {}) };
  const active = document.activeElement;
  dash.summary = dashCalcSummary(dash.doc);
  dashRenderHead();
  if (!active || (active.id !== 'dashNote' && !/^dash(Ev|Task|Lead)/.test(active.id || ''))) dashRenderBody();
  dashRenderNoteStatus();
}

function dashBind() {
  const bar = document.getElementById('dashBar');
  if (!bar || bar.dataset.bound === '1') return;
  bar.dataset.bound = '1';
  bar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    e.preventDefault();
    dashAct(btn.dataset.act, btn.dataset.id);
  });
  bar.addEventListener('change', (e) => {
    const cb = e.target.closest('input[data-toggle]');
    if (!cb) return;
    dashToggle(cb.dataset.toggle, cb.dataset.id, cb.checked);
  });
  bar.addEventListener('input', (e) => {
    if (e.target && e.target.id === 'dashNote') dashNoteChanged(e.target.value);
  });
  // Enter 로도 바로 추가 (한글 조합 중 Enter 는 조합 확정에 맡긴다)
  bar.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    const id = e.target && e.target.id;
    const act = id === 'dashEvTitle' || id === 'dashEvDate' || id === 'dashEvTime' ? 'add-event'
      : id === 'dashTaskText' || id === 'dashTaskDue' ? 'add-task'
      : id === 'dashLeadHandle' || id === 'dashLeadNote' ? 'add-lead' : '';
    if (!act) return;
    e.preventDefault();
    dashAct(act);
  });
}

function dashInit() {
  dash.open = true;
  dashBind();
  dashRenderHead();
  dashRenderBody();
  dashLoad(false);
}

dashInit();
