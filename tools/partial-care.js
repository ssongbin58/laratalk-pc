/* =====================================================================
   📋 안부 · 고객 — 고객관리센터(customer.db) 읽기 전용 화면
   · 서버(/api/care/today)가 읽어 준 계획·고객·문구를 그대로 보여 준다.
   · 이 화면은 아무것도 보내지 않는다. 문구·번호를 복사하거나
     폰 문자(sms:)로 넘겨 성빈 님 폰에서 보내기 쉽게 정리만 한다.
   · 기본 대상은 2017년 1월 1일 이후 출고 고객(그 전 고객은 토글로 본다).
   · 문구는 '출고 N년차' 대신 계절·자연스러운 안부 톤이 기본이고,
     [설날 / 봄맞이 / 장마철 / 추석 / 한파·연말] 프리셋을 한 번에 적용한다.
   · 오늘 대상자가 있으면 '오늘의 안부 확인' 팝업에서 체크·문구 수정 후
     [한 번에 복사] 또는 [문자 앱 열기(sms:)]로 폰 문자와 연계한다.
   ===================================================================== */

const care = {
  data: null,
  loading: false,
  at: 0,
  days: 3,
  query: '',
  searchAt: 0,
  searchData: null,
  searchTimer: null,
  searchSeq: 0,
  open: {},
  tone: 'daily',
  includeBefore2017: false,
  edits: {}, // 고객 id → 직접 고친 문구
  checked: {}, // 오늘 팝업 체크 상태 (고객 id → true/false)
  clicked: {}, // 팝업에서 문자 앱으로 연 고객 id
  skipped: {}, // 순차 열기에서 건너뛴 고객 id (다시 선택하면 재시도)
  sequenceActive: false,
  progressDay: '',
  popupOpen: false,
  byId: {}, // 고객 id → 오늘 명단의 고객
};

const CARE_DOW = ['일', '월', '화', '수', '목', '금', '토'];

/** 서버가 tones 를 못 준 경우를 대비한 기본 프리셋(서버 lib/customer-care.mjs 와 같은 문구). */
const CARE_FALLBACK_TONES = [
  { id: 'daily', label: '일상·계절 안부', template: '안녕하세요 {고객명} 고객님, 날씨가 많이 춥네요. 잘 지내고 계시지요? 저랑 함께하신 시간이 벌써 많이 흐르셨네요. 현대자동차 {담당자}입니다.' },
  { id: 'seollal', label: '설날', template: '새해 복 많이 받으세요, {고객명} 고객님. 따뜻한 설 명절 보내시고 온 가족이 건강하시길 바랍니다. 새해에도 현대자동차 {담당자}가 함께하겠습니다.' },
  { id: 'spring', label: '봄맞이', template: '꽃피는 봄이 찾아왔습니다, {고객명} 고객님. 환절기 감기 조심하시고 좋은 일만 가득하시길 바랍니다. 현대자동차 {담당자}입니다.' },
  { id: 'monsoon', label: '장마철', template: '장마철 비소식이 이어지네요, {고객명} 고객님. 빗길 운전 조심하시고 늘 안전운전하세요. 현대자동차 {담당자}입니다.' },
  { id: 'chuseok', label: '추석', template: '풍성한 한가위 보내세요, {고객명} 고객님. 가족과 함께하는 명절이 더 따뜻하시길 바랍니다. 현대자동차 {담당자}입니다.' },
  { id: 'winter', label: '한파·연말', template: '찬바람이 부쩍 차가워졌네요, {고객명} 고객님. 한파엔 따뜻하게 입으시고 건강하게 연말 보내세요. 현대자동차 {담당자}입니다.' },
];

function careEsc(v) {
  return window.LaraMD ? window.LaraMD.esc(v) : String(v == null ? '' : v);
}

function careEl(id) {
  return document.getElementById(id);
}

function careToast(message) {
  if (typeof showToast === 'function') showToast(message);
}

function careDateParts(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

function careTodayParts() {
  const fromServer = care.data && careDateParts(care.data.today);
  if (fromServer) return fromServer;
  const now = new Date();
  return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
}

/** '2026-12-14' → '오늘 · 12.14 (월)' / '12.14 (월)' */
function careDayLabel(value) {
  const p = careDateParts(value);
  if (!p) return String(value || '');
  const down = CARE_DOW[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()];
  const base = `${p.m}.${p.d} (${down})`;
  const today = careTodayParts();
  const diff = Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(today.y, today.m - 1, today.d)) / 86400000);
  if (diff === 0) return `오늘 · ${base}`;
  if (diff === 1) return `내일 · ${base}`;
  if (diff === 2) return `모레 · ${base}`;
  return diff > 0 ? `${diff}일 뒤 · ${base}` : base;
}

/** 숫자만 남은 번호에 하이픈을 넣어 보기 좋게 만든다(11자리·10자리). */
function carePhone(value) {
  const digits = String(value || '').replace(/[^0-9]/g, '');
  if (digits.length === 11) return digits.replace(/(\d{3})(\d{4})(\d{4})/, '$1-$2-$3');
  if (digits.length === 10) return digits.replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3');
  return digits || String(value || '');
}

