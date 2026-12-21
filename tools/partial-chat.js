/* =====================================================================
   💬 라라 대화 — 로컬 서버가 중계하는 피클 실시간 대화
   화면은 로컬(127.0.0.1)과만 이야기하고, 토큰은 브라우저로 오지 않는다.
   ===================================================================== */

const lara = {
  phase: 'connecting',
  connected: false,
  info: null,
  messages: [],
  cardStates: new Map(),
  typing: '',
  sending: false,
  historyLoaded: false,
  es: null,
  readTimer: null,
  panelOpen: false,
  lastHtml: null, // 지난번에 그린 대화 HTML — 같으면 DOM 을 다시 그리지 않는다
};

/* 보내기 전에 대기하는 첨부(사진·파일) */
const attach = {
  items: [],
  seq: 0,
  limit: 10,
  maxBytes: 20 * 1024 * 1024,
};

const ATT_EXT = /\.(jpe?g|png|heic|gif|webp|pdf|txt|md|csv|docx?|xlsx?|pptx?|zip|js|mjs|ts|py|json|jsonl|html|css|bat|sh|log)$/i;
const ATT_IMAGE = /\.(jpe?g|png|gif|webp)$/i;

const CARD_LABELS = {
  choice: '선택',
  approval: '승인 요청',
  otp: '인증번호',
  login: '로그인',
  browser: '브라우저',
  payment_card: '카드 등록',
  connection: '연결',
  connections: '연결',
  suggestions: '제안',
  card: '확인',
};

const APPROVAL_LABELS = { approve: '승인', approve_always: '항상 승인', decline: '거절' };

function laraEsc(v) {
  return window.LaraMD ? window.LaraMD.esc(v) : String(v == null ? '' : v);
}

/* 경로 규칙은 public/lara-paths.js 한 곳 — 라라가 적은 downloads/ · work/ · browser/ · sheets/
   경로도 메시지의 inline_images·inline_files 표를 거쳐 attachments/ 주소로 바뀐다.
   (lara-paths.js 가 없는 예전 화면을 만나도 attachments/ 만은 그대로 띄운다) */
function laraResolveUrl(u) {
  const s = String(u || '').trim();
  if (/^attachments\//.test(s) && !s.includes('..')) return '/api/local/attachment?path=' + encodeURIComponent(s);
  return '';
}

function laraMarkdown(text, m) {
  if (!window.LaraMD) return laraEsc(text).replace(/\n/g, '<br>');
  const resolveUrl = window.LaraPaths ? window.LaraPaths.resolver(m) : laraResolveUrl;
  return window.LaraMD.render(text, { resolveUrl: resolveUrl });
}

/** 보관함에서도 메시지의 첨부·별칭 연결을 잃지 않도록 본문에 안전한 링크를 남긴다. */
function laraArchiveText(text, message) {
  const m = message || {};
  const paths = window.LaraPaths;
  if (!paths) return text;
  let body = String(text || '');
  const refs = new Set([...(m.attachments || []), ...(m.files || []), m.path].filter(p => typeof p === 'string'));
  for (const hit of [...paths.inlineImages(m), ...paths.inlineDocs(m)]) {
    const url = paths.url(hit.path);
    body = body.split('(' + hit.alias + ')').join('(' + url + ')');
    refs.add(hit.path);
  }
  for (const raw of refs) {
    const p = paths.safePath(raw);
    if (!p) continue;
    const url = paths.url(p);
    if (body.includes(url)) continue;
    const name = p.split('/').pop().replace(/[\[\]]/g, '');
    body += '\n\n' + (paths.isImage(p) ? '!' : '') + '[' + name + '](' + url + ')';
  }
  return body;
}

async function laraApi(path, opts) {
  const init = { method: (opts && opts.method) || 'GET', cache: 'no-store', headers: { 'x-raratalk': '1', 'x-laratalk': '1' } };
  if (opts && opts.body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  try {
    const res = await fetch(path, init);
    let data = null;
    try {
      data = await res.json();
    } catch {}
    return { ok: res.ok, status: res.status, data: data };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: '로컬 서버에 연결하지 못했어요' };
  }
}

/* ── 메시지 정리 ───────────────────────────────────────────────────── */

function laraKey(m) {
  if (m.role === 'assistant') return 'a:' + m.id + ':' + m.seq;
  if (m.role === 'card') return 'c:' + m.id;
  if (m.role === 'subagent') return 's:' + m.id + ':' + m.seq;
  return 'u:' + m.id;
}

function laraNorm(it) {
  if (!it || typeof it !== 'object') return null;
  const role = it.role === 'user' ? 'user' : it.role === 'agent_request' ? 'card' : it.role === 'subagent' ? 'subagent' : 'assistant';
  const id = String(it.id || (role + '-' + (it.seq || Math.random())));
  return {
    id: id,
    role: role,
    seq: Number(it.seq) || 0,
    at: Number(it.at) || 0,
    text: it.text == null ? '' : String(it.text),
    request: it.request || null,
    state: it.state || '',
    title: it.title || '',
    path: it.path || '',
    attachments: Array.isArray(it.attachments) ? it.attachments : [],
    files: Array.isArray(it.files) ? it.files : [],
    // 라라가 답장에 적은 경로 → 피클이 첨부로 저장한 경로 (그림·문서를 띄울 때 쓴다)
    inline_images: laraInlineField(it.inline_images),
    inline_files: laraInlineField(it.inline_files),
  };
}

/** inline_images · inline_files 처럼 '적힌 경로 → 저장된 경로' 표만 골라 담는다. */
function laraInlineField(src) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const k of Object.keys(src)) {
    const v = src[k];
    if (typeof v === 'string' && v) out[k] = v;
  }
  return out;
}

function laraMerge(items, replace) {
  if (replace) lara.messages = [];
  let added = 0;
  for (const raw of items || []) {
    const m = laraNorm(raw);
    if (!m) continue;
    const k = laraKey(m);
    const i = lara.messages.findIndex((x) => laraKey(x) === k);
    if (i >= 0) lara.messages[i] = Object.assign({}, lara.messages[i], m);
    else {
      lara.messages.push(m);
      added++;
    }
  }
  lara.messages.sort((a, b) => (a.seq || 0) - (b.seq || 0) || (a.at || 0) - (b.at || 0));
  return added;
}

function laraSplitBubbles(text) {
  const s = String(text || '');
  const out = [];
  const re = /<bubble>([\s\S]*?)<\/bubble>/g;
  let m;
  while ((m = re.exec(s))) out.push(String(m[1]).trim());
  if (out.length) {
    const kept = out.filter((x) => x);
    if (kept.length) return kept;
  }
  const plain = s.replace(/<\/?bubble>/g, '').trim();
  return plain ? [plain] : [];
}

/* ── 말풍선·카드 액션: 📋 복사 · 🛠️ 코덱스로 전달 · 📌 보관 ──────────
   라라가 보낸 말풍선·카드 아래에 붙는 작은 단추 세 개.
   · 복사: 그 말풍선(카드)의 본문 글자를 클립보드로 — 단추 글자는 섞이지 않는다.
   · 코덱스로 전달: 같은 글자를 오른쪽 🛠️ PC 작업(코덱스) 지시칸에 넣고 포커스를 옮긴다.
     쓰던 지시가 있으면 지우지 않고 두 줄 띄워 뒤에 잇는다.
   · 보관: 같은 글자를 📁 작업 보관함(왼쪽 사이드바)에 담는다. 첫 줄이 제목이 된다. */

function laraFindMsg(id) {
  const key = String(id || '');
  if (!key) return null;
  return lara.messages.find((x) => String(x.id) === key) || null;
}

/** 말풍선(part 번째 버블)·카드에서 읽어 낸 순수 텍스트. */
function laraPlainText(kind, m, part) {
  if (!m) return '';
  if (kind === 'card') {
    const r = m.request || {};
    const rows = [];
    const q = String(r.question || r.title || r.subject || '').trim();
    if (q) rows.push(q);
    const where = [r.service, r.site]
      .map((v) => String(v || '').trim())
      .filter(Boolean)
      .join(' · ');
    if (where) rows.push(where);
    return rows.join('\n');
  }
  if (m.role === 'assistant') {
    const bubbles = laraSplitBubbles(m.text);
    if (typeof part === 'number' && bubbles[part] != null) return bubbles[part];
    return bubbles.length ? bubbles.join('\n\n') : String(m.text || '');
  }
  return String(m.text == null ? '' : m.text);
}

/** 말풍선·카드 아래 단추 줄. kind: 'bubble' | 'card', part: 버블 번호 */
function laraActsHtml(m, kind, part) {
  const id = laraEsc(m.id);
  const isBubble = kind === 'bubble';
  const p = isBubble ? ` data-copy-part="${Number(part) || 0}"` : '';
  const copy = isBubble ? ` data-copy-msg="${id}"` : ` data-copy-card="${id}"`;
  const codex = isBubble ? ` data-codex-msg="${id}"` : ` data-codex-card="${id}"`;
  const keep = isBubble ? ` data-arch-msg="${id}"` : ` data-arch-card="${id}"`;
  return (
    '<div class="msg-acts">' +
    `<button type="button" class="msg-act"${copy}${p} title="이 내용을 클립보드로 복사" aria-label="이 내용을 복사">📋 복사</button>` +
    `<button type="button" class="msg-act"${codex}${p} title="🛠️ PC 작업(코덱스) 지시칸에 넣기" aria-label="코덱스로 전달">🛠️ 코덱스로 전달</button>` +
    `<button type="button" class="msg-act"${keep}${p} title="📁 작업 보관함에 담아 두기" aria-label="작업 보관함에 보관">📌 보관</button>` +
    '</div>'
  );
}

/** 클립보드 복사 — 권한이 없으면 임시 입력칸으로 대신한다. */
async function laraCopyText(text, okMsg) {
  const s = String(text == null ? '' : text);
  if (!s.trim()) {
    showToast('복사할 내용이 없어요');
    return false;
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(s);
      showToast(okMsg || '복사했어요');
      return true;
    }
  } catch {}
  let ok = false;
  try {
    const ta = document.createElement('textarea');
    ta.value = s;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ok = document.execCommand('copy');
    ta.remove();
  } catch {
    ok = false;
  }
  showToast(ok ? okMsg || '복사했어요' : '복사하지 못했어요');
  return ok;
}

/** 코덱스 지시칸(#cxPrompt)에 넣고 포커스를 옮긴다. 쓰던 글은 지우지 않고 뒤에 잇는다. */
function laraToCodex(text) {
  const body = String(text == null ? '' : text).replace(/\s+$/, '');
  if (!body.trim()) {
    showToast('코덱스로 전달할 내용이 없어요');
    return false;
  }
  // 작업판을 🛠️ PC 작업으로 바꿔 넣은 곳이 보이게 한다(좁은 화면은 단일 탭이라 자동 전환).
  if (typeof window.setView === 'function') window.setView('codex');
  const ta = document.getElementById('cxPrompt');
  if (!ta) {
    showToast('🛠️ PC 작업 지시칸을 찾지 못했어요');
    return false;
  }
  const cur = String(ta.value || '').replace(/\s+$/, '');
  ta.value = cur ? cur + '\n\n' + body : body;
  try {
    ta.focus();
    const end = ta.value.length;
    ta.setSelectionRange(end, end);
  } catch {}
  showToast('🛠️ PC 작업 지시칸에 넣었어요 · ▶ 실행을 누르면 돼요');
  return true;
}

