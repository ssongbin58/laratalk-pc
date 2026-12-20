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
  const previous = dash.doc;
  const revision = dash.noteRevision;
  dash.doc = next;
  dashRender();
  const r = await dashWrite({ dashboard: dashPayload(next) });
  if (dashAcceptSaved(r, revision)) {
    if (label) showToast(label);
    return true;
  } else {
    if (dash.doc === next) {
      dash.doc = { ...(previous || { events: [], tasks: [], leads: [], note: '' }), ...(dash.noteDirty ? { note: dash.doc.note } : {}) };
      dashRender();
    }
    showToast('요약판을 저장하지 못했어요' + (r.data && r.data.error ? ' · ' + r.data.error : ''));
    return false;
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

/* =====================================================================
   📁 작업 보관함 — 이 PC 데이터 폴더(work-archive.json)에 보관한다
   · 라라 말풍선·카드의 [📌 보관](partial-chat.js) → window.LaraArchive.save
   · 사이드바 [＋ 새 작업]으로 직접 제목·내용을 적어 담기
   · 항목을 누르면 크게 읽고 복사·고치기·지우기 (#archViewer)
   ===================================================================== */

const arch = {
  doc: null,
  loading: false,
  form: false,
  viewId: '',
  editing: false,
  lastServerAt: 0,
  keysBound: false,
};

function archItems() {
  return arch.doc && Array.isArray(arch.doc.items) ? arch.doc.items : null;
}

function archFind(id) {
  const key = String(id == null ? '' : id);
  if (!key) return null;
  return (archItems() || []).find((it) => String(it.id) === key) || null;
}

/** 목록에 보여 줄 시각 — '오늘 17:20' · '12/9 09:05' */
function archWhen(at) {
  const d = new Date(String(at || ''));
  if (isNaN(d.getTime())) return '';
  const time = dashPad(d.getHours()) + ':' + dashPad(d.getMinutes());
  const day = dashShortDate(dashDayStr(d));
  return day ? day + ' ' + time : time;
}

/** 본문 한 줄에서 마크다운 표시를 걷어 낸다(서버 lib/work-archive.mjs 와 같은 규칙). */
function archCleanLine(line) {
  let s = String(line == null ? '' : line).trim();
  if (!s) return '';
  s = s.replace(/^#{1,6}\s*/, '');
  s = s.replace(/^>\s*/, '');
  s = s.replace(/^[-*•·]\s+/, '');
  s = s.replace(/^\d{1,2}[.)]\s+/, '');
  s = s.replace(/\*\*/g, '').replace(/`/g, '');
  return s.replace(/\s+/g, ' ').trim();
}

function archLines(text) {
  const out = [];
  for (const raw of String(text == null ? '' : text).split(/\r?\n/)) {
    const s = archCleanLine(raw);
    if (!s) continue;
    if (/^[-=_*~]{3,}$/.test(s)) continue;
    out.push(s);
  }
  return out;
}

function archShorten(s, n) {
  const v = String(s == null ? '' : s).trim();
  return v.length > n ? v.slice(0, n - 1).trimEnd() + '…' : v;
}

/** 첫 줄 → 제목 (카드는 물음/제목이 본문 앞에 붙어 온다). */
function archTitleFrom(text) {
  const first = archLines(text)[0];
  return first ? archShorten(first, 60) : '작업';
}

/** 제목 밑에 작게 붙는 요약 — 제목 다음 줄. */
function archSummaryFrom(text, title) {
  const rows = archLines(text);
  const t = String(title == null ? '' : title);
  return archShorten(rows.find((s, i) => i > 0 && s !== t) || '', 80);
}

function archSourceLabel(source) {
  if (source === 'card') return '카드에서 보관';
  if (source === 'bubble') return '말풍선에서 보관';
  return '직접 쓴 작업';
}

function archRender() {
  const list = document.getElementById('archList');
  const countEl = document.getElementById('archCount');
  const newBtn = document.getElementById('archNewBtn');
  if (newBtn) newBtn.setAttribute('aria-expanded', arch.form ? 'true' : 'false');
  const items = archItems();
  if (countEl) countEl.textContent = items ? String(items.length) : '…';
  if (!list) return;
  if (!items) {
    list.innerHTML = '<div class="arch-empty">불러오는 중…</div>';
    return;
  }
  if (!items.length) {
    list.innerHTML = '<div class="arch-empty">보관한 작업이 없어요.<br>말풍선의 📌 보관을 누르거나 ＋ 새 작업으로 담아 두세요.</div>';
    return;
  }
  list.innerHTML = items
    .map((it) => {
      const sub = [archWhen(it.created_at), archSummaryFrom(it.body, it.title)].filter(Boolean).join(' · ');
      return (
        '<div class="arch-item" data-id="' + dashEsc(it.id) + '">' +
        '<button class="arch-open" type="button" data-act="arch-open" data-id="' + dashEsc(it.id) + '" title="크게 읽고 복사">' +
        '<b>' + dashEsc(it.title) + '</b>' +
        (sub ? '<span class="arch-sub">' + dashEsc(sub) + '</span>' : '') +
        '</button>' +
        '<button class="arch-del" type="button" data-act="arch-del" data-id="' + dashEsc(it.id) + '" title="보관함에서 지우기" aria-label="보관함에서 지우기">✕</button>' +
        '</div>'
      );
    })
    .join('');
}

function archAccept(doc) {
  if (!doc || !Array.isArray(doc.items)) return false;
  arch.doc = doc;
  arch.lastServerAt = Date.now();
  archRender();
  if (arch.viewId && !archFind(arch.viewId)) archClose();
  return true;
}

function archSetForm(open) {
  arch.form = !!open;
  const form = document.getElementById('archForm');
  if (form) form.hidden = !arch.form;
  archRender();
  if (arch.form) {
    const input = document.getElementById('archTitle');
    if (input) input.focus();
  }
}

/* ── 크게 읽기 팝업 ────────────────────────────────────────────────── */

function archViewerEl() {
  return document.getElementById('archViewer');
}

function archFillViewer(it) {
  const titleEl = document.getElementById('archViewTitle');
  const metaEl = document.getElementById('archViewMeta');
  const bodyEl = document.getElementById('archViewBody');
  if (titleEl) titleEl.textContent = (it && it.title) || '작업';
  if (metaEl) metaEl.textContent = [archWhen(it && it.created_at), archSourceLabel(it && it.source)].filter(Boolean).join(' · ');
  if (bodyEl) {
    if (typeof laraMarkdown === 'function') bodyEl.innerHTML = laraMarkdown((it && it.body) || '', {});
    else bodyEl.textContent = (it && it.body) || '';
    bodyEl.scrollTop = 0;
  }
}

function archViewMode() {
  arch.editing = false;
  const bodyEl = document.getElementById('archViewBody');
  const actsEl = document.getElementById('archViewActs');
  const formEl = document.getElementById('archEditForm');
  if (bodyEl) bodyEl.hidden = false;
  if (actsEl) actsEl.hidden = false;
  if (formEl) formEl.hidden = true;
}

function archOpen(id) {
  const it = archFind(id);
  if (!it) {
    showToast('보관한 작업을 찾지 못했어요');
    return false;
  }
  arch.viewId = String(it.id);
  archFillViewer(it);
  archViewMode();
  const viewer = archViewerEl();
  if (viewer) viewer.classList.add('open');
  return true;
}

function archClose() {
  const viewer = archViewerEl();
  if (viewer) viewer.classList.remove('open');
  arch.viewId = '';
  archViewMode();
}

function archEditStart() {
  const it = archFind(arch.viewId);
  if (!it) return;
  const titleEl = document.getElementById('archEditTitle');
  const bodyEl = document.getElementById('archEditBody');
  if (titleEl) titleEl.value = it.title || '';
  if (bodyEl) bodyEl.value = it.body || '';
  const viewBody = document.getElementById('archViewBody');
  const actsEl = document.getElementById('archViewActs');
  const formEl = document.getElementById('archEditForm');
  if (viewBody) viewBody.hidden = true;
  if (actsEl) actsEl.hidden = true;
  if (formEl) formEl.hidden = false;
  arch.editing = true;
  if (titleEl) titleEl.focus();
}

function archCancelEdit() {
  const it = archFind(arch.viewId);
  if (!it) {
    archClose();
    return;
  }
  archFillViewer(it);
  archViewMode();
}

/* ── 서버와 주고받기 ──────────────────────────────────────────────── */

/** 말풍선·카드의 [📌 보관] — 첫 줄을 제목으로 담는다. */
async function archQuickSave(text, source) {
  const body = String(text == null ? '' : text).trim();
  if (!body) {
    showToast('보관할 내용이 없어요');
    return false;
  }
  return archPost(archTitleFrom(body), body, source || 'bubble');
}

async function archPost(title, body, source) {
  const r = await laraApi('/api/archive', { method: 'POST', body: { title: title, body: body, source: source } });
  if (r.ok && r.data && archAccept(r.data.archive)) {
    showToast(r.data.duplicate ? '이미 작업 보관함에 있어요' : '작업 보관함에 저장했어요');
    return true;
  }
  showToast('보관하지 못했어요' + (r.data && r.data.error ? ' · ' + r.data.error : ''));
  return false;
}

async function archSaveNew() {
  const titleEl = document.getElementById('archTitle');
  const bodyEl = document.getElementById('archBody');
  const title = titleEl ? titleEl.value.trim() : '';
  const body = bodyEl ? bodyEl.value.trim() : '';
  if (!body) {
    if (bodyEl) bodyEl.focus();
    showToast('내용을 먼저 적어 주세요');
    return;
  }
  const ok = await archPost(title, body, 'manual');
  if (ok) {
    if (titleEl) titleEl.value = '';
    if (bodyEl) bodyEl.value = '';
    archSetForm(false);
  }
}

async function archSaveEdit() {
  const it = archFind(arch.viewId);
  if (!it) return;
  const titleEl = document.getElementById('archEditTitle');
  const bodyEl = document.getElementById('archEditBody');
  const title = titleEl ? titleEl.value.trim() : '';
  const body = bodyEl ? bodyEl.value.trim() : '';
  if (!body) {
    if (bodyEl) bodyEl.focus();
    showToast('내용은 비울 수 없어요');
    return;
  }
  const r = await laraApi('/api/archive/' + encodeURIComponent(it.id), { method: 'PUT', body: { title: title, body: body } });
  if (r.ok && r.data && archAccept(r.data.archive)) {
    showToast('고쳐서 저장했어요');
    archOpen(it.id);
    return;
  }
  showToast('저장하지 못했어요' + (r.data && r.data.error ? ' · ' + r.data.error : ''));
}

async function archDelete(id) {
  const it = archFind(id);
  if (!it) return;
  const ok = window.confirm('보관함에서 지울까요?\n\n' + (it.title || '작업') + '\n\n지운 작업은 되돌릴 수 없어요.');
  if (!ok) return;
  const r = await laraApi('/api/archive/' + encodeURIComponent(it.id), { method: 'DELETE' });
  if (r.ok && r.data && archAccept(r.data.archive)) {
    if (String(arch.viewId) === String(it.id)) archClose();
    showToast('보관함에서 지웠어요');
    return;
  }
  showToast('지우지 못했어요' + (r.data && r.data.error ? ' · ' + r.data.error : ''));
}

function archCopyView() {
  const it = archFind(arch.viewId);
  if (!it) return;
  if (typeof laraCopyText === 'function') laraCopyText(it.body, '작업을 복사했어요');
}

async function archLoad(manual) {
  if (arch.loading) return;
  arch.loading = true;
  const r = await laraApi('/api/archive');
  arch.loading = false;
  if (r.ok && r.data && r.data.archive) {
    arch.doc = r.data.archive;
    archRender();
    if (manual) showToast('작업 보관함을 새로 불러왔어요');
  } else if (manual) {
    showToast('작업 보관함을 불러오지 못했어요');
  } else if (!arch.doc && document.getElementById('archList')) {
    // 서버가 아직 뜨는 중이거나 잠깐 실패하면 3초 뒤에 한 번 더 읽는다(화면이 있을 때만).
    setTimeout(() => {
      if (!arch.doc) archLoad(false);
    }, 3000);
  }
}

/** 다른 창에서 보관·삭제하면 SSE 로 바로 반영한다. */
function archOnServer(doc) {
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.items)) return;
  if (Date.now() - arch.lastServerAt < 800) return;
  arch.doc = doc;
  archRender();
  if (arch.viewId && !archFind(arch.viewId)) archClose();
}

function archAct(act, id) {
  if (act === 'arch-form') return archSetForm(!arch.form);
  if (act === 'arch-cancel') return archSetForm(false);
  if (act === 'arch-save-new') return archSaveNew();
  if (act === 'arch-open') return archOpen(id);
  if (act === 'arch-del' || act === 'arch-del-view') return archDelete(id || arch.viewId);
  if (act === 'arch-close') return archClose();
  if (act === 'arch-copy') return archCopyView();
  if (act === 'arch-edit') return archEditStart();
  if (act === 'arch-save-edit') return archSaveEdit();
  if (act === 'arch-cancel-edit') return archCancelEdit();
}

function archBind() {
  const bar = document.getElementById('archBar');
  if (bar && bar.dataset.bound !== '1') {
    bar.dataset.bound = '1';
    bar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      e.preventDefault();
      archAct(btn.dataset.act, btn.dataset.id);
    });
    // 한글 조합 중 Enter 는 조합 확정에 맡기고, 제목칸의 확정 Enter 로 바로 보관한다.
    // (내용칸은 Enter 가 줄바꿈 — 저장은 Ctrl+Enter)
    bar.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      const id = e.target && e.target.id;
      if (id === 'archTitle') {
        e.preventDefault();
        archSaveNew();
        return;
      }
      if (id === 'archBody' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        archSaveNew();
      }
    });
  }
  const viewer = archViewerEl();
  if (viewer && viewer.dataset.bound !== '1') {
    viewer.dataset.bound = '1';
    viewer.addEventListener('click', (e) => {
      if (e.target === viewer) {
        archClose();
        return;
      }
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      e.preventDefault();
      archAct(btn.dataset.act, btn.dataset.id);
    });
  }
  if (!arch.keysBound) {
    arch.keysBound = true;
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const v = archViewerEl();
      if (!v || !v.classList.contains('open')) return;
      if (arch.editing) archCancelEdit();
      else archClose();
    });
  }
}

function archInit() {
  archBind();
  archRender();
  archLoad(false);
}

/* 말풍선·카드(partial-chat.js)가 부르는 문 */
window.LaraArchive = { save: archQuickSave, open: archOpen, refresh: () => archLoad(true) };

archInit();