function careSmsHref(phone, body) {
  const digits = String(phone || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  const text = String(body == null ? '' : body);
  return 'sms:' + digits + (text ? '?body=' + encodeURIComponent(text) : '');
}

function careVeh(customer) {
  const parts = [];
  if (customer.vehicleModel) parts.push(customer.vehicleModel);
  if (customer.deliveryDate) parts.push('출고 ' + String(customer.deliveryDate).slice(0, 10).replace(/-/g, '.') );
  return parts.join(' · ');
}

/* ── 문구 톤(프리셋) ─────────────────────────────────────────────── */

function careTones() {
  const list = care.data && Array.isArray(care.data.tones) && care.data.tones.length ? care.data.tones : CARE_FALLBACK_TONES;
  return list;
}

function careTone() {
  const list = careTones();
  return list.find((t) => t.id === care.tone) || list[0];
}

function careToneChipsHtml() {
  const active = careTone().id;
  return careTones()
    .map(
      (t) =>
        '<button type="button" class="care-tone-chip' + (t.id === active ? ' active' : '') + '" data-care-tone="' + careEsc(t.id) + '"' +
        (t.id === active ? ' aria-pressed="true"' : ' aria-pressed="false"') +
        (t.note ? ' title="' + careEsc(t.note) + '"' : '') + '>' + careEsc(t.label) + '</button>',
    )
    .join('');
}

/** 톤 문구에 문자용 이름·담당자를 채운다. 이름이 없으면 '고객님'만 남긴다. */
function careRenderTone(template, r) {
  let text = String(template == null ? '' : template);
  const alias = String((r && r.alias) || '').trim();
  const manager = String((care.data && care.data.manager) || '김성빈').trim();
  if (alias) {
    text = text.replace(/\{고객명\}\s*고객님/g, alias + ' 고객님').replace(/\{고객명\}/g, alias);
  } else {
    text = text.replace(/\{고객명\}\s*고객님/g, '고객님').replace(/\{고객명\}\s*/g, '');
  }
  text = text.replace(/\{담당자\}/g, manager || '담당자');
  return text.replace(/\s{2,}/g, ' ').trim();
}

/** 이 고객에게 보낼 문구 — 직접 고친 문구가 있으면 그것, 없으면 지금 고른 톤. */
function careMessageFor(r) {
  if (!r) return '';
  const edited = care.edits[String(r.id)];
  if (edited != null) return edited;
  return careRenderTone(careTone().template, r);
}

function careSetTone(id) {
  const exists = careTones().some((t) => t.id === id);
  if (!exists) return;
  care.tone = id;
  try {
    localStorage.setItem('care_tone', id);
  } catch {}
  // 프리셋을 고르면 모두에게 한 번에 적용한다 — 직접 고친 문구는 초기화한다.
  care.edits = {};
  careRender();
  if (care.popupOpen) careRenderPopup();
}

/* ── 복사 ─────────────────────────────────────────────────────────── */

async function careCopyText(text, message) {
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {}
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {
      ok = false;
    }
  }
  careToast(ok ? message : '복사하지 못했어요 — 문구를 직접 선택해 주세요');
  return ok;
}

/* ── 데이터 ───────────────────────────────────────────────────────── */

function careApiQuery() {
  return '/api/care/today?days=' + encodeURIComponent(String(care.days)) + (care.includeBefore2017 ? '&includeBefore2017=1' : '');
}

async function careLoad(manual = false) {
  if (care.loading) return;
  care.loading = true;
  careRenderBadge();
  try {
    const r = await laraApi(careApiQuery());
    if (r.ok && r.data && r.data.ok) {
      care.data = r.data;
      careSyncPopupDay();
      care.at = Date.now();
    } else {
      const data = (r.data && typeof r.data === 'object') ? r.data : {};
      care.data = {
        ok: false,
        code: data.code || 'error',
        error: data.error || '고객관리센터 DB를 읽지 못했어요',
        dbPath: data.dbPath || '',
        today: data.today || '',
        days: care.days,
        plans: [],
        totalCustomers: 0,
      };
      care.at = Date.now();
      if (!manual) careToast(care.data.error);
    }
  } catch {
    care.data = { ok: false, code: 'error', error: '로컬 서버와 연결하지 못했어요', plans: [], totalCustomers: 0 };
    care.at = Date.now();
  } finally {
    care.loading = false;
  }
  careRender();
  careRenderBadge();
  if (care.popupOpen) careRenderPopup();
  if (manual && care.data && care.data.ok) careToast('안부 명단을 새로 불러왔어요');
  if (care.data && care.data.ok) careAutoOpenIfNeeded();
}

function careRenderBadge() {
  const badge = careEl('careBadge');
  const text = careEl('careBadgeText');
  if (!badge || !text) return;
  const data = care.data;
  if (care.loading) {
    badge.dataset.state = 'loading';
    text.textContent = '고객관리센터 읽는 중…';
    return;
  }
  if (!data) {
    badge.dataset.state = 'idle';
    text.textContent = '안부 명단 대기';
    return;
  }
  if (data.ok === false) {
    badge.dataset.state = data.code === 'db_missing' ? 'missing' : 'error';
    text.textContent = data.code === 'db_missing' ? '고객관리센터 DB 없음' : 'DB 읽기 실패';
    return;
  }
  const ready = (data.plans || []).reduce((sum, p) => sum + (p.readyCount || 0), 0);
  badge.dataset.state = ready > 0 ? 'ready' : 'warn';
  text.textContent = ready > 0 ? `보낼 수 있는 안부 ${ready}명` : '보낼 안부 없음';
}