/* ── 시간 ──────────────────────────────────────────────────────────── */

function laraTime(at) {
  if (!at) return '';
  const d = new Date(Number(at) * 1000);
  if (isNaN(d.getTime())) return '';
  const h = d.getHours();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return (h < 12 ? '오전 ' : '오후 ') + h12 + ':' + String(d.getMinutes()).padStart(2, '0');
}

function laraDay(at) {
  if (!at) return '';
  const d = new Date(Number(at) * 1000);
  if (isNaN(d.getTime())) return '';
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return '오늘';
  const y = new Date(now.getTime() - 86400000);
  if (d.toDateString() === y.toDateString()) return '어제';
  const md = d.getMonth() + 1 + '월 ' + d.getDate() + '일';
  return d.getFullYear() !== now.getFullYear() ? d.getFullYear() + '년 ' + md : md;
}

/* ── 그리기 ────────────────────────────────────────────────────────── */

function laraAvatarLetter() {
  const name = (lara.info && lara.info.character && lara.info.character.name) || '라라';
  return name.slice(0, 1);
}

function laraImageTag(m) {
  const path = String(m.path || '');
  const attachments = Array.isArray(m.attachments) ? m.attachments : [];
  const files = Array.isArray(m.files) ? m.files : [];
  const local = Array.isArray(m.localFiles) ? m.localFiles : [];
  let out = '';
  const shown = new Set();
  // 방금 붙여 보낸 파일은 이 PC 파일을 바로 띄운다(서버에서 다시 받아오지 않게).
  for (const lf of local) {
    if (!lf) continue;
    if (lf.ref) shown.add(String(lf.ref));
    const name = lf.name || (lf.kind === 'image' ? '첨부 그림' : '파일');
    if (lf.kind === 'image' && lf.url) {
      out += `<img class="md-img" src="${laraEsc(lf.url)}" alt="${laraEsc(name)}" title="눌러서 크게 보기" data-img-name="${laraEsc(name)}" loading="lazy">`;
    } else {
      // 누르면 팝업으로 파일 내용(텍스트)이나 원본 열기·다운로드를 보여 준다.
      out += `<span class="file-chip" role="button" tabindex="0" title="눌러서 미리보기" data-file-name="${laraEsc(name)}"${lf.ref ? ` data-file-path="${laraEsc(lf.ref)}"` : ''}>📎 ${laraEsc(name)}</span>`;
    }
  }
  const imgs = [];
  const docs = [];
  for (const p of [...attachments, ...files]) {
    if (!p || shown.has(String(p))) continue;
    if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(String(p))) imgs.push(p);
    else docs.push(p);
  }
  // 라라가 답장에 적은 경로(downloads/… · work/…)의 그림은 피클이 첨부로 저장해 두고
  // inline_images 표로 알려 준다. 본문에서 이미 그려진 것은 건너뛰고 나머지만 띄운다.
  const body = String(m.text || '');
  if (window.LaraPaths) {
    for (const hit of window.LaraPaths.inlineImages(m)) {
      if (!hit || !hit.path || shown.has(hit.path)) continue;
      if (body.includes(hit.alias) || body.includes(hit.path)) continue;
      imgs.push(hit.path);
      shown.add(hit.path);
    }
  }
  for (const p of imgs) {
    out += `<img class="md-img" src="/api/local/attachment?path=${encodeURIComponent(p)}" alt="첨부 그림" title="눌러서 크게 보기" loading="lazy">`;
  }
  for (const p of docs) {
    const name = String(p).split('/').pop() || '파일';
    out += `<a class="file-chip" href="/api/local/attachment?path=${encodeURIComponent(p)}" target="_blank" rel="noopener" title="눌러서 미리보기" data-file-name="${laraEsc(name)}" data-file-path="${laraEsc(p)}">📎 ${laraEsc(name)}</a>`;
  }
  if (window.LaraPaths) {
    for (const hit of window.LaraPaths.inlineDocs(m)) {
      if (!hit || !hit.path || shown.has(hit.path)) continue;
      if (body.includes(hit.alias) || body.includes(hit.path)) continue;
      shown.add(hit.path);
      const name = hit.path.split('/').pop() || '파일';
      out += `<a class="file-chip" href="/api/local/attachment?path=${encodeURIComponent(hit.path)}" target="_blank" rel="noopener" title="눌러서 미리보기" data-file-name="${laraEsc(name)}" data-file-path="${laraEsc(hit.path)}">📎 ${laraEsc(name)}</a>`;
    }
  }
  if (path) {
    if (/\.(png|jpe?g|gif|webp)$/i.test(path)) {
      out += `<img class="md-img" src="/api/local/attachment?path=${encodeURIComponent(path)}" alt="그림" title="눌러서 크게 보기" loading="lazy">`;
    } else {
      const name = path.split('/').pop() || '파일';
      out += `<a class="file-chip" href="/api/local/attachment?path=${encodeURIComponent(path)}" target="_blank" rel="noopener" title="눌러서 미리보기" data-file-name="${laraEsc(name)}" data-file-path="${laraEsc(path)}">📎 ${laraEsc(name)}</a>`;
    }
  }
  return out;
}

function laraCardBody(m, kind, pending) {
  const r = m.request || {};
  const st = lara.cardStates.get(m.id) || {};
  const rid = laraEsc(m.id);
  let html = '';

  if (kind === 'otp') {
    if (pending) {
      html +=
        `<div class="pcard-input"><input class="otp-input" data-request="${rid}" inputmode="numeric" autocomplete="one-time-code" placeholder="인증번호">` +
        `<button class="btn-primary" data-otp="${rid}" type="button">보내기</button></div>`;
    }
    return html;
  }

  if (kind === 'browser') {
    if (r.question) html += `<div class="pcard-q">${laraEsc(r.question)}</div>`;
    html += `<div class="pcard-state">피클 앱의 브라우저에서 이어서 진행해 주세요. (PC 창에서는 열리지 않아요)</div>`;
    return html;
  }

  let options = [];
  if (kind === 'approval') {
    const raw = Array.isArray(r.approval_options) && r.approval_options.length ? r.approval_options : r.options || [];
    options = raw.map((o) =>
      typeof o === 'string' ? { id: o, label: APPROVAL_LABELS[o] || o } : { id: o.id, label: o.label || o.id },
    );
  } else if (kind === 'login') {
    const methods = Array.isArray(r.methods) ? r.methods : [];
    const names = Array.isArray(r.method_names) ? r.method_names : [];
    options = methods.map((mth, i) => ({ id: mth, label: names[i] || mth }));
  } else if (Array.isArray(r.options)) {
    options = r.options
      .filter((o) => o && typeof o === 'object')
      .map((o) => ({ id: o.id, label: (o.emoji ? o.emoji + ' ' : '') + (o.label || o.id) }));
  }

  if (options.length) {
    html += '<div class="pcard-opts">';
    options.forEach((o, i) => {
      const rec = Number(r.recommended) === i ? ' rec' : '';
      const chosen = st.option_id && String(st.option_id) === String(o.id) ? ' ✔' : '';
      html += `<button class="pcard-opt${rec}" data-answer="${rid}|${laraEsc(o.id)}" type="button"${pending ? '' : ' disabled'}>${laraEsc(o.label)}${chosen}</button>`;
    });
    html += '</div>';
  }
  return html;
}

function laraRenderCard(m) {
  const r = m.request || {};
  const kind = String(r.kind || 'card');
  const st = lara.cardStates.get(m.id) || {};
  const state = st.state || m.state || 'pending';
  const pending = !state || state === 'pending' || state === 'sending';
  const label = CARD_LABELS[kind] || '확인';
  const q = r.question || r.title || r.subject || '';
  let html = '<div class="msg her"><div class="who">' + laraEsc(laraAvatarLetter()) + '</div><div class="col"><div class="pcard">';
  html += `<div class="pcard-top">라라 · ${laraEsc(label)}</div>`;
  if (q) html += `<div class="pcard-q">${laraEsc(q)}</div>`;
  if (r.service || r.site) html += `<div class="pcard-state">${laraEsc(r.service || '')}${r.site ? ' · ' + laraEsc(r.site) : ''}</div>`;
  if (r.screenshot) html += `<img class="pcard-shot" src="/api/local/attachment?path=${encodeURIComponent(r.screenshot)}" alt="화면" loading="lazy">`;
  html += laraCardBody(m, kind, pending);
  let stateText = '';
  if (state === 'answered') stateText = st.label ? '답변함 · ' + st.label : '답변을 보냈어요';
  else if (state === 'dismissed') stateText = '넘겼어요';
  else if (state === 'sending') stateText = '보내는 중…';
  else if (kind === 'browser' || kind === 'otp') stateText = '';
  else if (!pending) stateText = '처리됨';
  if (stateText) html += `<div class="pcard-state">${laraEsc(stateText)}</div>`;
  html += laraActsHtml(m, 'card');
  html += '</div><div class="msg-meta"><span>' + laraEsc(laraTime(m.at)) + '</span></div></div></div>';
  return html;
}

function laraRenderMessage(m, lastDayRef) {
  let html = '';
  const day = laraDay(m.at);
  if (day && day !== lastDayRef.value) {
    html += '<div class="day-div"><span>' + laraEsc(day) + '</span></div>';
    lastDayRef.value = day;
  }
  if (m.role === 'card') return html + laraRenderCard(m);
  if (m.role === 'subagent') {
    return (
      html +
      '<div class="msg her"><div class="who">' +
      laraEsc(laraAvatarLetter()) +
      '</div><div class="col"><div class="bubble md"><p>📄 <b>' +
      laraEsc(m.title || '작업') +
      '</b></p></div><div class="msg-meta"><span>' +
      laraEsc(laraTime(m.at)) +
      '</span></div></div></div>'
    );
  }
  if (m.role === 'user') {
    const failed = m.failed ? ' failed' : '';
    let meta = `<span>${laraEsc(laraTime(m.at))}</span>`;
    if (m.local && !m.failed) meta = '<span class="st pending">전송 중</span>' + meta;
    if (m.failed) meta = '<span class="st failed">전송 실패</span><button class="retry-btn" data-retry="' + laraEsc(m.id) + '" type="button">다시 보내기</button>' + meta;
    // 사진만 보낸 경우에는 빈 말풍선을 그리지 않는다.
    const bubble = String(m.text || '').trim() ? '<div class="bubble' + failed + '">' + laraEsc(m.text) + '</div>' : '';
    return html + '<div class="msg me"><div class="col">' + bubble + laraImageTag(m) + '<div class="msg-meta">' + meta + '</div></div></div>';
  }
  // 라라(어시스턴트)
  const bubbles = laraSplitBubbles(m.text);
  if (!bubbles.length && !(m.attachments || []).length && !m.path) return html;
  const list = bubbles.length ? bubbles : [''];
  list.forEach((b, i) => {
    html +=
      '<div class="msg her">' +
      (i === 0 ? '<div class="who">' + laraEsc(laraAvatarLetter()) + '</div>' : '<div class="who" style="visibility:hidden"></div>') +
      '<div class="col"><div class="bubble md">' + laraMarkdown(b, m) +
      (i === 0 ? laraImageTag(m) : '') +
      '</div>' +
      laraActsHtml(m, 'bubble', i) +
      (i === list.length - 1 ? '<div class="msg-meta"><span>' + laraEsc(laraTime(m.at)) + '</span></div>' : '') +
      '</div></div>';
  });
  return html;
}

