// 📁 작업 보관함(`%USERPROFILE%\.raratalk-pc\work-archive.json`)의 형식과 정리 규칙.
//   · 라라 말풍선·카드의 [📌 보관]을 누르거나, 사이드바 [+ 새 작업]으로 직접 적어 담는다.
//   · 화면이 아니라 이 PC의 데이터 폴더에 남기므로 브라우저(Edge/Chrome)를 바꿔도 그대로다.
//   · 외부 패키지 없이 순수 함수만 둔다(단위 검증이 쉽도록).

export const ARCHIVE_VERSION = 1;

export const ARCHIVE_LIMITS = {
  items: 200,
  title: 120,
  body: 20000,
  source: 20,
  titleLine: 60,
  summary: 80,
};

function cut(v, n) {
  const s = String(v == null ? '' : v).trim();
  return s.length > n ? s.slice(0, n) : s;
}

/** n 자를 넘으면 잘라 내고 말줄임표를 붙인다. */
function shorten(v, n) {
  const s = String(v == null ? '' : v).trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

/** 마크다운 표시(#, >, -, 1., **, `)를 걷어 낸 한 줄. */
function cleanLine(line) {
  let s = String(line == null ? '' : line).trim();
  if (!s) return '';
  s = s.replace(/^#{1,6}\s*/, '');
  s = s.replace(/^>\s*/, '');
  s = s.replace(/^[-*•·]\s+/, '');
  s = s.replace(/^\d{1,2}[.)]\s+/, '');
  s = s.replace(/\*\*/g, '').replace(/`/g, '');
  return s.replace(/\s+/g, ' ').trim();
}

function lineCandidates(text) {
  const out = [];
  for (const raw of String(text == null ? '' : text).split(/\r?\n/)) {
    const s = cleanLine(raw);
    if (!s) continue;
    if (/^[-=_*~]{3,}$/.test(s)) continue; // 구분선(---)
    out.push(s);
  }
  return out;
}

/**
 * 본문의 첫 줄에서 제목을 뽑는다. (카드에서는 물음/제목을 본문 앞에 붙여 보낸다)
 *   · 마크다운 표시와 목록 기호는 걷어 낸다.
 *   · 비어 있으면 '작업'.
 */
export function titleFrom(text) {
  const first = lineCandidates(text)[0];
  return first ? shorten(first, ARCHIVE_LIMITS.titleLine) : '작업';
}

/** 제목 다음 줄(요약) — 목록에 제목 밑에 작게 보여 준다. */
export function summaryFrom(text, title = '') {
  const rows = lineCandidates(text);
  const t = String(title == null ? '' : title);
  // 첫 줄이 제목이면 그다음 줄부터, 아니면 두 번째 줄부터 쓴다.
  const pick = rows.find((s, i) => i > 0 && s !== t) || '';
  return shorten(pick, ARCHIVE_LIMITS.summary);
}

function newId() {
  return `ar-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function iso(v, fallback) {
  const s = String(v == null ? '' : v).trim();
  return s ? cut(s, 40) : fallback;
}

/** 처음 한 번 깔아 두는 값 — 비어 있다(공개 저장소에 개인 작업을 넣지 않는다). */
export function seedArchive(now = new Date()) {
  return {
    version: ARCHIVE_VERSION,
    updated_at: new Date(now).toISOString(),
    items: [],
  };
}

function cleanItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const body = cut(raw.body, ARCHIVE_LIMITS.body);
  if (!body) return null;
  const title = cut(raw.title, ARCHIVE_LIMITS.title) || titleFrom(body);
  return {
    id: cut(raw.id, 64) || newId(),
    title,
    body,
    source: cut(raw.source, ARCHIVE_LIMITS.source) || 'manual',
    created_at: iso(raw.created_at, ''),
    updated_at: iso(raw.updated_at, iso(raw.created_at, '')),
  };
}

/** 들어온 문서를 이 형식으로 다듬는다. 빈 항목은 버리고 개수 상한을 지킨다. */
export function sanitizeArchive(raw, now = new Date()) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const items = [];
  if (Array.isArray(src.items)) {
    for (const it of src.items) {
      const v = cleanItem(it);
      if (!v) continue;
      items.push(v);
      if (items.length >= ARCHIVE_LIMITS.items) break;
    }
  }
  const fromDisk = typeof src.updated_at === 'string' && src.updated_at ? src.updated_at : '';
  return {
    version: ARCHIVE_VERSION,
    updated_at: fromDisk || new Date(now).toISOString(),
    items,
  };
}

/**
 * 한 항목을 새로 담는다(맨 위).
 *   · 같은 본문이 이미 있으면 새로 만들지 않고 그 항목을 돌려준다(중복 보관 방지).
 *   · 제목이 비어 있으면 본문 첫 줄에서 뽑는다.
 */
export function addItem(doc, input, now = new Date()) {
  const base = sanitizeArchive(doc, now);
  const src = input && typeof input === 'object' ? input : {};
  const body = cut(src.body, ARCHIVE_LIMITS.body);
  if (!body) return { archive: base, item: null, duplicate: false, error: '빈 작업은 보관할 수 없어요' };
  const same = base.items.find((it) => it.body.trim() === body.trim());
  if (same) return { archive: base, item: same, duplicate: true };
  const at = new Date(now).toISOString();
  const item = {
    id: newId(),
    title: cut(src.title, ARCHIVE_LIMITS.title) || titleFrom(body),
    body,
    source: cut(src.source, ARCHIVE_LIMITS.source) || 'manual',
    created_at: at,
    updated_at: at,
  };
  const items = [item, ...base.items].slice(0, ARCHIVE_LIMITS.items);
  return { archive: { ...base, updated_at: at, items }, item, duplicate: false };
}

/** 제목·본문을 고친다. 없는 id 면 found=false 로 원래 문서를 그대로 돌려준다. */
export function updateItem(doc, id, patch, now = new Date()) {
  const base = sanitizeArchive(doc, now);
  const key = String(id == null ? '' : id);
  const i = base.items.findIndex((it) => it.id === key);
  if (i < 0) return { archive: base, item: null, found: false };
  const src = patch && typeof patch === 'object' ? patch : {};
  const body = src.body == null ? base.items[i].body : cut(src.body, ARCHIVE_LIMITS.body);
  if (!body) return { archive: base, item: null, found: true, error: '내용은 비울 수 없어요' };
  const title = src.title == null ? base.items[i].title : cut(src.title, ARCHIVE_LIMITS.title) || titleFrom(body);
  const at = new Date(now).toISOString();
  const item = { ...base.items[i], title, body, updated_at: at };
  const items = base.items.map((it, idx) => (idx === i ? item : it));
  return { archive: { ...base, updated_at: at, items }, item, found: true };
}

/** 한 항목을 지운다. */
export function removeItem(doc, id, now = new Date()) {
  const base = sanitizeArchive(doc, now);
  const key = String(id == null ? '' : id);
  const items = base.items.filter((it) => it.id !== key);
  const removed = items.length !== base.items.length;
  if (!removed) return { archive: base, removed: false };
  return { archive: { ...base, updated_at: new Date(now).toISOString(), items }, removed: true };
}

/** 목록에 보여 줄 요약 한 줄 — 저장된 title·body 에서 그때그때 만든다. */
export function itemSummary(item) {
  if (!item || typeof item !== 'object') return '';
  return summaryFrom(item.body, item.title);
}