/** 지휘소 상단의 '오늘의 안부' 안내 단추를 갱신한다. */
function careUpdateTopAlert(data) {
  const btn = careEl('ccCareAlert');
  if (!btn) return;
  const d = data && data.ok ? data : care.data && care.data.ok ? care.data : null;
  const count = d ? Number(d.todayCustomerCount) || 0 : 0;
  btn.classList.toggle('hidden', !count);
  const num = careEl('ccCareAlertCount');
  if (num) num.textContent = String(count);
}
window.careUpdateTopAlert = careUpdateTopAlert;

/* ── 그리기 ───────────────────────────────────────────────────────── */

/** 문구 톤 선택기·2017년 이전 고객 토글 줄 — 한 번만 만든다. */
function careEnsureTools() {
  if (careEl('careTools')) return;
  const plans = careEl('carePlans');
  if (!plans || !plans.parentNode) return;
  const tools = document.createElement('div');
  tools.className = 'care-tools';
  tools.id = 'careTools';
  tools.innerHTML =
    '<div class="care-tones-row">' +
    '<span class="care-tools-label">문구 톤</span>' +
    '<div class="care-tone-chips" id="careToneChips" role="group" aria-label="안부 문구 프리셋"></div>' +
    '<button type="button" class="care-mini care-today-btn" id="careTodayBtn" data-care="popup-open">📋 오늘의 안부 확인</button>' +
    '</div>' +
    '<div class="care-filter-row">' +
    '<label class="care-old-toggle"><input type="checkbox" id="careIncludeOld"> 2017년 1월 1일 이전 출고 고객도 보기</label>' +
    '<span class="care-old-note" id="careOldNote"></span>' +
    '</div>';
  plans.parentNode.insertBefore(tools, plans);
  const oldToggle = careEl('careIncludeOld');
  if (oldToggle) {
    oldToggle.addEventListener('change', () => {
      care.includeBefore2017 = !!oldToggle.checked;
      try {
        localStorage.setItem('care_include_old', care.includeBefore2017 ? '1' : '0');
      } catch {}
      care.at = 0;
      careLoad(false);
    });
  }
}

function careRenderTools(data) {
  careEnsureTools();
  const tools = careEl('careTools');
  if (!tools) return;
  const ok = !!(data && data.ok);
  tools.hidden = !ok;
  if (!ok) return;
  const chips = careEl('careToneChips');
  if (chips) chips.innerHTML = careToneChipsHtml();
  const oldToggle = careEl('careIncludeOld');
  if (oldToggle) oldToggle.checked = !!care.includeBefore2017;
  const note = careEl('careOldNote');
  if (note) {
    const excluded = Number(data.excludedBefore2017Count) || 0;
    note.textContent = care.includeBefore2017
      ? '지금은 2017년 이전 출고 고객도 함께 보고 있어요.'
      : excluded > 0
        ? '2017년 이전 출고 고객 ' + excluded.toLocaleString('ko-KR') + '명은 기본 제외'
        : '';
  }
  const todayBtn = careEl('careTodayBtn');
  if (todayBtn) todayBtn.classList.toggle('hidden', !careTodayTargets().length);
}

function careRender() {
  const plansEl = careEl('carePlans');
  const pathEl = careEl('carePath');
  const searchEl = careEl('careSearch');
  const outEl = careEl('careSearchOut');
  const data = care.data;
  if (!plansEl) return;
  careUpdateTopAlert(data);
  if (pathEl) pathEl.textContent = (data && data.dbPath) || '';
  if (outEl && (!data || data.ok === false)) outEl.innerHTML = '';
  if (searchEl) searchEl.hidden = !data || data.ok === false;

  if (!data) {
    plansEl.innerHTML = '<div class="care-empty"><b>안부 명단을 불러오는 중…</b>고객관리센터 자료를 읽고 있어요.</div>';
    return;
  }

  if (data.ok === false) {
    const missing = data.code === 'db_missing';
    plansEl.innerHTML =
      '<div class="care-empty' + (missing ? ' missing' : '') + '">' +
      '<b>' + careEsc(data.error || '고객관리센터 DB를 읽지 못했어요') + '</b>' +
      (data.dbPath ? '<code>' + careEsc(data.dbPath) + '</code>' : '') +
      (missing
        ? '<p>집 PC라면 이 안내가 정상이에요. 고객관리센터를 쓰는 PC에서 이 프로그램을 열면 안부 명단이 보입니다.</p>' +
          '<p class="care-hint">DB가 다른 폴더에 있다면 데이터 폴더의 <b>customer-db-path</b> 파일에 경로를 한 줄 적거나, ' +
          '<b>RARATALK_CUSTOMER_DB</b> 환경변수로 알려 주세요. 이 화면은 DB를 고치지 않고 읽기만 합니다.</p>'
        : '') +
      '</div>';
    return;
  }

  // 오늘 명단의 고객을 id 로 찾을 수 있게 모아 둔다(문구 고치기·팝업 공용).
  care.byId = {};
  for (const p of data.plans || []) {
    for (const r of p.recipients || []) care.byId[String(r.id)] = r;
  }

  careRenderTools(data);

  const plans = Array.isArray(data.plans) ? data.plans : [];
  if (!plans.length) {
    plansEl.innerHTML =
      '<div class="care-empty"><b>' + (data.days ? `오늘부터 ${data.days}일 안에 예정된 안부가 없어요` : '오늘 예정된 안부가 없어요') + '</b>' +
      '위의 기간을 넓히거나 고객관리센터에서 계획을 새로 고침해 보세요.</div>';
    return;
  }

  plansEl.innerHTML = plans.map((p, pi) => carePlanCard(p, pi)).join('');
}