function laraTypingHtml() {
  if (!lara.typing) return '';
  return (
    '<div class="typing"><span class="dots"><span></span><span></span><span></span></span><span>' +
    laraEsc(lara.typing) +
    '</span></div>'
  );
}

function laraEmptyHtml() {
  const info = lara.info || {};
  if (lara.phase === 'connecting' || lara.phase === 'starting') {
    return '<div class="chat-empty"><b>피클에 연결하는 중…</b>잠시만 기다려 주세요.</div>';
  }
  if (lara.phase === 'error') {
    const retry = info.has_session
      ? '<button class="btn-primary" onclick="chatReconnect()" type="button">다시 연결</button>'
      : '<button class="btn-primary" onclick="chatStartKakao()" type="button">카카오로 피클 연결</button>';
    return '<div class="chat-empty"><b>피클에 연결하지 못했어요</b>' + laraEsc(info.error || '') + '<br>' + retry + '</div>';
  }
  if (info.auth_waiting) {
    return (
      '<div class="chat-empty"><b>브라우저에서 카카오 로그인을 마쳐 주세요</b>' +
      '로그인이 끝나면 이 창이 자동으로 이어집니다.<br>자동으로 넘어오지 않으면 위 <b>피클 연결</b>의 붙여넣기 칸을 써 주세요.</div>'
    );
  }
  return (
    '<div class="chat-empty"><b>라라와 대화를 시작해 볼까요?</b>' +
    '피클에 연결하면 폰의 라라 대화가 이 창에 그대로 이어집니다.<br>' +
    '<button class="btn-primary" onclick="chatStartKakao()" type="button">카카오로 피클 연결</button></div>'
  );
}

function laraRender() {
  const body = document.getElementById('chatBody');
  if (!body) return;
  const html = laraHtml();
  // 바뀐 것이 없으면 다시 그리지 않는다. (예전에는 상태 알림이 올 때마다 통째로
  //  innerHTML 을 갈아 끼워, 타이핑 중에도 화면이 계속 다시 계산됐다.)
  if (html === lara.lastHtml) {
    laraUpdateHead();
    laraUpdateSendBtn();
    return;
  }
  const near = body.scrollHeight - body.scrollTop - body.clientHeight < 160;
  lara.lastHtml = html;
  body.innerHTML = html;
  laraUpdateHead();
  laraUpdateSendBtn();
  if (near) body.scrollTop = body.scrollHeight;
  laraMarkRead();
}

/** 대화창에 넣을 HTML — 이 값이 같으면 화면을 다시 그리지 않는다. */
function laraHtml() {
  let html = '';
  if (!lara.connected && !lara.messages.length) {
    html = laraEmptyHtml();
  } else if (!lara.messages.length) {
    html = '<div class="chat-empty"><b>아직 대화가 없어요</b>라라에게 말을 걸어 보세요.</div>' + laraTypingHtml();
  } else {
    const lastDay = { value: '' };
    for (const m of lara.messages) html += laraRenderMessage(m, lastDay);
    html += laraTypingHtml();
  }
  return html;
}

function laraUpdateHead() {
  const info = lara.info || {};
  const nameEl = document.getElementById('chatName');
  const statusEl = document.getElementById('chatHeadStatus');
  const avaEl = document.getElementById('chatAva');
  const name = (info.character && info.character.name) || '라라';
  if (nameEl) nameEl.textContent = '💬 ' + name + ' 실시간 대화';
  if (avaEl) avaEl.textContent = name.slice(0, 1);
  const sbAva = document.getElementById('sbAva');
  if (sbAva) sbAva.textContent = name.slice(0, 1);
  if (statusEl) {
    let text;
    if (lara.phase === 'connected') text = '피클 연결됨 · 실시간 수신 중';
    else if (lara.phase === 'connecting' || lara.phase === 'starting') text = '연결하는 중…';
    else if (lara.phase === 'reconnecting') text = '다시 연결하는 중…';
    else if (lara.phase === 'error') text = '연결 오류 · ' + String(info.error || '').slice(0, 40);
    else text = '로그인이 필요해요';
    statusEl.textContent = text;
  }
  const badge = document.getElementById('connBadge');
  const label = document.getElementById('connText');
  const panelLabel = document.getElementById('connSetLabel');
  if (panelLabel) panelLabel.textContent = '피클 연결/설정';
  let state = lara.phase;
  if (state === 'starting') state = 'connecting';
  if (state === 'connected' && lara.info && lara.info.stream === 'reconnecting') state = 'reconnecting';
  const stateText =
    state === 'connected' ? '연결됨' : state === 'reconnecting' ? '재연결 중' : state === 'error' ? '연결 오류' : state === 'connecting' ? '연결 중' : '로그인 필요';
  if (badge) badge.setAttribute('data-state', state || 'connecting');
  if (label) label.textContent = stateText;
  const mini = document.getElementById('chatConnBadge');
  const miniText = document.getElementById('chatConnText');
  if (mini) mini.setAttribute('data-state', state || 'connecting');
  if (miniText) miniText.textContent = stateText;
  const logout = document.getElementById('logoutBtn');
  if (logout) logout.disabled = lara.phase !== 'connected';
}

function laraUpdateSendBtn() {
  const btn = document.getElementById('chatSendBtn');
  if (btn) {
    const hasReady = attach.items.some((a) => a.status === 'ready');
    const hasAny = attach.items.length > 0;
    btn.disabled = !!lara.sending || !lara.connected;
    btn.title = !lara.connected ? '피클에 연결되면 보낼 수 있어요' : hasReady ? `첨부 ${attach.items.filter((a) => a.status === 'ready').length}개와 함께 보내기` : '전송';
    btn.dataset.hasAtt = hasAny ? '1' : '0';
  }
  const ta = document.getElementById('chatInput');
  if (ta) ta.disabled = false;
  const ab = document.getElementById('attachBtn');
  if (ab) ab.disabled = !lara.connected;
}

function laraScroll(force) {
  const body = document.getElementById('chatBody');
  if (!body) return;
  const near = body.scrollHeight - body.scrollTop - body.clientHeight < 160;
  if (force || near) body.scrollTop = body.scrollHeight;
}

function laraMarkRead() {
  if (!lara.connected) return;
  const last = lara.messages.reduce((m, x) => Math.max(m, x.seq || 0), 0);
  if (!last) return;
  clearTimeout(lara.readTimer);
  lara.readTimer = setTimeout(() => {
    laraApi('/api/local/read', { method: 'POST', body: { seq: last } });
  }, 2500);
}

/* ── 연결 패널 ─────────────────────────────────────────────────────── */

function toggleConnPanel(force) {
  const open = typeof force === 'boolean' ? force : !lara.panelOpen;
  lara.panelOpen = open;
  const modal = document.getElementById('connPanel');
  const body = document.getElementById('setBody');
  if (body) body.classList.toggle('open', open);
  if (modal) {
    modal.classList.toggle('open', open);
    if (open) {
      const x = modal.querySelector('.conn-x');
      if (x) x.focus();
    }
  }
  if (open) laraRenderConn();
}

function laraRenderConn() {
  const el = document.getElementById('connBody');
  if (!el) return;
  const info = lara.info || {};
  let html = '';
  if (lara.phase === 'connected') {
    const me = (info.me && info.me.display_name) || '';
    html += '<div class="conn-row"><span class="st done">연결됨</span><span class="conn-desc" style="margin:0">' + (me ? laraEsc(me) + ' 님 계정' : '피클 계정') + '</span></div>';
    html +=
      '<div class="conn-desc">대화방: <b>' +
      laraEsc((info.room && info.room.title) || '라라') +
      '</b><br>새 메시지는 실시간으로 도착하고, 여기서 보낸 글은 폰 피클 앱과 같은 대화에 남습니다.</div>';
    html +=
      '<div class="conn-actions"><button class="btn-secondary" onclick="chatRefresh(true)" type="button">대화 새로고침</button>' +
      '<button class="btn-secondary" onclick="chatLogout()" type="button">로그아웃</button></div>';
  } else if (lara.phase === 'connecting' || lara.phase === 'starting') {
    html += '<div class="conn-row"><span class="st pending">연결 중</span></div><div class="conn-desc">피클에 연결하고 있어요…</div>';
  } else if (lara.phase === 'error') {
    html += '<div class="conn-row"><span class="st failed">연결 오류</span></div>';
    if (info.error) html += '<div class="chat-warn" style="margin-top:10px">' + laraEsc(info.error) + '</div>';
    html +=
      '<div class="conn-actions">' +
      (info.has_session
        ? '<button class="btn-primary" onclick="chatReconnect()" type="button">다시 연결</button>'
        : '<button class="btn-primary" onclick="chatStartKakao()" type="button">카카오로 피클 연결</button>') +
      (info.has_session ? '<button class="btn-secondary" onclick="chatStartKakao()" type="button">카카오로 다시 로그인</button>' : '') +
      '</div>';
  } else {
    html +=
      '<div class="conn-desc"><b>라라와 실시간으로 대화하려면 피클에 연결해 주세요.</b><br>'
      + '아래 버튼을 누르면 브라우저에서 카카오 로그인이 열립니다. 피클 앱과 같은 계정으로 로그인하면 됩니다.</div>';
    html += '<div class="conn-actions"><button class="btn-primary" onclick="chatStartKakao()" type="button">카카오로 피클 연결</button></div>';
    if (info.auth_waiting) {
      html += '<div class="conn-desc" style="color:var(--blue)">브라우저에서 카카오 로그인을 마쳐 주세요. 끝나면 이 창이 자동으로 이어집니다.</div>';
    }
    if (info.error) html += '<div class="chat-warn" style="margin-top:10px">' + laraEsc(info.error) + '</div>';
    html +=
      '<div class="login-help">자동으로 넘어오지 않으면 브라우저 주소창에 남은 <b>kakao41aa…://oauth?code=…</b> 주소를 복사해 아래에 붙여넣어 주세요.' +
      '<div class="paste-row"><input id="pasteCode" placeholder="kakao41aae57a320049f89503212f8452b399://oauth?code=...">' +
      '<button class="mini-btn" onclick="chatPasteCode()" type="button">확인</button></div></div>';
  }
  el.innerHTML = html;
}

async function chatStartKakao() {
  const r = await laraApi('/api/auth/kakao/start', { method: 'POST' });
  if (r.ok) {
    showToast('브라우저에서 카카오 로그인을 마쳐 주세요');
    if (lara.info) lara.info.auth_waiting = true;
    toggleConnPanel(true);
    laraRender();
  } else {
    showToast('카카오 로그인을 시작하지 못했어요');
  }
}

async function chatReconnect() {
  showToast('다시 연결하는 중…');
  const r = await laraApi('/api/local/reconnect', { method: 'POST' });
  if (r.ok && r.data && r.data.ok) showToast('피클에 다시 연결됐어요');
  else showToast('아직 연결되지 않았어요 · ' + ((r.data && (r.data.error || r.data.message)) || '잠시 뒤 다시 시도해 주세요'));
  if (r.data) laraOnServerState(r.data);
}

