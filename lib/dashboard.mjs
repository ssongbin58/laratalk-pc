// 오늘 일정·리드 요약판(`%USERPROFILE%\.laratalk-pc\dashboard.json`)의 형식과 정리 규칙.
//   · 화면에서 체크·메모하면 화면이 이 형식 그대로 서버에 보낸다.
//   · SB_CustomerCenter 나 라라가 같은 형식으로 밀어 넣어도 되도록, 들어온 값을 여기서 검사해 다듬는다.
//   · 외부 패키지 없이 순수 함수만 둔다(단위 검증이 쉽도록).

export const DASHBOARD_VERSION = 1;

const LIMITS = {
  events: 100,
  tasks: 200,
  leads: 100,
  title: 120,
  note: 300,
  handle: 60,
  taskText: 160,
  memo: 2000,
  due: 10,
};

function pad(n) {
  return String(n).padStart(2, '0');
}

/** YYYY-MM-DD (이 PC 의 현지 날짜). */
export function dateStr(d = new Date()) {
  const x = d instanceof Date ? d : new Date(d);
  if (isNaN(x.getTime())) return '';
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

/** YYYY-MM-DD 에 n일을 더한 날짜 문자열. */
export function addDays(dayStr, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayStr || ''));
  if (!m) return '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  d.setDate(d.getDate() + n);
  return dateStr(d);
}

function cut(v, n) {
  const s = String(v == null ? '' : v).trim();
  return s.length > n ? s.slice(0, n) : s;
}

function isDate(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ''));
  if (!m) return false;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return dateStr(d) === String(v);
}

function isTime(v) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || ''));
}

function newId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 처음 한 번 깔아 두는 값 — 비어 있다.
 *   · 이 앱은 공개 저장소에서 내려받아 쓰므로 개인 일정·고객 이름·스레드 아이디를
 *     코드에 넣지 않는다. 오늘 일정은 화면에서 직접 적거나, SB_CustomerCenter·라라가
 *     /api/local/dashboard 로 밀어 넣는다(형식은 README 참고).
 */
export function seedDashboard(now = new Date()) {
  return {
    version: DASHBOARD_VERSION,
    updated_at: new Date().toISOString(),
    events: [],
    tasks: [],
    leads: [],
    note: '',
  };
}

function cleanEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = cut(raw.title, LIMITS.title);
  if (!title) return null;
  return {
    id: cut(raw.id, 64) || newId('ev'),
    date: isDate(raw.date) ? String(raw.date) : '',
    time: isTime(raw.time) ? String(raw.time) : '',
    title,
    done: raw.done === true,
    source: cut(raw.source, 20) || 'local',
  };
}

function cleanTask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const text = cut(raw.text, LIMITS.taskText);
  if (!text) return null;
  return {
    id: cut(raw.id, 64) || newId('tk'),
    text,
    done: raw.done === true,
    due: isDate(raw.due) ? String(raw.due) : '',
  };
}

function cleanLead(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const handle = cut(raw.handle, LIMITS.handle);
  const note = cut(raw.note, LIMITS.note);
  if (!handle && !note) return null;
  return {
    id: cut(raw.id, 64) || newId('ld'),
    handle,
    note,
    date: isDate(raw.date) ? String(raw.date) : '',
    stage: ['new', 'consulting', 'quote', 'won'].includes(raw.stage) ? raw.stage : 'new',
    source: cut(raw.source, 40) || '',
  };
}

function cleanList(list, fn, limit) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const v = fn(item);
    if (v) out.push(v);
    if (out.length >= limit) break;
  }
  return out;
}

/** 들어온 문서를 이 형식으로 다듬는다. 배열·글자 수 상한을 넘는 값은 잘라 낸다. */
export function sanitizeDashboard(raw, now = new Date()) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    version: DASHBOARD_VERSION,
    updated_at: new Date().toISOString(),
    events: cleanList(src.events, cleanEvent, LIMITS.events),
    tasks: cleanList(src.tasks, cleanTask, LIMITS.tasks),
    leads: cleanList(src.leads, cleanLead, LIMITS.leads),
    note: cut(src.note, LIMITS.memo),
  };
}

/**
 * 일부만 들어온 갱신을 기존 문서에 얹는다.
 *   · 배열(events/tasks/leads)이 오면 그 배열로 통째로 바꾼다(화면이 늘 전체 목록을 보낸다).
 *   · note 만 오면 메모만 바뀐다.
 *   · id 가 같은 항목은 기존 것을 대체한다(체크 표시가 그대로 남는다).
 */
export function mergeDashboard(prev, patch, now = new Date()) {
  const base = sanitizeDashboard(prev || seedDashboard(now), now);
  if (!patch || typeof patch !== 'object') return base;
  const next = { ...base };
  for (const key of ['events', 'tasks', 'leads']) {
    if (Array.isArray(patch[key])) next[key] = sanitizeDashboard({ [key]: patch[key] }, now)[key];
  }
  if (typeof patch.note === 'string') next.note = cut(patch.note, LIMITS.memo);
  next.version = DASHBOARD_VERSION;
  next.updated_at = new Date().toISOString();
  return next;
}

function timeKey(ev) {
  return `${ev.date || '9999-99-99'} ${ev.time || '99:99'}`;
}

/** 화면 위쪽 미니 바가 쓰는 요약: 오늘 일정, 곧 올 일정, 남은 할 일 수. */
export function dashboardSummary(doc, now = new Date()) {
  const d = doc && typeof doc === 'object' ? doc : seedDashboard(now);
  const today = dateStr(now);
  const weekEnd = addDays(today, 7);
  const events = Array.isArray(d.events) ? d.events : [];
  const tasks = Array.isArray(d.tasks) ? d.tasks : [];
  const leads = Array.isArray(d.leads) ? d.leads : [];
  const todayEvents = events
    .filter((e) => e && e.date === today)
    .sort((a, b) => timeKey(a).localeCompare(timeKey(b)));
  const upcomingEvents = events
    .filter((e) => e && e.date && e.date !== today && e.date >= today && (!weekEnd || e.date <= weekEnd))
    .sort((a, b) => timeKey(a).localeCompare(timeKey(b)));
  const openTasks = tasks.filter((t) => t && !t.done);
  const dueToday = openTasks.filter((t) => t.due === today);
  const openLeads = leads.filter((l) => l && !l.done);
  return {
    date: today,
    todayEvents,
    upcomingEvents,
    openTasks: openTasks.length,
    dueTodayTasks: dueToday.length,
    openLeads: openLeads.length,
    next: [...todayEvents, ...upcomingEvents].find((e) => !e.done) || null,
    stale: Array.isArray(events) && !events.some((e) => e && e.date === today),
  };
}