function carePlanCard(plan, pi) {
  const count = plan.totalCount || 0;
  const ready = plan.readyCount || 0;
  const rows = (plan.recipients || []).map((r, ri) => careRow(r, pi, ri)).join('');
  const more = plan.truncated
    ? '<div class="care-trunc">전체 ' + count.toLocaleString('ko-KR') + '명 중 앞 ' + (plan.recipientCount || 0).toLocaleString('ko-KR') +
      '명만 보여 줍니다 (발송 가능한 고객부터).</div>'
    : '';
  const emptyRows = count === 0 ? '<div class="care-trunc">이 계획에 해당하는 고객이 없습니다.</div>' : '';
  return (
    '<div class="care-card">' +
    '<div class="care-card-head">' +
    '<span class="care-card-day">' + careEsc(careDayLabel(plan.day)) + '</span>' +
    '<span class="care-card-sub">' + careEsc(plan.ruleName || plan.name || plan.rule || '') + '</span>' +
    '<span class="care-spacer"></span>' +
    '<span class="care-count' + (ready ? '' : ' none') + '">발송가능 <b>' + ready.toLocaleString('ko-KR') + '명</b> / 전체 ' + count.toLocaleString('ko-KR') + '명</span>' +
    '<button class="care-mini" type="button" data-care="refresh" title="이 명단을 다시 읽습니다">🔄 새로고침</button>' +
    '</div>' +
    '<div class="care-rows">' + rows + emptyRows + '</div>' +
    more +
    '</div>'
  );
}

function careRow(r, pi, ri) {
  const tag = r.ready
    ? '<span class="care-tag ok">발송 가능</span>'
    : '<span class="care-tag why">' + careEsc(r.reason || '확인 필요') + '</span>';
  const msg = careMessageFor(r);
  const sms = careSmsHref(r.phone, msg);
  return (
    '<div class="care-row" data-ready="' + (r.ready ? '1' : '0') + '">' +
    '<div class="care-row-main">' +
    '<div class="care-row-top">' +
    '<span class="care-name">' + careEsc(r.name || '이름 없음') + '</span>' +
    '<span class="care-who">' + careEsc(carePhone(r.phone)) + '</span>' +
    (careVeh(r) ? '<span class="care-veh">' + careEsc(careVeh(r)) + '</span>' : '') +
    (r.before2017 ? '<span class="care-tag">2017년 이전 출고</span>' : '') +
    tag +
    '</div>' +
    '<div class="care-body-text care-body-edit" contenteditable="true" spellcheck="false" role="textbox" aria-label="안부 문구 — 눌러서 직접 고치기" data-care-edit="' + careEsc(r.id) + '">' + careEsc(msg) + '</div>' +
    '</div>' +
    '<div class="care-acts">' +
    '<button class="care-mini" type="button" data-care="copy-body" data-plan="' + pi + '" data-i="' + ri + '">📋 문구 복사</button>' +
    (sms
      ? '<a class="care-mini" href="' + careEsc(sms) + '" title="폰에 연결된 문자 앱으로 엽니다 (PC에서는 복사해서 폰에 붙여넣으세요)">📱 폰 문자</a>'
      : '') +
    '</div>' +
    '</div>'
  );
}

/* ── 오늘의 안부 확인 팝업 ───────────────────────────────────────── */

/** 오늘 날짜의 계획에 속한 대상자(계획이 여러 개면 고객은 한 번만). */
function careTodayTargets() {
  const data = care.data;
  if (!data || data.ok === false) return [];
  const today = String(data.today || '');
  const seen = new Set();
  const out = [];
  for (const p of data.plans || []) {
    if (!p || String(p.day) !== today) continue;
    for (const r of p.recipients || []) {
      const key = String(r.id);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

function careIsChecked(r) {
  const key = String(r.id);
  if (Object.prototype.hasOwnProperty.call(care.checked, key)) return !!care.checked[key];
  return !!r.ready;
}

function carePopupMessage(r) {
  const ta = careEl('carePopup') && careEl('carePopup').querySelector('[data-care-msg="' + String(r.id).replace(/"/g, '\\"') + '"]');
  if (ta && ta.value != null && String(ta.value).trim() !== '') return ta.value;
  return careMessageFor(r);
}

function careEnsurePopup() {
  if (careEl('carePopup')) return;
  const wrap = document.createElement('div');
  wrap.className = 'conn-modal care-popup';
  wrap.id = 'carePopup';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.setAttribute('aria-labelledby', 'carePopupTitle');
  wrap.innerHTML =
    '<div class="conn-card care-popup-card">' +
    '<div class="conn-card-head"><b id="carePopupTitle">오늘의 안부 확인</b><button type="button" class="conn-x" data-care="popup-close" aria-label="닫기">×</button></div>' +
    '<p class="care-popup-sub" id="carePopupSub"></p>' +
    '<div class="care-popup-tones" id="carePopupTones" role="group" aria-label="안부 문구 프리셋"></div>' +
    '<div class="care-popup-select" role="group" aria-label="오늘 대상 선택"><button type="button" class="care-mini" id="carePopupSelectAll" data-care="popup-select-all">전체 선택</button><button type="button" class="care-mini" id="carePopupClearAll" data-care="popup-clear-all">전체 해제</button></div>' +
    '<div class="care-popup-list" id="carePopupList"></div>' +
    '<div class="care-popup-sequence" id="carePopupSequence" hidden>' +
    '<p class="care-popup-progress" id="carePopupProgress" role="status" aria-live="polite"></p>' +
    '<progress id="carePopupMeter" aria-label="문자 앱 순차 열기 진행"></progress>' +
    '<div class="care-popup-sequence-actions">' +
    '<a class="btn-primary" id="carePopupNext" href="#" data-care="popup-next">다음 사람 열기</a>' +
    '<button type="button" class="btn-secondary" id="carePopupSkip" data-care="popup-skip">건너뛰기</button>' +
    '<button type="button" class="btn-secondary" data-care="popup-finish">완료</button>' +
    '</div><small>실제 전송은 문자 앱에서 확인하세요. 건너뛴 고객은 다시 선택하면 순서에 포함됩니다.</small></div>' +
    '<div class="care-popup-foot">' +
    '<span class="care-popup-count" id="carePopupCount" role="status" aria-live="polite"></span>' +
    '<span class="care-spacer"></span>' +
    '<button type="button" class="btn-primary" data-care="popup-copy">📋 한 번에 복사</button>' +
    '<a class="btn-secondary" id="carePopupSms" href="#" data-care="popup-sms" title="안드로이드 폰 문자 앱으로 엽니다(PC에서는 휴대폰과 연결·Google 메시지로 열립니다)">📱 문자 앱 열기</a>' +
    '<button type="button" class="btn-secondary" data-care="popup-close">닫기</button>' +
    '</div></div>';
  document.body.appendChild(wrap);
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap) careClosePopup();
  });
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') careClosePopup();
  });
}