async function chatPasteCode() {
  const el = document.getElementById('pasteCode');
  const text = el ? el.value.trim() : '';
  if (!text) {
    showToast('붙여넣은 값이 비어 있어요');
    return;
  }
  showToast('확인하는 중…');
  const r = await laraApi('/api/auth/kakao/paste', { method: 'POST', body: { text: text } });
  if (!r.ok) {
    showToast((r.data && r.data.error) || '카카오 로그인에 실패했어요');
    laraRenderConn();
  }
}

async function chatLogout() {
  if (!window.confirm('피클 로그아웃할까요?\n이 PC에 저장된 로그인 정보가 지워집니다. 폰 피클 앱은 그대로예요.')) return;
  const r = await laraApi('/api/auth/logout', { method: 'POST' });
  if (r.ok) {
    lara.messages = [];
    lara.cardStates.clear();
    lara.historyLoaded = false;
    lara.typing = '';
    showToast('로그아웃했어요');
    await laraFetchState();
    laraRender();
    laraRenderConn();
    toggleConnPanel(true);
  }
}

async function chatRefresh(manual) {
  if (!lara.connected) {
    if (manual) toggleConnPanel(true);
    return;
  }
  const btn = document.getElementById('chatRefreshBtn');
  if (btn) btn.disabled = true;
  try {
    const r = await laraApi('/api/local/history?limit=200');
    if (r.ok && r.data) {
      laraMerge(r.data.messages, true);
      for (const c of r.data.card_states || []) {
        if (c && c.id) lara.cardStates.set(String(c.id), { state: c.state || 'answered', option_id: c.option_id || '' });
      }
      lara.historyLoaded = true;
      if (manual) showToast('대화를 새로 불러왔어요');
    } else if (manual) {
      showToast('대화를 불러오지 못했어요');
    }
  } finally {
    if (btn) btn.disabled = false;
    laraRender();
    laraScroll(true);
  }
}

/* ── 프로그램 업데이트 ─────────────────────────────────────────────── */
let laraUpdating = false;

async function laraWaitForRestart(previousInstance) {
  const until = Date.now() + 60000;
  while (Date.now() < until) {
    try {
      const res = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(1500) });
      const health = await res.json();
      if (res.ok && ['raratalk-pc', 'laratalk-pc'].includes(health.app) && health.instance && health.instance !== previousInstance) return true;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function laraUpdateAndReload() {
  if (laraUpdating) return;
  laraUpdating = true;
  const btn = document.getElementById('programUpdateBtn');
  if (btn) { btn.disabled = true; btn.textContent = '🔄 확인 중…'; btn.setAttribute('aria-busy', 'true'); }
  try {
    const result = await laraApi('/api/local/update-and-reload', { method: 'POST' });
    if (!result.ok || !result.data) {
      showToast((result.data && result.data.error) || result.error || '업데이트를 확인하지 못했어요');
      return;
    }
    if (result.data.status === 'current' && !result.data.restart) {
      showToast('이미 최신 버전이에요');
      return;
    }
    if (result.data.restart) {
      if (btn) btn.textContent = '🔄 재시작 중…';
      showToast('업데이트를 받았어요. 서버를 다시 시작하고 있어요');
      if (!(await laraWaitForRestart(result.data.previousInstance))) {
        showToast('서버 재시작을 확인하지 못했어요. 잠시 뒤 다시 시도하거나 라라톡PC.bat를 실행해 주세요.');
        return;
      }
    }
    showToast('업데이트 완료! 새로고침합니다');
    await new Promise((resolve) => setTimeout(resolve, 900));
    location.reload();
  } catch {
    showToast('업데이트를 확인하지 못했어요. 다시 시도해 주세요.');
  } finally {
    laraUpdating = false;
    if (btn) { btn.disabled = false; btn.textContent = '🔄 업데이트'; btn.removeAttribute('aria-busy'); }
  }
}

/* ── 전송 · 카드 답변 ───────────────────────────────────────────────── */

/* ── 입력창 높이 (타자 렉 없이) ────────────────────────────────────────
   예전에는 글자 하나 칠 때마다 height 쓰기 + scrollHeight 읽기로 3단 화면 전체를
   다시 계산해 타이핑이 밀렸다. 이제
     · requestAnimationFrame 으로 묶어 한 프레임에 한 번만 계산한다(조합 입력·연타 포함),
     · 값이 그대로거나 줄 수·길이가 그대로면 DOM 을 건드리지 않고,
     · 레이아웃은 partial-shell.css 의 contain 이 채팅 칸 안에 가둔다. */
const taGrow = { frame: 0, value: null, lines: 1, length: -1, height: 0 };

function chatAutoGrow(ta) {
  if (!ta) return;
  if (taGrow.frame) return; // 이미 이번 프레임에 예약돼 있다
  taGrow.frame = requestAnimationFrame(() => {
    taGrow.frame = 0;
    const v = ta.value;
    if (v === taGrow.value) return; // 값 그대로 → DOM 쓰기 없음
    const lines = 1 + (v.match(/\n/g) || []).length;
    const sameShape = taGrow.height > 0 && lines === taGrow.lines && v.length === taGrow.length;
    taGrow.value = v;
    taGrow.lines = lines;
    taGrow.length = v.length;
    if (sameShape) return; // 줄 수·길이가 같으면 높이도 같다
    ta.style.height = 'auto';
    taGrow.height = Math.min(Math.max(ta.scrollHeight, 42), 160);
    ta.style.height = taGrow.height + 'px';
  });
}

/** ```card 안의 버튼 — prompt 텍스트를 입력창에 넣거나(기본) 바로 보낸다(prompt!:). */
function chatUsePrompt(text, sendNow) {
  const body = String(text == null ? '' : text);
  const ta = document.getElementById('chatInput');
  if (!ta) return;
  ta.value = body;
  chatAutoGrow(ta);
  ta.focus();
  if (sendNow && lara.connected && body.trim()) {
    chatSend();
  } else if (sendNow && !lara.connected) {
    showToast('피클에 연결된 뒤에 보낼 수 있어요');
    toggleConnPanel(true);
  } else {
    showToast('입력창에 넣었어요 · Enter 로 보내면 돼요');
  }
}

/* ── prompt: 링크 · 📸 새 견적서 사진 (피클 앱 미니앱용 주소를 PC 에서도) ──────────
   피클 앱 안에서는 `prompt:` 주소가 '그 문구를 라라에게 보내기'를 뜻한다. 하지만 라라톡 PC 는
   그냥 브라우저라서, 눌러도 아무 일이 없다(브라우저가 모르는 주소). 그래서 여기서 가로채
   대화 입력창으로 받아 준다.
   · 📸 새 견적서 사진(data-action="pick-estimate"): 사진 고르기 창을 바로 열고, 사진을 고르면
     견적서 문구를 입력창에 채워 Enter 한 번이면 보내지게 한다(좁은 화면이면 대화 탭으로 전환).
   · 그 밖의 prompt: 링크: 그 문구를 입력창에 넣고 포커스한다. */
const ESTIMATE_PROMPT = '새 견적서 사진 보낼게요. 라라톡에 추가하고 고객 안내 만들어 주세요.';
const ESTIMATE_ACCEPT = 'image/jpeg,image/png,image/heic,image/gif,image/webp';
const promptPick = { imageOnly: false, text: '', savedAccept: null };

/** 입력창에 문구를 채운다 — 쓰던 글이 있으면 지우지 않고 다음 줄에 더한다. */
function chatWritePrompt(text, ta) {
  const body = String(text == null ? '' : text).trim();
  if (!body) return;
  const cur = ta.value.replace(/\s+$/, '');
  ta.value = cur ? cur + '\n' + body : body;
  chatAutoGrow(ta);
}

/** 좁은 화면이면 대화 탭으로 돌아오고, 넣을 글이 있으면 입력창에 넣은 뒤 포커스한다. */
function chatRevealComposer(text) {
  const view = typeof currentView === 'undefined' ? 'chat' : currentView;
  if (view !== 'chat' && layoutMode() === 'narrow' && typeof window.setView === 'function') {
    window.setView('chat');
  }
  const ta = document.getElementById('chatInput');
  if (!ta) return null;
  if (typeof text === 'string' && text) chatWritePrompt(text, ta);
  ta.focus();
  laraScroll(true);
  return ta;
}

/** 사진 고르기 창을 연다 — 고르는 동안만 이미지 형식으로 좁히고, 끝나면 원래대로 되돌린다. */
function attachPickImages() {
  const input = document.getElementById('attachInput');
  if (!input) return;
  if (promptPick.savedAccept == null) promptPick.savedAccept = input.getAttribute('accept') || '';
  promptPick.imageOnly = true;
  input.setAttribute('accept', ESTIMATE_ACCEPT);
  input.click();
}

/** 견적서 사진 고르기가 끝났다(골랐든 취소했든) — 파일 형식·대기 상태를 되돌린다. */
function promptPickDone() {
  const input = document.getElementById('attachInput');
  if (input && promptPick.savedAccept != null) input.setAttribute('accept', promptPick.savedAccept);
  promptPick.savedAccept = null;
  promptPick.imageOnly = false;
  promptPick.text = '';
}

/** prompt: 링크 하나를 처리한다. 처리했으면 true. */
function chatPromptLink(a) {
  if (!a) return false;
  const href = a.getAttribute('href') || '';
  if (!/^prompt:/i.test(href)) return false;
  let text = href.replace(/^prompt:!?/i, '');
  try {
    text = decodeURIComponent(text);
  } catch {}
  text = text.trim();

  // 📸 새 견적서 사진: 사진을 고르고 돌아왔을 때 입력창이 보이도록 대화 탭부터 연다.
  if (a.dataset.action === 'pick-estimate') {
    chatRevealComposer('');
    if (!lara.connected) {
      showToast('피클에 연결된 뒤에 사진을 보낼 수 있어요');
      toggleConnPanel(true);
      return true;
    }
    // 문구는 사진을 고른 뒤에 채운다 — 창을 취소하면 입력창은 건드리지 않는다.
    promptPick.text = text || ESTIMATE_PROMPT;
    attachPickImages();
    return true;
  }

  chatRevealComposer(text);
  showToast('입력창에 넣었어요 · Enter 로 보내면 돼요');
  return true;
}

/* prompt: 링크는 화면이 다시 그려져도(차종 카드·미리보기) 그대로 눌리도록 문서 하나에 건다. */
function promptLinkInit() {
  if (document.body.dataset.promptLink === '1') return;
  document.body.dataset.promptLink = '1';
  document.addEventListener('click', (e) => {
    const t = e.target;
    const a = t && typeof t.closest === 'function' ? t.closest('a[href^="prompt:"]') : null;
    if (!a) return;
    // 기본 동작(브라우저가 모르는 주소로 이동)을 막고 라라톡 안에서 받는다.
    e.preventDefault();
    chatPromptLink(a);
  });
}

async function chatSend(retry) {
  if (lara.sending) return;
  const ta = document.getElementById('chatInput');
  if (!ta) return;

  const isRetry = !!retry;
  const text = isRetry ? String(retry.text || '') : ta.value.replace(/[ \t]+$/gm, '').replace(/\s+$/, '');
  const tray = isRetry ? [] : attach.items.slice();
  if (!isRetry && !text.trim() && !tray.length) return;
  if (!lara.connected) {
    showToast('피클에 연결된 뒤에 보낼 수 있어요');
    toggleConnPanel(true);
    return;
  }
  if (!isRetry && tray.some((a) => a.status === 'uploading' || a.status === 'queued')) {
    showToast('첨부를 올리는 중이에요…');
    const done = await attachWaitSettled(20000);
    if (!done) return;
  }

  const ready = isRetry ? [] : attach.items.filter((a) => a.status === 'ready');
  const failed = isRetry ? [] : attach.items.filter((a) => a.status === 'error');
  const sendAtts = isRetry
    ? (retry.attachments || []).map((r) => ({ ref: typeof r === 'string' ? r : r && r.ref })).filter((a) => a.ref)
    : ready.map((a) => ({ ref: a.ref, upload_id: a.uploadId }));
  const refs = sendAtts.map((a) => a.ref);
  const localFiles = isRetry
    ? retry.localFiles || []
    : ready.map((a) => ({ name: a.name, url: a.previewUrl, kind: a.kind, ref: a.ref }));

  if (!text.trim() && !refs.length) {
    if (failed.length) showToast('첨부를 올리지 못해 보내지 못했어요 · ✕ 로 빼고 다시 붙여 주세요');
    return;
  }
  if (failed.length) showToast(`첨부 ${failed.length}개는 올리지 못해 빼고 보냅니다`);

  const clientId = 'u-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  lara.messages.push({
    id: clientId,
    role: 'user',
    text: text,
    at: Date.now() / 1000,
    seq: 0,
    local: true,
    attachments: refs.slice(),
    localFiles: localFiles,
    request: null,
    state: '',
    title: '',
    path: '',
  });
  if (!isRetry) {
    ta.value = '';
    chatAutoGrow(ta);
    // 보낸 첨부는 대기 줄에서 내리고(사진은 말풍선에 그대로 남는다)
    attach.items = attach.items.filter((a) => a.status !== 'ready');
    attachRender();
  }
  lara.sending = true;
  laraRender();
  laraScroll(true);
  try {
    const r = await laraApi('/api/local/send', {
      method: 'POST',
      body: { text: text, client_msg_id: clientId, attachments: sendAtts },
    });
    if (!r.ok) throw new Error((r.data && r.data.error) || '전송하지 못했어요');
    const mine = lara.messages.find((x) => x.id === clientId);
    if (mine) mine.local = false;
  } catch (e) {
    const mine = lara.messages.find((x) => x.id === clientId);
    if (mine) {
      mine.failed = true;
      mine.local = false;
    }
    showToast('보내지 못했어요 · ' + (e && e.message ? e.message : ''));
  } finally {
    lara.sending = false;
    laraRender();
    laraScroll(true);
    ta.focus();
  }
}

