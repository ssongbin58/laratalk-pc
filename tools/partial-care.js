/* =====================================================================
   📋 안부 · 고객 — 고객관리센터(customer.db) 읽기 전용 화면
   · 서버(/api/care/today)가 읽어 준 계획·고객·문구를 그대로 보여 준다.
   · 이 화면은 아무것도 보내지 않는다. 문구·번호를 복사하거나
     폰 문자(sms:)로 넘겨 성빈 님 폰에서 보내기 쉽게 정리만 한다.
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
};

const CARE_DOW = ['일', '월', '화', '수', '목', '금', '토'];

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

async function careLoad(manual = false) {
  if (care.loading) return;
  care.loading = true;
  careRenderBadge();
  try {
    const r = await laraApi('/api/care/today?days=' + encodeURIComponent(String(care.days)));
    if (r.ok && r.data && r.data.ok) {
      care.data = r.data;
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
  if (manual && care.data && care.data.ok) careToast('안부 명단을 새로 불러왔어요');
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

/* ── 그리기 ───────────────────────────────────────────────────────── */

function careRender() {
  const plansEl = careEl('carePlans');
  const pathEl = careEl('carePath');
  const searchEl = careEl('careSearch');
  const outEl = careEl('careSearchOut');
  const data = care.data;
  if (!plansEl) return;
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
  const sms = careSmsHref(r.phone, r.body);
  return (
    '<div class="care-row" data-ready="' + (r.ready ? '1' : '0') + '">' +
    '<div class="care-row-main">' +
    '<div class="care-row-top">' +
    '<span class="care-name">' + careEsc(r.name || '이름 없음') + '</span>' +
    '<span class="care-who">' + careEsc(carePhone(r.phone)) + '</span>' +
    (careVeh(r) ? '<span class="care-veh">' + careEsc(careVeh(r)) + '</span>' : '') +
    tag +
    '</div>' +
    '<p class="care-body-text">' + careEsc(r.body || '') + '</p>' +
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
  if (!el) return;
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
    careCopyText(String(row.body || ''), (row.name || '고객') + ' 님 문구를 복사했어요');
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
  const range = document.getElementById('careRange');
  if (range) {
    range.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.days) === care.days);
    });
  }
})();