function careRenderPopup() {
  const pop = careEl('carePopup');
  if (!pop) return;
  const data = care.data;
  const targets = careTodayTargets();
  const today = String((data && data.today) || '');
  const title = careEl('carePopupTitle');
  if (title) title.textContent = '오늘의 안부 확인 · ' + careDayLabel(today).replace(/^오늘 · /, '');
  const sub = careEl('carePopupSub');
  if (sub) {
    const bits = ['오늘 안부 대상 ' + targets.length + '명입니다.'];
    if (data && Number(data.excludedBefore2017Count) > 0 && !care.includeBefore2017) {
      bits.push('2017년 이전 출고 고객 ' + Number(data.excludedBefore2017Count).toLocaleString('ko-KR') + '명은 기본 제외했어요.');
    }
    bits.push('체크한 대상의 문구를 확인·수정한 뒤 [한 번에 복사]하거나 [문자 앱 열기]로 폰 문자에 넘기세요.');
    sub.textContent = bits.join(' ');
  }
  const tonesEl = careEl('carePopupTones');
  if (tonesEl) tonesEl.innerHTML = careToneChipsHtml();
  const list = careEl('carePopupList');
  if (list) {
    if (!targets.length) {
      list.innerHTML = '<div class="care-empty">오늘 예정된 안부 대상자가 없어요.</div>';
    } else {
      list.innerHTML = targets
        .map((r) => {
          const msg = careMessageFor(r);
          const sms = careSmsHref(r.phone, msg);
          const tag = r.ready
            ? '<span class="care-tag ok">발송 가능</span>'
            : '<span class="care-tag why">' + careEsc(r.reason || '확인 필요') + '</span>';
          return (
            '<div class="care-pop-row" data-id="' + careEsc(r.id) + '">' +
            '<label class="care-pop-check" title="이 대상 포함"><input type="checkbox" data-care-check="' + careEsc(r.id) + '"' + (careIsChecked(r) ? ' checked' : '') + ' aria-label="' + careEsc(r.name || '고객') + ' 포함"></label>' +
            '<div class="care-pop-main">' +
            '<div class="care-pop-top"><b>' + careEsc(r.name || '이름 없음') + '</b>' +
            '<span class="care-who">' + careEsc(carePhone(r.phone)) + '</span>' +
            (careVeh(r) ? '<span class="care-veh">' + careEsc(careVeh(r)) + '</span>' : '') + tag +
            '<span class="care-tag care-pop-status" data-care-status="' + careEsc(r.id) + '"></span></div>' +
            '<textarea class="care-pop-msg" data-care-msg="' + careEsc(r.id) + '" rows="2" spellcheck="false" aria-label="' + careEsc(r.name || '고객') + ' 안부 문구">' + careEsc(msg) + '</textarea>' +
            '</div>' +
            (sms ? '<a class="care-mini care-pop-sms" href="' + careEsc(sms) + '" data-care-sms="' + careEsc(r.id) + '" title="이 고객에게 문자 앱으로 열기">📱</a>' : '') +
            '</div>'
          );
        })
        .join('');
    }
  }
  careSyncPopupFoot();
}

/** 개별 열기와 순차 열기는 동일한 선택·문구·진행 상태를 사용한다. */
function carePopupQueue() {
  const checked = careTodayTargets().filter(careIsChecked);
  const sendable = checked.filter((r) => careSmsHref(r.phone, ''));
  const opened = sendable.filter((r) => care.clicked[String(r.id)]).length;
  const skipped = sendable.filter((r) => !care.clicked[String(r.id)] && care.skipped[String(r.id)]).length;
  const next = sendable.find((r) => !care.clicked[String(r.id)] && !care.skipped[String(r.id)]) || null;
  return { checked, sendable, opened, skipped, next };
}