async function chatRetry(id) {
  const m = lara.messages.find((x) => x.id === id);
  if (!m) return;
  lara.messages = lara.messages.filter((x) => x.id !== id);
  laraRender();
  chatSend({
    text: m.text,
    attachments: (m.attachments || []).slice(),
    localFiles: m.localFiles || [],
  });
}

/* ── 첨부: 고르기 · 끌어놓기 · 붙여넣기 ─────────────────────────────── */

function attachFmtSize(n) {
  const b = Number(n) || 0;
  if (b < 1024) return b + 'B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(0) + 'KB';
  return (b / 1024 / 1024).toFixed(1) + 'MB';
}

function attachIcon(name) {
  if (/\.pdf$/i.test(name)) return '📕';
  if (/\.(xls|xlsx|csv)$/i.test(name)) return '📊';
  if (/\.(docx?|txt|md)$/i.test(name)) return '📄';
  if (/\.(ppt|pptx)$/i.test(name)) return '📽️';
  if (/\.zip$/i.test(name)) return '🗜️';
  if (/\.(js|mjs|ts|json)$/i.test(name)) return '📜';
  if (/\.py$/i.test(name)) return '🐍';
  if (/\.(html|css)$/i.test(name)) return '🎨';
  if (/\.(bat|sh)$/i.test(name)) return '⌨️';
  if (/\.log$/i.test(name)) return '🧾';
  return '📎';
}

function attachPick() {
  const input = document.getElementById('attachInput');
  if (input) input.click();
}

function attachFromInput(input) {
  if (!input) return;
  const files = input.files;
  // input.value='' 로 비우면 FileList 도 비므로, 골랐는지는 그 전에 기억한다.
  const picked = !!(files && files.length);
  const text = promptPick.imageOnly ? promptPick.text : '';
  attachAdd(files);
  input.value = '';
  // 📸 새 견적서 사진: 사진을 골랐으면 견적서 문구를 채워 Enter 한 번이면 보내지게 한다.
  if (promptPick.imageOnly) {
    promptPickDone();
    if (picked) {
      chatRevealComposer(text);
      showToast('견적서 사진을 붙였어요 · Enter 로 보내면 돼요');
    }
  }
}

function attachPastedName(file) {
  const t = String((file && file.type) || 'image/png');
  const ext = t.split('/')[1] ? t.split('/')[1].replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '') : 'png';
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `붙여넣은-이미지-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext || 'png'}`;
}

function attachAdd(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (!lara.connected) {
    showToast('피클에 연결된 뒤에 첨부할 수 있어요');
    toggleConnPanel(true);
    return;
  }
  let n = 0;
  for (const f of files) {
    if (attach.items.length >= attach.limit) {
      showToast(`한 번에 ${attach.limit}개까지 붙일 수 있어요`);
      break;
    }
    let name = String((f && f.name) || '').trim();
    if (!name || !/\.[a-z0-9]+$/i.test(name)) name = attachPastedName(f);
    if (!ATT_EXT.test(name)) {
      showToast(name.slice(-28) + ' — 이 형식은 보낼 수 없어요 (사진·PDF·문서·압축·코드)');
      continue;
    }
    if (!f.size) {
      showToast(name.slice(-28) + ' — 빈 파일은 보낼 수 없어요');
      continue;
    }
    if (f.size > attach.maxBytes) {
      showToast(name.slice(-28) + ' — 20MB까지 보낼 수 있어요');
      continue;
    }
    const isImg = ATT_IMAGE.test(name);
    const item = {
      id: 'at-' + ++attach.seq + '-' + Date.now().toString(36),
      file: f,
      name: name,
      size: f.size,
      status: 'uploading',
      ref: '',
      uploadId: '',
      error: '',
      kind: isImg ? 'image' : 'file',
      previewUrl: isImg ? URL.createObjectURL(f) : '',
      cancelled: false,
    };
    attach.items.push(item);
    n++;
    attachUpload(item);
  }
  attachRender();
  laraUpdateSendBtn();
}

async function attachUpload(item) {
  try {
    const res = await fetch('/api/local/upload?filename=' + encodeURIComponent(item.name), {
      method: 'POST',
      headers: { 'x-raratalk': '1', 'x-laratalk': '1', 'content-type': item.file.type || 'application/octet-stream' },
      body: item.file,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {}
    if (!res.ok || !data || !data.ok) throw new Error((data && data.error) || '첨부를 올리지 못했어요');
    item.ref = data.ref;
    item.uploadId = data.upload_id;
    item.kind = data.kind || item.kind;
    if (item.cancelled) {
      // 올리는 사이에 뺐으면 서버 대기도 바로 풀어 준다.
      laraApi('/api/local/upload/release', { method: 'POST', body: { upload_id: data.upload_id } });
      return;
    }
    item.status = 'ready';
  } catch (e) {
    if (item.cancelled) return;
    item.status = 'error';
    item.error = e && e.message ? e.message : '첨부를 올리지 못했어요';
    // 서버(피클)가 거부한 이유를 그대로 보여 준다.
    showToast(item.name.slice(-24) + ' — ' + item.error);
  }
  attachRender();
  laraUpdateSendBtn();
}

function attachRemove(id) {
  const i = attach.items.findIndex((a) => a.id === id);
  if (i < 0) return;
  const item = attach.items[i];
  item.cancelled = true;
  attach.items.splice(i, 1);
  if (item.uploadId) laraApi('/api/local/upload/release', { method: 'POST', body: { upload_id: item.uploadId } });
  if (item.previewUrl) {
    try {
      URL.revokeObjectURL(item.previewUrl);
    } catch {}
  }
  attachRender();
  laraUpdateSendBtn();
}

function attachWaitSettled(timeoutMs) {
  const started = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      const busy = attach.items.some((a) => a.status === 'uploading' || a.status === 'queued');
      if (!busy) return resolve(true);
      if (Date.now() - started > timeoutMs) return resolve(false);
      setTimeout(tick, 150);
    };
    tick();
  });
}

function attachRender() {
  const tray = document.getElementById('attachTray');
  if (!tray) return;
  if (!attach.items.length) {
    tray.innerHTML = '';
    tray.hidden = true;
    return;
  }
  tray.hidden = false;
  tray.innerHTML = attach.items
    .map((a) => {
      const thumb =
        a.previewUrl
          ? `<img src="${laraEsc(a.previewUrl)}" alt="" title="눌러서 크게 보기">`
          : `<span title="눌러서 파일 정보 보기">${attachIcon(a.name)}</span>`;
      const sub =
        a.status === 'uploading'
          ? '올리는 중…'
          : a.status === 'error'
            ? a.error || '올리지 못했어요'
            : attachFmtSize(a.size);
      return (
        `<div class="att-chip${a.status === 'error' ? ' bad' : ''}" data-status="${laraEsc(a.status)}" data-att="${laraEsc(a.id)}" title="${laraEsc(a.status === 'error' ? a.error || '올리지 못했어요' : a.name)}">` +
        `<div class="att-thumb">${thumb}</div>` +
        `<div class="att-meta"><b>${laraEsc(a.name)}</b><small>${laraEsc(sub)}</small></div>` +
        `<button class="att-x" data-att-remove="${laraEsc(a.id)}" type="button" title="빼기" aria-label="첨부 빼기">✕</button>` +
        '</div>'
      );
    })
    .join('');
}

async function laraAnswer(requestId, optionId, label) {
  const prev = lara.cardStates.get(requestId) || {};
  lara.cardStates.set(requestId, { state: 'sending', option_id: optionId || prev.option_id || '', label: label || prev.label || '' });
  laraRender();
  const body = { request_id: requestId, action: 'answered' };
  if (optionId) body.option_id = optionId;
  const r = await laraApi('/api/local/answer', { method: 'POST', body: body });
  if (r.ok && r.data && r.data.ok) {
    lara.cardStates.set(requestId, { state: 'answered', option_id: optionId || '', label: label || '' });
    showToast('답변을 보냈어요');
  } else {
    lara.cardStates.set(requestId, { state: 'pending' });
    showToast('답변을 보내지 못했어요' + (r.data && r.data.error ? ' · ' + r.data.error : ''));
  }
  laraRender();
}

async function laraAnswerOtp(requestId) {
  const input = document.querySelector('.otp-input[data-request="' + requestId + '"]');
  const value = input ? input.value.replace(/\s+/g, '') : '';
  if (!value) {
    showToast('인증번호를 입력해 주세요');
    return;
  }
  lara.cardStates.set(requestId, { state: 'sending' });
  laraRender();
  const r = await laraApi('/api/local/answer', { method: 'POST', body: { request_id: requestId, action: 'answered', value: value } });
  if (r.ok && r.data && r.data.ok) {
    lara.cardStates.set(requestId, { state: 'answered' });
    showToast('인증번호를 보냈어요');
  } else {
    lara.cardStates.set(requestId, { state: 'pending' });
    showToast('인증번호를 보내지 못했어요');
  }
  laraRender();
}