function careSyncPopupFoot() {
  const targets = careTodayTargets();
  const { checked, sendable, opened, skipped, next } = carePopupQueue();
  const count = careEl('carePopupCount');
  if (count) count.textContent = '선택 ' + checked.length + '명 / 오늘 ' + targets.length + '명';
  const selectAll = careEl('carePopupSelectAll');
  if (selectAll) selectAll.disabled = !targets.length;
  const clearAll = careEl('carePopupClearAll');
  if (clearAll) clearAll.disabled = !checked.length;
  const sequence = careEl('carePopupSequence');
  if (sequence) sequence.hidden = !care.sequenceActive;
  const sms = careEl('carePopupSms');
  if (sms) sms.hidden = care.sequenceActive;
  const progress = careEl('carePopupProgress');
  if (progress) {
    progress.textContent = '문자 앱 열기 ' + opened + '/' + sendable.length + ' 완료' +
      (skipped ? ' · 건너뜀 ' + skipped + '명' : '') +
      (checked.length > sendable.length ? ' · 번호 없음 ' + (checked.length - sendable.length) + '명 제외' : '') +
      (next ? ' · 다음 ' + (sendable.indexOf(next) + 1) + '/' + sendable.length + ' ' + (next.name || '고객') + ' 열기' : ' · 순차 열기 종료');
  }
  const meter = careEl('carePopupMeter');
  if (meter) { meter.max = sendable.length || 1; meter.value = opened + skipped; }
  const skip = careEl('carePopupSkip');
  if (skip) skip.disabled = !next;
  for (const id of ['carePopupSms','carePopupNext']) {
    const link=careEl(id);
    if(!link) continue;
    if (next) {
      link.href = careSmsHref(next.phone, carePopupMessage(next));
      link.classList.remove('disabled');
      link.setAttribute('aria-disabled', 'false');
    } else {
      link.href = '#';
      link.classList.add('disabled');
      link.setAttribute('aria-disabled','true');
    }
    link.setAttribute('tabindex', next ? '0' : '-1');
  }
  // 각 줄의 📱 링크 문구도 고친 문구를 따라가게 한다.
  const pop = careEl('carePopup');
  if (pop) {
    for (const r of targets) {
      const a = pop.querySelector('[data-care-sms="' + String(r.id).replace(/"/g, '\\"') + '"]');
      if (a) a.href = careSmsHref(r.phone, carePopupMessage(r));
      const status = pop.querySelector('[data-care-status="' + String(r.id).replace(/"/g, '\\"') + '"]');
      if (status) {
        status.textContent = care.clicked[String(r.id)] ? '✓ 문자 앱 열었음' : care.skipped[String(r.id)] ? '↷ 건너뜀' : '';
        status.hidden = !status.textContent;
      }
    }
  }
  const edit = careEl('careEditBtn');
  if (edit) edit.hidden = !checked.length;
}

function careMarkDone() {
  const day = String((care.data && care.data.today) || '');
  if (!day) return;
  try {
    localStorage.setItem('care_popup_done', day);
    sessionStorage.setItem('care_popup_auto', day);
  } catch {}
}

function careOpenPopup(source) {
  if (!care.data) {
    careLoad(false).then(() => {
      if (care.data && care.data.ok) careOpenPopup(source);
    });
    return;
  }
  if (care.data.ok === false) {
    careToast(care.data.error || '고객관리센터 DB를 읽지 못했어요');
    return;
  }
  careSyncPopupDay();
  const targets = careTodayTargets();
  if (!targets.length) {
    careToast('오늘 예정된 안부 대상자가 없어요');
    return;
  }
  careEnsurePopup();
  care.popupOpen = true;
  careRenderPopup();
  const pop = careEl('carePopup');
  if (pop) pop.classList.add('open');
  const focusEl = pop && pop.querySelector('.care-pop-msg, input[data-care-check], button');
  if (focusEl && typeof focusEl.focus === 'function') focusEl.focus();
}
window.careOpenPopup = careOpenPopup;

function careClosePopup() {
  const pop = careEl('carePopup');
  if (pop) pop.classList.remove('open');
  care.popupOpen = false;
}

/** 오늘 대상자가 있으면 브라우저(세션)당 한 번 자동으로 확인 팝업을 띄운다. */
function careAutoOpenIfNeeded() {
  if (care.popupOpen) return;
  if (!care.data || care.data.ok === false) return;
  const targets = careTodayTargets();
  if (!targets.length) return;
  const day = String(care.data.today || '');
  let done = '';
  let seen = '';
  try {
    done = localStorage.getItem('care_popup_done') || '';
    seen = sessionStorage.getItem('care_popup_auto') || '';
  } catch {}
  if (done === day || seen === day) return;
  try {
    sessionStorage.setItem('care_popup_auto', day);
  } catch {}
  careOpenPopup('auto');
}

/** 지휘소(첫 화면)의 브리핑 자료로도 팝업을 띄울 수 있게 여는 문. */
window.careCheckTodayPopup = function () {
  if (care.data) {
    careAutoOpenIfNeeded();
    return;
  }
  if (!care.loading) careLoad(false).then(() => careAutoOpenIfNeeded());
};

function carePopupCopy() {
  const targets = careTodayTargets().filter((r) => careIsChecked(r));
  if (!targets.length) {
    careToast('대상자를 먼저 체크해 주세요');
    return;
  }
  const manager = String((care.data && care.data.manager) || '김성빈');
  const today = String((care.data && care.data.today) || '');
  const rows = ['[현대자동차 ' + manager + '] 오늘의 안부 — ' + today];
  targets.forEach((r, i) => {
    rows.push('');
    rows.push((i + 1) + '. ' + (r.name || '이름 없음') + ' (' + carePhone(r.phone) + ')');
    rows.push(String(carePopupMessage(r) || '').trim());
  });
  careCopyText(rows.join('\n'), '오늘의 안부 ' + targets.length + '명 문구를 복사했어요');
  careMarkDone();
}

function careSyncPopupDay() {
  const day = String(care.data?.today || '');
  if (day && care.progressDay !== day) {
    care.progressDay = day;
    care.checked = {};
    care.clicked = {};
    care.skipped = {};
    care.sequenceActive = false;
  }
}
function carePopupSelectAll(selected) {
  for (const r of careTodayTargets()) {
    care.checked[String(r.id)] = selected;
    if (selected) delete care.skipped[String(r.id)];
  }
  if (!selected) care.sequenceActive = false;
  const pop=careEl('carePopup');
  if(pop) pop.querySelectorAll('[data-care-check]').forEach(box=>{ box.checked=selected; });
  careSyncPopupFoot();
}
function carePrepareSms(r,link) {
  const message=carePopupMessage(r);
  link.href=careSmsHref(r.phone,message);
  // 복사는 클릭 안에서 시작하고 sms: 기본 동작은 같은 사용자 클릭으로 실행한다.
  careCopyText(message,(r.name || '고객')+' 님 문구를 복사했어요');
  care.clicked[String(r.id)]=true;
  delete care.skipped[String(r.id)];
  careMarkDone();
  setTimeout(careSyncPopupFoot,0);
}
function carePopupSmsClick(e) {
  const { checked, next } = carePopupQueue();
  if (!checked.length) {
    e.preventDefault();
    careToast('대상자를 먼저 체크해 주세요');
    return;
  }
  if (!next) {
    e.preventDefault();
    careToast('문자 앱으로 열 수 있는 다음 대상이 없어요. 전화번호와 진행 상태를 확인해 주세요.');
    return;
  }
  if (checked.length > 1) care.sequenceActive = true;
  const link=e.target.closest('[data-care]');
  if(link) carePrepareSms(next,link);
}

function carePopupSkip() {
  const { next } = carePopupQueue();
  if (next) care.skipped[String(next.id)] = true;
  careSyncPopupFoot();
}

function carePopupFinish() {
  care.sequenceActive = false;
  careSyncPopupFoot();
  const sms = careEl('carePopupSms');
  if (sms && sms.getAttribute('aria-disabled') !== 'true') sms.focus();
  else careEl('carePopup')?.querySelector('[data-care="popup-close"]')?.focus();
}

/* ── 기간 ─────────────────────────────────────────────────────────── */

function careSetDays(days) {
  care.days = Math.max(0, Math.min(30, Number(days) || 0));
  try {
    localStorage.setItem('care_days', String(care.days));
  } catch {}
  document.querySelectorAll('#careRange button').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.days) === care.days);
  });
  care.at = 0;
  careLoad(false);
}

function careRefresh(manual = true) {
  care.at = 0;
  return careLoad(manual);
}

/* ── 고객 검색 ────────────────────────────────────────────────────── */

function careSearchInput() {
  const input = careEl('careQuery');
  if (!input) return;
  care.query = input.value;
  clearTimeout(care.searchTimer);
  care.searchTimer = setTimeout(() => careSearchNow(), 260);
}

async function careSearchNow() {
  const input = careEl('careQuery');
  const out = careEl('careSearchOut');
  if (!input || !out) return;
  const q = String(input.value || '').trim();
  care.query = q;
  if (!q) {
    out.innerHTML = '';
    care.searchData = null;
    return;
  }
  const seq = ++care.searchSeq;
  out.innerHTML = '<div class="care-search-empty">찾는 중…</div>';
  const r = await laraApi('/api/customers/search?q=' + encodeURIComponent(q));
  if (seq !== care.searchSeq) return;
  if (!r.ok || !r.data || r.data.ok === false) {
    const message = (r.data && r.data.error) || '고객을 찾지 못했어요';
    out.innerHTML = '<div class="care-search-empty">' + careEsc(message) + '</div>';
    return;
  }
  care.searchData = r.data;
  care.searchAt = Date.now();
  careRenderSearch();
}

function careRenderSearch() {
  const out = careEl('careSearchOut');
  const data = care.searchData;
  if (!out || !data) return;
  const list = Array.isArray(data.customers) ? data.customers : [];
  if (!list.length) {
    out.innerHTML = '<div class="care-search-empty">‘' + careEsc(data.q || care.query) + '’ 로 찾은 고객이 없어요.</div>';
    return;
  }
  const head =
    '<div class="care-search-head">' +
    (data.total || 0).toLocaleString('ko-KR') + '명 중 ' + list.length + '명' +
    (data.total > list.length ? ' (앞에서 50명까지)' : '') + '</div>';
  out.innerHTML =
    head +
    list
      .map((c) => {
        const sms = careSmsHref(c.phone, '');
        return (
          '<div class="care-hit">' +
          '<div class="care-row-main">' +
          '<div class="care-row-top">' +
          '<span class="care-name">' + careEsc(c.name || '이름 없음') + '</span>' +
          '<span class="care-who">' + careEsc(carePhone(c.phone)) + '</span>' +
          (careVeh(c) ? '<span class="care-veh">' + careEsc(careVeh(c)) + '</span>' : '') +
          (c.messageConsent && c.messageConsent !== '동의' ? '<span class="care-tag">수신 ' + careEsc(c.messageConsent) + '</span>' : '') +
          '</div></div>' +
          '<div class="care-hit-acts">' +
          '<button class="care-mini" type="button" data-care="copy-phone" data-phone="' + careEsc(c.phone) + '">📋 번호 복사</button>' +
          (sms ? '<a class="care-mini" href="' + careEsc(sms) + '" title="폰 문자 앱으로 엽니다">📱 문자</a>' : '') +
          '</div>' +
          '</div>'
        );
      })
      .join('');
}