/* ── 사진·파일 확대 팝업(라이트박스) ──────────────────────────────
   말풍선 속 썸네일은 작아서 전체를 알아보기 어렵다. 사진을 누르면 화면에
   꽉 차게(비율 그대로 contain) 띄우고, 텍스트·코드·로그 파일은 내용을,
   그 밖의 파일은 이름과 [원본 열기]·[다운로드]를 보여 준다.
   Esc 키 또는 어두운 바깥을 누르면 닫힌다. */

const LB_TEXT_FILE = /\.(txt|md|markdown|json|jsonl|js|mjs|cjs|ts|tsx|jsx|py|html?|css|bat|cmd|sh|ps1|log|csv|ya?ml|ini|cfg|conf|xml)$/i;
// 동영상은 팝업에서 브라우저 플레이어로 바로 재생한다(휴대폰에서 보낸 mp4 등).
const LB_VIDEO_FILE = /\.(mp4|webm|mov|m4v)$/i;
const LB_TEXT_LIMIT = 300000; // 글자 수 — 아주 큰 로그는 앞부분만 보여 준다

const lightbox = { el: null, open: false, name: '', text: '' };

function lbUrl(path) {
  return path ? '/api/local/attachment?path=' + encodeURIComponent(path) : '';
}

function lbNameFromUrl(url) {
  try {
    const u = new URL(url, location.origin);
    const p = u.searchParams.get('path') || '';
    return decodeURIComponent(p.split('/').pop() || '') || '첨부';
  } catch {
    return '첨부';
  }
}

function lbBuild() {
  if (lightbox.el) return lightbox.el;
  const el = document.createElement('div');
  el.id = 'laraLightbox';
  el.className = 'lightbox';
  el.hidden = true;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', '사진·파일 크게 보기');
  el.innerHTML =
    '<div class="lb-panel">' +
    '<div class="lb-head"><b class="lb-name" id="lbName"></b><div class="lb-actions">' +
    '<a class="lb-btn" id="lbOpen" target="_blank" rel="noopener">원본 열기</a>' +
    '<a class="lb-btn" id="lbDown" download>다운로드</a>' +
    '<button class="lb-btn" id="lbCopy" type="button">복사</button>' +
    '<button class="lb-x" id="lbClose" type="button" title="닫기 (Esc)" aria-label="닫기">✕</button>' +
    '</div></div>' +
    '<div class="lb-body" id="lbBody"></div>' +
    '<div class="lb-foot" id="lbFoot">Esc 키 또는 바깥을 누르면 닫혀요</div>' +
    '</div>';
  document.body.appendChild(el);
  el.addEventListener('click', (e) => {
    if (e.target === el) lbClose(); // 어두운 바깥
  });
  el.querySelector('#lbClose').addEventListener('click', lbClose);
  el.querySelector('#lbCopy').addEventListener('click', lbCopy);
  // 라이트박스가 열려 있으면 Esc 는 연결 설정·사이드바보다 먼저 이 팝업만 닫는다.
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || !lightbox.open) return;
      e.preventDefault();
      e.stopPropagation();
      lbClose();
    },
    true,
  );
  lightbox.el = el;
  return el;
}

function lbShow(name, opts) {
  const o = opts || {};
  const el = lbBuild();
  lightbox.open = true;
  lightbox.name = name || '첨부';
  lightbox.text = '';
  el.hidden = false;
  el.classList.add('open');
  const nameEl = el.querySelector('#lbName');
  nameEl.textContent = lightbox.name;
  nameEl.title = lightbox.name;
  const open = el.querySelector('#lbOpen');
  const down = el.querySelector('#lbDown');
  const copy = el.querySelector('#lbCopy');
  open.hidden = !o.url;
  down.hidden = !o.url;
  copy.hidden = !o.copy;
  if (o.url) {
    open.href = o.url;
    down.href = o.url;
    down.download = lightbox.name;
  } else {
    open.removeAttribute('href');
    down.removeAttribute('href');
  }
  el.querySelector('#lbBody').innerHTML = o.html || '';
  el.querySelector('#lbFoot').textContent = o.foot || 'Esc 키 또는 바깥을 누르면 닫혀요';
  const x = el.querySelector('#lbClose');
  if (x) x.focus({ preventScroll: true });
  return el;
}

function lbClose() {
  if (!lightbox.el) return;
  lightbox.el.hidden = true;
  lightbox.el.classList.remove('open');
  const body = lightbox.el.querySelector('#lbBody');
  if (body) {
    // 재생 중인 동영상은 멈추고 주소를 비운다 — 팝업을 닫아도 소리가 남지 않게.
    for (const v of body.querySelectorAll('video')) {
      try {
        v.pause();
      } catch {}
      v.removeAttribute('src');
      try {
        v.load();
      } catch {}
    }
    body.innerHTML = '';
  }
  lightbox.open = false;
  lightbox.text = '';
  const ta = document.getElementById('chatInput');
  if (ta) ta.focus({ preventScroll: true }); // 닫고 바로 타자 칠 수 있게
}

/** 사진 크게 보기 — 화면에 꽉 차게, 비율은 그대로(object-fit: contain). */
function lbImage(src, name) {
  const url = String(src || '');
  if (!url) return;
  const nm = name || (url.startsWith('blob:') ? '사진' : lbNameFromUrl(url));
  lbShow(nm, {
    url: url,
    html: `<img class="lb-img" src="${laraEsc(url)}" alt="${laraEsc(nm)}">`,
    foot: '사진은 창에 꽉 차게 보여요 · Esc 키 또는 바깥을 누르면 닫혀요',
  });
  const img = lightbox.el.querySelector('.lb-img');
  if (img) {
    img.addEventListener('error', () => {
      const body = lightbox.el.querySelector('#lbBody');
      if (!body) return;
      body.innerHTML = '<div class="lb-note">그림을 불러오지 못했어요.<br><a target="_blank" rel="noopener">원본 열기</a></div>';
      const a = body.querySelector('a');
      if (a) a.href = url;
    });
  }
}