/* ── 누르기 ───────────────────────────────────────────────────────── */

document.addEventListener('click', (e) => {
  const el = e.target && e.target.closest ? e.target.closest('[data-care]') : null;
  if (el) {
    const act = el.dataset.care;
    if (act === 'refresh') {
      e.preventDefault();
      careRefresh(true);
      return;
    }
    if (act === 'copy-phone') {
      e.preventDefault();
      careCopyText(String(el.dataset.phone || ''), '번호를 복사했어요');
      return;
    }
    if (act === 'copy-body') {
      e.preventDefault();
      const plan = care.data && care.data.plans && care.data.plans[Number(el.dataset.plan)];
      const row = plan && plan.recipients && plan.recipients[Number(el.dataset.i)];
      if (!row) return;
      careCopyText(String(careMessageFor(row) || ''), (row.name || '고객') + ' 님 문구를 복사했어요');
      return;
    }
    if (act === 'popup-open') {
      e.preventDefault();
      careOpenPopup('button');
      return;
    }
    if (act === 'popup-close') {
      e.preventDefault();
      careClosePopup();
      return;
    }
    if (act === 'popup-copy') {
      e.preventDefault();
      carePopupCopy();
      return;
    }
    if (act === 'popup-select-all' || act === 'popup-clear-all') {
      e.preventDefault(); carePopupSelectAll(act==='popup-select-all'); return;
    }
    if (act === 'popup-sms' || act === 'popup-next') {
      carePopupSmsClick(e);
      return;
    }
    if (act === 'popup-skip' || act === 'popup-finish') {
      e.preventDefault();
      if (act === 'popup-skip') carePopupSkip();
      else carePopupFinish();
      return;
    }
  }
  const toneBtn = e.target && e.target.closest ? e.target.closest('[data-care-tone]') : null;
  if (toneBtn) {
    e.preventDefault();
    careSetTone(toneBtn.dataset.careTone);
    return;
  }
  const smsAny = e.target && e.target.closest ? e.target.closest('[data-care-sms]') : null;
  if (smsAny) {
    // 각 줄의 📱 로 바로 열 때도 '열었음'으로 표시해 둔다.
    const id = String(smsAny.dataset.careSms || '');
    const r=careTodayTargets().find(r=>String(r.id)===id);
    if(r) carePrepareSms(r,smsAny);
  }
});

// 팝업 체크박스
document.addEventListener('change', (e) => {
  const box = e.target && e.target.closest ? e.target.closest('[data-care-check]') : null;
  if (!box) return;
  care.checked[String(box.dataset.careCheck || '')] = !!box.checked;
  if (box.checked) delete care.skipped[String(box.dataset.careCheck || '')];
  careSyncPopupFoot();
});

// 문구 직접 고치기 — 팝업(textarea)과 탭(contenteditable) 모두 같은 곳(care.edits)에 저장한다.
document.addEventListener('input', (e) => {
  const target = e.target;
  if (!target || !target.closest) return;
  const ta = target.closest('[data-care-msg]');
  if (ta) {
    const id = String(ta.dataset.careMsg || '');
    const r = care.byId[id];
    const base = r ? careRenderTone(careTone().template, r).trim() : '';
    if (String(ta.value || '').trim() === base) delete care.edits[id];
    else care.edits[id] = ta.value;
    careSyncPopupFoot();
    return;
  }
  const box = target.closest('[data-care-edit]');
  if (box) {
    const id = String(box.dataset.careEdit || '');
    const r = care.byId[id];
    const base = r ? careRenderTone(careTone().template, r).trim() : '';
    const text = String(box.textContent || '');
    if (text.trim() === base) delete care.edits[id];
    else care.edits[id] = text;
  }
});

document.addEventListener('keydown', (e) => {
  const input = e.target;
  if (!input || input.id !== 'careQuery') return;
  if (e.key === 'Enter') {
    e.preventDefault();
    clearTimeout(care.searchTimer);
    careSearchNow();
  }
  if (e.key === 'Escape') {
    input.value = '';
    care.query = '';
    const out = careEl('careSearchOut');
    if (out) out.innerHTML = '';
  }
});

/* ── 탭에 들어올 때 ───────────────────────────────────────────────── */

function careEnter() {
  if (!document.getElementById('careView')) return;
  const fresh = care.data && Date.now() - care.at < 60000;
  if (!fresh) careLoad(false);
  else {
    careRender();
    careRenderBadge();
    careAutoOpenIfNeeded();
  }
}

if (typeof window.setView === 'function') {
  const careSetView = window.setView;
  window.setView = function (v) {
    careSetView.apply(this, arguments);
    if (v === 'care') careEnter();
  };
}

(function careInitDays() {
  try {
    const raw = localStorage.getItem('care_days');
    const saved = raw == null || raw === '' ? NaN : Number(raw);
    if (Number.isFinite(saved) && saved >= 0 && saved <= 30) care.days = saved;
  } catch {}
  try {
    const tone = localStorage.getItem('care_tone');
    if (tone && CARE_FALLBACK_TONES.some((t) => t.id === tone)) care.tone = tone;
    care.includeBefore2017 = localStorage.getItem('care_include_old') === '1';
  } catch {}
  const range = document.getElementById('careRange');
  if (range) {
    range.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.days) === care.days);
    });
  }
})();