/** 텍스트 파일 내용 불러오기 */
async function lbLoadText(url) {
  const pre = lightbox.el && lightbox.el.querySelector('#lbText');
  try {
    const res = await fetch(url, { cache: 'no-store', headers: { 'x-raratalk': '1', 'x-laratalk': '1' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const raw = await res.text();
    if (!lightbox.open || !lightbox.el) return;
    const el = lightbox.el;
    const box = el.querySelector('#lbText');
    if (!box) return;
    const cut = raw.length > LB_TEXT_LIMIT;
    lightbox.text = raw.slice(0, LB_TEXT_LIMIT);
    box.textContent = lightbox.text + (cut ? '\n\n… 여기부터는 너무 길어 줄였어요. [원본 열기]에서 전체를 보세요.' : '');
  } catch (e) {
    if (!pre) return;
    pre.textContent = '내용을 불러오지 못했어요. [원본 열기]로 확인해 주세요.';
  }
}

/** 파일 칩 클릭 — 텍스트는 내용, PDF 는 미리보기, 그 밖에는 원본·다운로드 안내. */
function lbFile(name, path, href) {
  const url = href || lbUrl(path);
  const nm = name || (url ? lbNameFromUrl(url) : '파일');
  if (!url) {
    lbShow(nm, {
      html: '<div class="lb-note">이 PC에서 방금 보낸 파일이라 내용을 다시 불러올 수 없어요.<br>대화를 새로고침한 뒤 누르면 원본을 열 수 있어요.</div>',
    });
    return;
  }
  if (LB_TEXT_FILE.test(nm)) {
    lbShow(nm, {
      url: url,
      copy: true,
      html: '<pre class="lb-text" id="lbText">불러오는 중…</pre>',
      foot: '앞부분만 보여 줄 수 있어요 · [원본 열기]로 전체를 볼 수 있어요',
    });
    lbLoadText(url);
    return;
  }
  if (/\.pdf$/i.test(nm)) {
    lbShow(nm, {
      url: url,
      html: `<iframe class="lb-frame" src="${laraEsc(url)}" title="${laraEsc(nm)}"></iframe>`,
      foot: 'PDF 미리보기 · Esc 키 또는 바깥을 누르면 닫혀요',
    });
    return;
  }
  if (LB_VIDEO_FILE.test(nm) || LB_VIDEO_FILE.test(url)) {
    lbShow(nm, {
      url: url,
      html: `<video class="lb-video" src="${laraEsc(url)}" controls autoplay playsinline preload="metadata"></video>`,
      foot: '동영상은 팝업에서 바로 재생돼요 · Esc 키 또는 바깥을 누르면 닫혀요',
    });
    const video = lightbox.el.querySelector('.lb-video');
    if (video) {
      video.addEventListener('error', () => {
        const bodyEl = lightbox.el.querySelector('#lbBody');
        if (!bodyEl || !lightbox.open) return;
        bodyEl.innerHTML = '<div class="lb-note">동영상을 재생하지 못했어요.<br><a target="_blank" rel="noopener">원본 열기</a>로 확인해 주세요.</div>';
        const a = bodyEl.querySelector('a');
        if (a) a.href = url;
      });
    }
    return;
  }
  lbShow(nm, {
    url: url,
    html:
      '<div class="lb-file"><span class="lb-ico">' +
      attachIcon(nm) +
      '</span><b>' +
      laraEsc(nm) +
      '</b><small>이 형식은 팝업에서 내용을 보여 줄 수 없어요. 위의 [원본 열기]나 [다운로드]로 확인해 주세요.</small></div>',
  });
}

async function lbCopy() {
  if (!lightbox.text) {
    showToast('복사할 내용이 아직 없어요');
    return;
  }
  try {
    await navigator.clipboard.writeText(lightbox.text);
    showToast('파일 내용을 복사했어요');
  } catch {
    // 클립보드 권한이 없는 환경: 임시 입력칸으로 복사
    const ta = document.createElement('textarea');
    ta.value = lightbox.text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {}
    ta.remove();
    showToast(ok ? '파일 내용을 복사했어요' : '복사하지 못했어요');
  }
}

/** 파일 칩의 이름·경로·주소 — span(이 PC에서 보낸 파일)과 a(서버 첨부) 모두. */
function lbChipInfo(chip) {
  const text = String(chip.textContent || '').replace(/^📎\s*/, '').trim();
  return {
    name: chip.dataset.fileName || text || '파일',
    path: chip.dataset.filePath || '',
    href: chip.tagName === 'A' ? chip.getAttribute('href') || '' : '',
  };
}

/* ── 서버 → 화면 이벤트 ────────────────────────────────────────────── */

function laraOnServerState(s) {
  if (!s || typeof s !== 'object') return;
  const wasConnected = lara.connected;
  lara.info = s;
  lara.phase = s.phase || 'connecting';
  lara.connected = lara.phase === 'connected';
  laraUpdateHead();
  if (lara.connected && (!lara.historyLoaded || !wasConnected)) {
    chatRefresh(false);
  }
  if (!lara.connected) {
    lara.typing = '';
  }
  laraRender();
  if (lara.panelOpen) laraRenderConn();
  if (lara.connected && lara.autoOpened) {
    // 로그인 안내로 자동으로 펼쳤던 패널은 연결되면 접어 대화 자리를 넓힌다
    lara.autoOpened = false;
    toggleConnPanel(false);
  }
  if (!lara.connected && lara.phase !== 'starting' && lara.phase !== 'connecting' && !lara.panelOpen) {
    lara.autoOpened = true;
    toggleConnPanel(true);
  }
}

function laraOnChat(d) {
  if (!d || typeof d !== 'object') return;
  const kind = d.kind;
  // 그림·파일 정보(attachments·files·path·inline 표)도 함께 넘겨야 방금 온 답장도 사진이 뜬다.
  const files = { attachments: d.attachments, files: d.files, path: d.path };
  const inline = { inline_images: d.inline_images, inline_files: d.inline_files };
  if (kind === 'user') {
    laraMerge([{ role: 'user', id: d.id, text: d.text, at: d.at, seq: d.seq, ...files }]);
    lara.typing = '';
  } else if (kind === 'assistant') {
    laraMerge([{ role: 'assistant', id: d.id, text: d.text, at: d.at, seq: d.seq, parts: d.parts, ...files, ...inline }]);
  } else if (kind === 'agent_request') {
    laraMerge([{ role: 'agent_request', id: d.id, seq: d.seq, at: d.at, state: d.state, request: d.request }]);
  } else if (kind === 'subagent') {
    laraMerge([{ role: 'subagent', id: d.id, title: d.title, path: d.path, at: d.at, seq: d.seq }]);
  } else if (kind === 'pending') {
    if (d.on && !lara.typing) lara.typing = '작성 중…';
    if (!d.on && lara.typing === '작성 중…') lara.typing = '';
  } else if (kind === 'responder') {
    if (d.state === 'chat_turn_started') lara.typing = '작성 중…';
    if (d.state === 'chat_turn_finished') lara.typing = '';
  } else if (kind === 'activity') {
    if (d.state === 'tool' && d.label) lara.typing = '작업 중 · ' + d.label;
    else if (d.state === 'thinking') lara.typing = '생각 중…';
    else if (d.state === 'idle') lara.typing = '';
  }
  laraRender();
  laraScroll(false);
}

function laraOnItems(d) {
  if (!d) return;
  laraMerge(d.items || []);
  for (const c of d.card_states || []) {
    if (c && c.id) lara.cardStates.set(String(c.id), { state: c.state || 'answered', option_id: c.option_id || '' });
  }
  laraRender();
}

async function laraFetchState() {
  const r = await laraApi('/api/local/state');
  if (r.ok && r.data) laraOnServerState(r.data);
}

/* ── 초기화 ────────────────────────────────────────────────────────── */

function chatOnViewChange() {
  if (typeof currentView !== 'undefined' && currentView === 'chat') {
    laraScroll(true);
    if (!lara.es) chatInitEvents();
  }
}

function chatInitEvents() {
  if (lara.es) return;
  try {
    const es = new EventSource('/api/local/events');
    lara.es = es;
    es.addEventListener('hello', (e) => {
      try {
        const s = JSON.parse(e.data);
        laraOnServerState(s);
      } catch {}
    });
    es.addEventListener('state', (e) => {
      try {
        laraOnServerState(JSON.parse(e.data));
      } catch {}
    });
    es.addEventListener('chat', (e) => {
      try {
        laraOnChat(JSON.parse(e.data));
      } catch {}
    });
    es.addEventListener('items', (e) => {
      try {
        laraOnItems(JSON.parse(e.data));
      } catch {}
    });
    es.addEventListener('room', () => {
      // 방의 마지막 순번이 앞으로 갔다: 화면은 이미 chat 이벤트로 채워진다
    });
    es.addEventListener('dashboard', (e) => {
      // 요약판이 다른 곳(라라·다른 창)에서 바뀌면 바로 반영한다
      try {
        if (typeof dashOnServer === 'function') dashOnServer(JSON.parse(e.data));
      } catch {}
    });
    es.addEventListener('archive', (e) => {
      // 📁 작업 보관함도 다른 창에서 담거나 지우면 바로 반영한다
      try {
        if (typeof archOnServer === 'function') archOnServer(JSON.parse(e.data));
      } catch {}
    });
    es.onerror = () => {
      if (lara.phase === 'connected') {
        lara.phase = 'reconnecting';
        laraUpdateHead();
      }
    };
  } catch (e) {
    lara.typing = '';
  }
}

function chatInitComposer() {
  const ta = document.getElementById('chatInput');
  if (!ta || ta.dataset.bound === '1') return;
  ta.dataset.bound = '1';

  /* 한글·일본어 IME 조합 중 Enter 한 번으로 전송한다.
     · 조합 중 Enter 는 브라우저가 마지막 글자를 확정하는 키다. 줄바꿈이 끼어들지 않게
       기본 동작을 막고(preventDefault), 확정이 끝난 뒤(compositionend) 한 번만 보낸다.
     · 그래도 확정이 막히거나 compositionend 가 늦게·아예 오지 않는 IME 를 위해
       안전망 타이머를 둔다(잠시 뒤 blur 로 확정시키고 보낸다).
     · 보낼 때는 앞뒤 공백·줄바꿈을 지우고 입력창을 비운다(chatSend). */
  const ime = { composing: false, pending: false, timer: 0, since: 0 };

  function sendAfterCompose() {
    ime.pending = false;
    clearTimeout(ime.timer);
    ime.timer = 0;
    // 마지막 조합 글자가 textarea.value 에 반영된 다음 틱에 보낸다.
    ime.timer = setTimeout(() => {
      ime.timer = 0;
      chatSend();
    }, 0);
  }

  function armSafety(ms) {
    clearTimeout(ime.timer);
    ime.timer = setTimeout(() => {
      ime.timer = 0;
      if (!ime.pending) return;
      // 아직 조합 중이면 확정 글자가 사라지지 않도록 조금 더 기다린다(최대 0.5초).
      if (ime.composing && Date.now() - ime.since < 500) {
        armSafety(40);
        return;
      }
      if (ime.composing) {
        // compositionend 를 주지 않는 IME: blur 로 조합을 확정시킨다.
        // (확정되면 compositionend 가 먼저 보내므로 아래는 안전망일 뿐이다)
        ta.blur();
        ta.focus();
      }
      sendAfterCompose();
    }, ms);
  }

  ta.addEventListener('compositionstart', () => {
    ime.composing = true;
  });
  ta.addEventListener('compositionend', () => {
    ime.composing = false;
    if (!ime.pending) return;
    sendAfterCompose();
  });
  ta.addEventListener('keydown', (e) => {
    if (!(e.key === 'Enter' || e.keyCode === 13)) return;
    if (e.shiftKey) return; // Shift+Enter 는 줄바꿈
    if (e.isComposing || e.keyCode === 229 || ime.composing) {
      // 조합 중 Enter: 이 키는 마지막 글자를 확정하는 키다. 기본 동작으로 줄바꿈이
      // 끼어들지 않게 막고, 확정이 끝난 뒤(compositionend) 한 번만 전송한다.
      // (확정이 막히는 IME 는 잠시 뒤 blur 로 확정시키는 안전망이 받친다)
      e.preventDefault();
      // 연타해도 한 번만 간다.
      if (!ime.pending) {
        ime.pending = true;
        ime.since = Date.now();
      }
      armSafety(60);
      return;
    }
    // 조합이 끝난 뒤의 일반 Enter: 즉시 전송하고 줄바꿈은 넣지 않는다.
    ime.pending = false;
    clearTimeout(ime.timer);
    ime.timer = 0;
    e.preventDefault();
    chatSend();
  });
  // Ctrl+V 로 붙인 그림·파일도 첨부된다(글은 그대로 붙여 넣는다).
  ta.addEventListener('paste', (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const files = [];
    for (const f of Array.from(dt.files || [])) files.push(f);
    if (!files.length) {
      for (const it of Array.from(dt.items || [])) {
        if (it.kind === 'file') {
          const f = it.getAsFile();
          if (f) files.push(f);
        }
      }
    }
    if (files.length) {
      e.preventDefault();
      attachAdd(files);
    }
  });
  chatAutoGrow(ta);
  document.getElementById('chatBody').addEventListener('click', (e) => {
    // 말풍선·카드 아래 📋 복사 · 🛠️ 코덱스로 전달 · 📌 보관
    const act = e.target.closest('[data-copy-msg],[data-copy-card],[data-codex-msg],[data-codex-card],[data-arch-msg],[data-arch-card]');
    if (act) {
      e.preventDefault();
      const d = act.dataset;
      const keep = d.archMsg != null || d.archCard != null;
      const isCopy = !keep && (d.copyMsg != null || d.copyCard != null);
      const isCardBtn = d.copyCard != null || d.codexCard != null || d.archCard != null;
      const msg = laraFindMsg(d.copyMsg || d.copyCard || d.codexMsg || d.codexCard || d.archMsg || d.archCard);
      const part = d.copyPart != null ? Number(d.copyPart) : null;
      const text = laraPlainText(isCardBtn ? 'card' : 'bubble', msg, isCardBtn ? null : part);
      if (keep) {
        // 📁 작업 보관함 — 첫 줄이 제목이 된다(부분 보관이면 그 말풍선 글자만).
        if (window.LaraArchive && typeof window.LaraArchive.save === 'function') window.LaraArchive.save(laraArchiveText(text, msg), isCardBtn ? 'card' : 'bubble');
        else showToast('작업 보관함을 불러오지 못했어요');
        return;
      }
      if (isCopy) laraCopyText(text);
      else laraToCodex(text);
      return;
    }
    // 사진·파일: 누르면 팝업으로 크게(사진) 또는 내용(텍스트)을 보여 준다.
    const zoomImg = e.target.closest('img.md-img, img.pcard-shot');
    if (zoomImg) {
      lbImage(zoomImg.currentSrc || zoomImg.getAttribute('src') || '', zoomImg.dataset.imgName || zoomImg.getAttribute('alt') || '');
      return;
    }
    const chip = e.target.closest('.file-chip');
    if (chip) {
      e.preventDefault();
      const info = lbChipInfo(chip);
      lbFile(info.name, info.path, info.href);
      return;
    }
    const ans = e.target.closest('[data-answer]');
    if (ans) {
      const parts = String(ans.dataset.answer || '').split('|');
      laraAnswer(parts[0], parts[1] || '', ans.textContent.trim());
      return;
    }
    const otp = e.target.closest('[data-otp]');
    if (otp) {
      laraAnswerOtp(otp.dataset.otp);
      return;
    }
    const retry = e.target.closest('[data-retry]');
    if (retry) {
      chatRetry(retry.dataset.retry);
      return;
    }
    // ```card 안의 버튼: prompt: 는 입력창에 넣고, prompt!: 는 바로 보낸다.
    const pr = e.target.closest('[data-prompt]');
    if (pr) {
      e.preventDefault();
      chatUsePrompt(pr.dataset.prompt || '', pr.dataset.promptSend === '1');
    }
  });
  // 파일 칩에 포커스를 두고 Enter/Space 로도 미리보기를 연다.
  document.getElementById('chatBody').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const chip = e.target.closest('.file-chip');
    if (!chip) return;
    e.preventDefault();
    const info = lbChipInfo(chip);
    lbFile(info.name, info.path, info.href);
  });
}

/* ── 첨부: 버튼 · 끌어놓기 · 대기 줄 ─────────────────────────────── */

function attachInit() {
  const input = document.getElementById('attachInput');
  if (input && input.dataset.bound !== '1') {
    input.dataset.bound = '1';
    input.addEventListener('change', () => attachFromInput(input));
    // 사진 고르기 창을 취소하면(크로미움은 cancel 을 보낸다) 형식·대기를 원래대로 되돌린다.
    input.addEventListener('cancel', () => {
      if (promptPick.imageOnly) promptPickDone();
    });
  }
  const tray = document.getElementById('attachTray');
  if (tray && tray.dataset.bound !== '1') {
    tray.dataset.bound = '1';
    tray.addEventListener('click', (e) => {
      const b = e.target.closest('[data-att-remove]');
      if (b) {
        e.preventDefault();
        attachRemove(b.dataset.attRemove);
        return;
      }
      // 보내기 전 썸네일을 눌러도 크게(사진) 또는 파일 정보를 확인할 수 있다.
      const card = e.target.closest('.att-chip[data-att]');
      if (!card) return;
      const a = attach.items.find((x) => x.id === card.dataset.att);
      if (!a) return;
      if (a.previewUrl) lbImage(a.previewUrl, a.name);
      else lbFile(a.name, a.ref || '', '');
    });
  }
  const shell = document.getElementById('chatShell');
  if (shell && shell.dataset.drop !== '1') {
    shell.dataset.drop = '1';
    let depth = 0;
    const hasFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
    shell.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      shell.classList.add('dropping');
    });
    shell.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    shell.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) shell.classList.remove('dropping');
    });
    shell.addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      shell.classList.remove('dropping');
      attachAdd(e.dataTransfer && e.dataTransfer.files);
    });
  }
  // 창 밖에 떨어진 파일로 화면이 넘어가지 않게 한다.
  if (!window.__laraDragGuard) {
    window.__laraDragGuard = true;
    const isFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
    window.addEventListener('dragover', (e) => {
      if (isFiles(e)) e.preventDefault();
    });
    window.addEventListener('drop', (e) => {
      if (isFiles(e) && !e.target.closest('#chatShell')) e.preventDefault();
    });
  }
}

function chatInit() {
  chatInitComposer();
  attachInit();
  promptLinkInit();
  chatInitEvents();
  laraFetchState();
  laraRender();
  laraRenderConn();
  attachRender();
  layoutInit();
  if (lara.phase !== 'connected') {
    lara.autoOpened = true;
    toggleConnPanel(true);
  }
}

/* =====================================================================
   화면 배치 — 넓은 PC(≥1180px) 3단 / 중간(900~1179px) 2단+사이드바 서랍 /
   좁은 화면(<900px) 위 4탭으로 한 칸씩.
   ===================================================================== */

const laraLayout = {
  mode: 'wide',
  docView: 'single',
  splitPct: 42,
  sideCollapsed: false,
  sideOpen: false,
};

const LARA_DOC_VIEWS = { single: 'singleView', compare: 'compareView', reply: 'replyView', doublepick: 'doublepickView', mileage: 'mileageView', care: 'careView', codex: 'codexView' };
const LARA_DOC_TABS = { single: 'dtabSingle', compare: 'dtabCompare', reply: 'dtabReply', care: 'dtabCare', codex: 'dtabCodex' };
const LARA_DOC_LABELS = { single: '📄 단일 안내', compare: '⚖️ 차종 비교', reply: '✉️ 답문의', doublepick: '🪙 더블픽 안내', mileage: '🛣️ 주행거리 패널티', care: '📋 안부 · 고객', codex: '🛠️ PC 작업' };
const LARA_TOP_TABS = { chat: 'tabChat', single: 'tabSingle', compare: 'tabCompare', reply: 'tabReply', care: 'tabCare', codex: 'tabCodex' };

function layoutMode() {
  const w = window.innerWidth || document.documentElement.clientWidth || 0;
  if (w >= 1180) return 'wide';
  if (w >= 900) return 'mid';
  return 'narrow';
}

/** 넓은 화면(≥1180px)만 3단이다. */
function layoutIsWide() {
  return layoutMode() === 'wide';
}

function layoutApply() {
  const mode = layoutMode();
  if (mode !== laraLayout.mode) {
    if (mode !== 'wide') laraLayout.sideOpen = false;
    laraLayout.mode = mode;
  }
  document.body.dataset.layout = mode;

  const view = typeof currentView === 'undefined' ? 'chat' : currentView;
  const isChat = view === 'chat';
  const docView = Object.prototype.hasOwnProperty.call(LARA_DOC_VIEWS, view) ? view : laraLayout.docView;
  laraLayout.docView = docView;

  const chatView = document.getElementById('chatView');
  const paneDoc = document.getElementById('paneDoc');
  if (mode === 'narrow') {
    if (chatView) chatView.classList.toggle('hidden', !isChat);
    if (paneDoc) paneDoc.classList.toggle('hidden', isChat);
  } else {
    if (chatView) chatView.classList.remove('hidden');
    if (paneDoc) paneDoc.classList.remove('hidden');
  }

  // 작업판 안쪽: 고른 한 화면만 보인다.
  for (const [key, id] of Object.entries(LARA_DOC_VIEWS)) {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', key !== docView);
  }
  // 🛠️ PC 작업·📋 안부 고객은 작업판(스크롤 칸)을 통째로 덮는다.
  const isPane = docView === 'codex' || docView === 'care';
  const docScroll = document.getElementById('docScroll');
  if (docScroll) docScroll.classList.toggle('hidden', isPane);
  const headPill = document.querySelector('#paneDoc > .doc-head .mode-pill');
  if (headPill) headPill.classList.toggle('hidden', isPane);
  const cardBtn = document.getElementById('cardBtn');
  if (cardBtn) cardBtn.classList.toggle('hidden', isPane);
  const carCard = document.getElementById('carCard');
  if (carCard) carCard.classList.toggle('hidden', docView === 'reply' || docView === 'doublepick' || docView === 'mileage' || isPane);
  for (const [key, id] of Object.entries(LARA_DOC_TABS)) {
    const btn = document.getElementById(id);
    if (btn) btn.classList.toggle('active', key === docView);
  }
  for (const [key, id] of Object.entries(LARA_TOP_TABS)) {
    const btn = document.getElementById(id);
    if (btn) btn.classList.toggle('active', key === view);
  }
  const docTitle = document.getElementById('docViewTitle');
  if (docTitle) docTitle.textContent = LARA_DOC_LABELS[docView] || '';
  layoutSide();
}

function layoutSide() {
  const mode = laraLayout.mode;
  const drawer = mode !== 'wide' && laraLayout.sideOpen;
  document.body.classList.toggle('side-collapsed', mode === 'wide' && laraLayout.sideCollapsed);
  document.body.classList.toggle('side-open', drawer);
  const scrim = document.getElementById('sideScrim');
  if (scrim) scrim.classList.toggle('on', drawer);
  const closeBtn = document.getElementById('sideCollapseBtn');
  if (closeBtn) {
    const drawerClose = mode !== 'wide';
    closeBtn.textContent = drawerClose ? '✕' : '«';
    closeBtn.title = drawerClose ? '사이드바 닫기' : '사이드바 접기';
    closeBtn.setAttribute('aria-label', closeBtn.title);
  }
}

/** force=true 열기 / false 접기 / 생략하면 반대로. */
function sideToggle(force) {
  const mode = laraLayout.mode;
  if (mode === 'wide') {
    laraLayout.sideCollapsed = typeof force === 'boolean' ? !force : !laraLayout.sideCollapsed;
    try {
      localStorage.setItem('lara_side_collapsed', laraLayout.sideCollapsed ? '1' : '0');
    } catch {}
  } else {
    laraLayout.sideOpen = typeof force === 'boolean' ? !!force : !laraLayout.sideOpen;
  }
  layoutSide();
  laraScroll(true);
}

function layoutSplit(pct, save) {
  const value = Math.max(28, Math.min(58, Number(pct) || 42));
  laraLayout.splitPct = value;
  document.documentElement.style.setProperty('--chat-w', value + '%');
  if (save) {
    try {
      localStorage.setItem('lara_split', String(value));
    } catch {}
  }
}

function layoutResizer() {
  const bar = document.getElementById('paneResizer');
  if (!bar || bar.dataset.bound === '1') return;
  bar.dataset.bound = '1';
  let dragging = false;
  const move = (e) => {
    if (!dragging) return;
    const ws = document.getElementById('workspace');
    if (!ws) return;
    const rect = ws.getBoundingClientRect();
    if (!rect.width) return;
    layoutSplit(((e.clientX - rect.left) / rect.width) * 100, false);
    e.preventDefault();
  };
  const stop = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('resizing');
    layoutSplit(laraLayout.splitPct, true);
  };
  bar.addEventListener('pointerdown', (e) => {
    dragging = true;
    document.body.classList.add('resizing');
    try {
      bar.setPointerCapture(e.pointerId);
    } catch {}
    e.preventDefault();
  });
  bar.addEventListener('pointermove', move);
  bar.addEventListener('pointerup', stop);
  bar.addEventListener('pointercancel', stop);
  bar.addEventListener('dblclick', () => layoutSplit(42, true));
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') {
      layoutSplit(laraLayout.splitPct - 2, true);
      e.preventDefault();
    } else if (e.key === 'ArrowRight') {
      layoutSplit(laraLayout.splitPct + 2, true);
      e.preventDefault();
    }
  });
}

function layoutInit() {
  laraLayout.mode = layoutMode();
  try {
    const saved = Number(localStorage.getItem('lara_split'));
    if (saved) laraLayout.splitPct = saved;
    const savedDoc = localStorage.getItem('lara_doc');
    if (savedDoc && LARA_DOC_VIEWS[savedDoc]) laraLayout.docView = savedDoc;
    laraLayout.sideCollapsed = localStorage.getItem('lara_side_collapsed') === '1';
  } catch {}
  layoutSplit(laraLayout.splitPct, false);
  layoutResizer();
  layoutApply();
  let timer = null;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      layoutApply();
      laraScroll(true);
    }, 120);
  });
  // 연결 설정 모달 바깥을 누르면 닫힌다.
  const connModal = document.getElementById('connPanel');
  if (connModal) {
    connModal.addEventListener('click', (e) => {
      if (e.target === connModal) toggleConnPanel(false);
    });
  }
  // Esc: 연결 설정 모달 → 사이드바 서랍 순서로 닫는다.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (lara.panelOpen) {
      toggleConnPanel(false);
      return;
    }
    if (laraLayout.mode !== 'wide' && laraLayout.sideOpen) sideToggle(false);
  });
}

// 작업판 탭을 누르면 마지막으로 보던 화면을 기억하고, 좁은 화면에서는 서랍을 닫는다.
if (typeof window.setView === 'function') {
  const laraSetView = window.setView;
  window.setView = function (v) {
    laraSetView.apply(this, arguments);
    if (LARA_DOC_VIEWS[v]) {
      try {
        localStorage.setItem('lara_doc', v);
      } catch {}
    }
    if (laraLayout.mode !== 'wide' && laraLayout.sideOpen) sideToggle(false);
  };
}

// 기존 화면 갱신(renderAll)이 끝나면 배치를 다시 계산한다.
if (typeof window.renderAll === 'function') {
  const laraRenderAll = window.renderAll;
  window.renderAll = function () {
    laraRenderAll.apply(this, arguments);
    layoutApply();
  };
}

chatInit();
