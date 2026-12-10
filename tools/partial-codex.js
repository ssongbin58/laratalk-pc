/* =====================================================================
   🛠️ PC 작업(코덱스) — 이 PC에 깔린 Codex CLI 에게 일을 시키는 화면
   · 왼쪽 라라 대화는 그대로 두고, 오른쪽 작업판의 네 번째 탭으로 붙는다.
   · 지시는 Enter 로 실행(한글 조합 중 Enter 도 한 번에), Shift+Enter 는 줄바꿈.
   · 진행 로그는 /api/local/events 의 codex·codex-log 를 받아 그린다.
     (막혀 있으면 /api/codex/job 을 조용히 되묻는 것으로 대신한다)
   · 끝나면 [➡️ 라라에게 전달] 로 결과 요약을 라라 대화 입력창에 넣는다.
   ===================================================================== */

const cx = {
  loaded: false,
  checking: false,
  status: null,
  job: null,
  seq: 0,
  sse: false,
  es: null,
  poll: null,
  tick: null,
  scope: 'edit',
  runningSince: 0,
  nodes: 0,
};

const CX_LINE_CLASS = { cmd: 'cx-cmd', out: 'cx-out', msg: 'cx-msg', note: 'cx-note', err: 'cx-err', file: 'cx-file' };
const CX_KIND_LABEL = { running: '실행 중', done: '완료', failed: '실패', stopped: '중지됨' };

function cxEl(id) {
  return document.getElementById(id);
}

function cxSetText(id, text) {
  const el = cxEl(id);
  if (el) el.textContent = text == null ? '' : String(text);
}

function cxShow(id, on) {
  const el = cxEl(id);
  if (!el) return;
  // 처음 그릴 때 붙어 있는 hidden 속성도 함께 벗긴다(클래스만 바꾸면 계속 숨는다).
  el.classList.toggle('hidden', !on);
  if (on) el.removeAttribute('hidden');
}

function cxToast(msg) {
  if (typeof showToast === 'function') showToast(msg);
}

async function cxApi(path, opts) {
  if (typeof laraApi === 'function') return laraApi(path, opts);
  const init = { method: (opts && opts.method) || 'GET', cache: 'no-store', headers: { 'x-laratalk': '1' } };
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
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

/* ── 상태 확인 ───────────────────────────────────────────────────────── */

async function cxRefresh(force) {
  if (cx.checking) return;
  cx.checking = true;
  const badge = cxEl('cxBadge');
  if (badge && !cx.status) badge.dataset.state = 'checking';
  const r = await cxApi('/api/codex/status' + (force ? '?refresh=1' : ''));
  cx.checking = false;
  if (!r.ok || !r.data) {
    cxSetStatusBadge('error', '코덱스 상태를 확인하지 못했어요');
    return;
  }
  cx.status = r.data;
  cx.loaded = true;
  cxRenderStatus(r.data);
  if (r.data.job) {
    cxApplyJob(r.data.job);
    // 화면을 새로 열었을 때 지난 작업 결과를 보여 주는 것이면 입력칸을 가리지 않게 둔다.
    cx.resultSeen = true;
  }
}

function cxSetStatusBadge(state, text) {
  const badge = cxEl('cxBadge');
  if (badge) badge.dataset.state = state;
  cxSetText('cxBadgeText', text);
}

function cxRenderStatus(st) {
  const runBtn = cxEl('cxRunBtn');
  const canRun = !!(st.installed && st.runnable !== false);
  if (runBtn) runBtn.disabled = !canRun || !!(cx.job && cx.job.state === 'running');
  if (cx.job && cx.job.state === 'running') {
    cxSetStatusBadge('running', '코덱스가 일하는 중');
  } else if (!st.installed) {
    cxSetStatusBadge('missing', '코덱스 설치 필요');
  } else if (st.auth && st.auth.state === 'missing') {
    cxSetStatusBadge('warn', '코덱스 로그인 필요');
  } else if (st.runnable === false) {
    cxSetStatusBadge('error', '코덱스를 실행하지 못했어요');
  } else {
    const ver = String(st.version || '').replace(/^codex(?:-cli)?\s*/i, '');
    cxSetStatusBadge('ready', ver ? `코덱스 ${ver}` : '코덱스 준비됨');
  }
  const pathEl = cxEl('cxPath');
  if (pathEl) {
    pathEl.textContent = st.path || '';
    pathEl.title = st.path || '';
    pathEl.classList.toggle('hidden', !st.path);
  }
  // 안내 상자(미설치·로그인 필요)
  const guide = Array.isArray(st.guide) ? st.guide.filter(Boolean) : [];
  const needGuide = !st.installed || (st.auth && st.auth.state === 'missing') || st.runnable === false;
  cxShow('cxGuide', needGuide);
  if (needGuide) {
    const ol = cxEl('cxGuideList');
    if (ol) {
      const rows = guide.length ? guide : [st.message || '코덱스를 확인해 주세요.'];
      ol.innerHTML = rows
        .map((line) => {
          const m = /^(\d+\))\s*(.*)$/.exec(String(line));
          return m ? `<li><b>${cxEsc(m[1])}</b> ${cxEsc(m[2])}</li>` : `<li>${cxEsc(line)}</li>`;
        })
        .join('');
    }
  }
  cxShow('cxSetup', canRun);
  cxRenderFolders(st);
}

function cxEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function cxRenderFolders(st) {
  const quick = cxEl('cxQuick');
  if (quick) {
    const list = Array.isArray(st.folders) ? st.folders : [];
    quick.innerHTML = list
      .map((f) => `<button type="button" class="cx-chip" data-dir="${cxEsc(f.dir)}" title="${cxEsc(f.dir)}">${cxEsc(f.label)}</button>`)
      .join('');
  }
  const recent = cxEl('cxRecent');
  if (recent) {
    const list = Array.isArray(st.recents) ? st.recents : [];
    const current = String((cxEl('cxFolder') || {}).value || '').trim();
    recent.innerHTML = list
      .filter((d) => d !== current)
      .map((d) => {
        const name = String(d).split(/[\\/]/).filter(Boolean).pop() || d;
        const full = String(d);
        const short = full.length > 34 ? '…' + full.slice(-33) : full;
        return `<button type="button" class="cx-chip cx-chip-path" data-dir="${cxEsc(full)}" title="${cxEsc(full)}">${cxEsc(name === short ? name : name)}</button>`;
      })
      .join('');
    recent.classList.toggle('hidden', !recent.innerHTML);
  }
  // 첫 방문이면 폴더 칸을 마지막에 쓰던 폴더(없으면 홈)로 채워 둔다 — 바꾸면 그대로 기억한다.
  const input = cxEl('cxFolder');
  if (input && !input.value) {
    const saved = cxSafeGet('lara_codex_folder');
    const recent = Array.isArray(st.recents) && st.recents.length ? String(st.recents[0]) : '';
    const homeDir = Array.isArray(st.folders) && st.folders.length ? String((st.folders[0] || {}).dir || '') : '';
    input.value = saved || recent || homeDir || '';
  }
}

function cxSafeGet(key) {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function cxSafeSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

/* ── 실행 · 중지 ─────────────────────────────────────────────────────── */

async function cxRun() {
  if (cx.job && cx.job.state === 'running') {
    cxToast('이미 코덱스가 일하는 중이에요');
    return;
  }
  const folder = String((cxEl('cxFolder') || {}).value || '').trim();
  const prompt = String((cxEl('cxPrompt') || {}).value || '').trim();
  if (!folder) {
    cxToast('작업 폴더를 적어 주세요');
    if (cxEl('cxFolder')) cxEl('cxFolder').focus();
    return;
  }
  if (!prompt) {
    cxToast('코덱스에게 시킬 일을 적어 주세요');
    if (cxEl('cxPrompt')) cxEl('cxPrompt').focus();
    return;
  }
  cxSafeSet('lara_codex_folder', folder);
  const runBtn = cxEl('cxRunBtn');
  if (runBtn) runBtn.disabled = true;
  cxSetStatusBadge('running', '코덱스에게 넘기는 중…');
  const r = await cxApi('/api/codex/run', { method: 'POST', body: { folder, prompt, mode: cx.scope } });
  if (!r.ok || !r.data || !r.data.ok) {
    const msg = (r.data && r.data.error) || '코덱스를 실행하지 못했어요';
    cxToast(msg);
    cxSetStatusBadge('error', msg.length > 30 ? msg.slice(0, 30) + '…' : msg);
    if (r.data && Array.isArray(r.data.guide) && r.data.guide.length) cxRenderStatus({ ...(cx.status || {}), installed: false, guide: r.data.guide });
    if (runBtn) runBtn.disabled = false;
    return;
  }
  if (r.data.job) cxApplyJob(r.data.job); // new job: cxApplyJob clears the old log
  cxStartTicker();
}

async function cxStop() {
  const stopBtn = cxEl('cxStopBtn');
  if (stopBtn) stopBtn.disabled = true;
  const r = await cxApi('/api/codex/stop', { method: 'POST', body: {} });
  if (r.ok && r.data && r.data.job) cxApplyJob(r.data.job);
  cxToast(r.ok && r.data && r.data.stopped ? '코덱스를 멈췄어요' : '멈출 작업이 없어요');
}

/* ── 작업 상태 그리기 ───────────────────────────────────────────────── */

function cxApplyJob(job, opts) {
  if (!job || !job.id) return;
  const sameJob = cx.job && cx.job.id === job.id;
  // 뒤늦게 도착한 옛 상태(SSE 로 이미 '완료'를 받았는데 POST 응답의 '실행 중'이 나중에 옴)는 버린다.
  const rank = { running: 0, done: 1, failed: 1, stopped: 1 };
  if (sameJob && (rank[job.state] ?? 0) < (rank[cx.job.state] ?? 0)) return;
  if (!sameJob) {
    cx.seq = 0;
    cx.resultSeen = false;
    cxClearLogQuiet();
  }
  cx.job = job;
  const running = job.state === 'running';
  cxShow('cxLogWrap', true);
  const runBtn = cxEl('cxRunBtn');
  const stopBtn = cxEl('cxStopBtn');
  if (runBtn) runBtn.disabled = running || !(cx.status && cx.status.installed && cx.status.runnable !== false);
  if (stopBtn) stopBtn.disabled = !running;

  cxSetText('cxJobTitle', `작업 로그 — ${job.folder || ''}`);
  if (running) {
    cx.runningSince = Date.parse(job.started_at || '') || Date.now();
    cxStartTicker();
    cxSetStatusBadge('running', '코덱스가 일하는 중');
  } else {
    cxStopTicker();
    cxSetText('cxTimer', cxDuration(job.elapsed_ms || 0));
    if (job.state === 'done') cxSetStatusBadge('ready', '작업 완료');
    else if (job.state === 'stopped') cxSetStatusBadge('warn', '중지됨');
    else cxSetStatusBadge('error', '작업 실패');
  }
  cxRenderResult(job);
  // 지금 화면에 없던 로그는 서버에 한 번 더 물어 채운다(창을 새로 열었을 때).
  if (!(opts && opts.fromPoll)) cxCatchUpLog();
}

function cxRenderResult(job) {
  const running = job.state === 'running';
  cxShow('cxResult', !running && !!(job.final || job.error || job.summary));
  if (running) return;
  const title = cxEl('cxResultTitle');
  if (title) title.textContent = job.state === 'done' ? '✅ 결과' : job.state === 'stopped' ? '■ 중지됨' : '⚠️ 실패';
  const meta = cxEl('cxResultMeta');
  if (meta) {
    const bits = [cxDuration(job.elapsed_ms || 0)];
    if (job.exit_code != null) bits.push('종료 코드 ' + job.exit_code);
    meta.textContent = bits.join(' · ');
  }
  const body = cxEl('cxResultBody');
  if (body) {
    body.textContent = String(job.final || job.error || job.summary || '').trim();
  }
  // 결과가 처음 나올 때 한 번은 보이게 내려 준다(로그에 밀려 화면 밖에 있지 않게).
  if (!cx.resultSeen) {
    cx.resultSeen = true;
    const bodyEl = cxEl('cxBody');
    if (bodyEl) bodyEl.scrollTop = bodyEl.scrollHeight;
  }
}

function cxDuration(ms) {
  const s = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (s < 60) return s + '초';
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `${m}분 ${r}초` : `${m}분`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
}

function cxStartTicker() {
  if (cx.tick) return;
  cx.tick = setInterval(() => {
    if (!cx.job || cx.job.state !== 'running') {
      cxStopTicker();
      return;
    }
    const ms = Date.now() - (cx.runningSince || Date.now());
    cxSetText('cxTimer', '⏱ ' + cxDuration(ms));
  }, 1000);
}

function cxStopTicker() {
  if (cx.tick) clearInterval(cx.tick);
  cx.tick = null;
}

/* ── 로그 ─────────────────────────────────────────────────────────────── */

function cxClearLogQuiet() {
  const box = cxEl('cxLog');
  if (box) box.innerHTML = '';
  cx.nodes = 0;
  cx.seq = 0;
}

function cxClearLog() {
  cxClearLogQuiet();
  cxShow('cxLogWrap', cx.job && cx.job.state === 'running');
  cxShow('cxResult', false);
}

function cxAppendLines(lines) {
  const box = cxEl('cxLog');
  if (!box || !Array.isArray(lines) || !lines.length) return;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const frag = document.createDocumentFragment();
  for (const line of lines) {
    const seq = Number(line && line.seq) || 0;
    if (seq && seq <= cx.seq) continue; // SSE 와 되묻기가 겹쳐도 한 번만
    if (seq) cx.seq = seq;
    const row = document.createElement('div');
    row.className = 'cx-line ' + (CX_LINE_CLASS[line.kind] || 'cx-out');
    row.textContent = String(line.text == null ? '' : line.text);
    frag.appendChild(row);
    cx.nodes += 1;
  }
  box.appendChild(frag);
  while (box.childElementCount > 900) box.removeChild(box.firstElementChild);
  if (atBottom) box.scrollTop = box.scrollHeight;
}

async function cxCatchUpLog() {
  if (!cx.job) return;
  const r = await cxApi('/api/codex/job?since=' + cx.seq);
  if (!r.ok || !r.data) return;
  const fresh = r.data.job;
  if (fresh && (!cx.job || fresh.id === cx.job.id)) {
    const changed = cx.job.state !== fresh.state;
    cx.job = fresh;
    if (changed) cxApplyJob(fresh, { fromPoll: true });
  }
  cxAppendLines(r.data.lines || []);
}

function cxLogText() {
  const box = cxEl('cxLog');
  if (!box) return '';
  return Array.from(box.children)
    .map((n) => n.textContent)
    .join('\n');
}

async function cxCopyLog() {
  const text = cxLogText();
  if (!text.trim()) {
    cxToast('복사할 로그가 없어요');
    return;
  }
  const ok = await cxCopy(text);
  cxToast(ok ? '로그를 복사했어요' : '복사하지 못했어요');
}

async function cxCopyResult() {
  const text = cx.resultText();
  if (!text) {
    cxToast('복사할 결과가 없어요');
    return;
  }
  const ok = await cxCopy(text);
  cxToast(ok ? '결과를 복사했어요' : '복사하지 못했어요');
}

async function cxCopy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/* ── 라라에게 전달 ───────────────────────────────────────────────────── */

function cxResultText() {
  const job = cx.job;
  if (!job) return '';
  const label = CX_KIND_LABEL[job.state] || job.state || '';
  const rows = [`🛠️ PC 작업(코덱스) — ${job.folder || ''}`];
  rows.push(`· 상태: ${label} (${cxDuration(job.elapsed_ms || 0)}${job.exit_code == null ? '' : `, 종료 코드 ${job.exit_code}`})`);
  rows.push(`· 지시: ${String(job.prompt || '').replace(/\s+/g, ' ').slice(0, 240)}`);
  if (job.error && job.state !== 'done') rows.push(`· 메모: ${job.error}`);
  const final = String(job.final || '').trim();
  if (final) rows.push('', final.length > 2500 ? final.slice(0, 2500) + '\n…(뒤는 줄였어요)' : final);
  return rows.join('\n');
}

function cxSendToLara(sendNow) {
  const text = cxResultText();
  if (!text) {
    cxToast('먼저 코덱스 작업을 실행해 주세요');
    return;
  }
  if (typeof chatUsePrompt !== 'function') {
    cxCopy(text).then((ok) => cxToast(ok ? '결과를 복사했어요' : '복사하지 못했어요'));
    return;
  }
  chatUsePrompt(text, !!sendNow);
  if (!sendNow) cxToast('라라 입력창에 넣었어요 — 확인하고 Enter');
}

/* ── 입력창: 한글 조합 중 Enter 도 한 번에 실행 ─────────────────────── */

function cxBindComposer() {
  const ta = cxEl('cxPrompt');
  if (!ta || ta.dataset.bound === '1') return;
  ta.dataset.bound = '1';
  const ime = { composing: false, pending: false, timer: 0, since: 0 };
  const fire = () => {
    ime.pending = false;
    clearTimeout(ime.timer);
    ime.timer = setTimeout(() => {
      ime.timer = 0;
      cxRun();
    }, 0);
  };
  const arm = (ms) => {
    clearTimeout(ime.timer);
    ime.timer = setTimeout(() => {
      ime.timer = 0;
      if (!ime.pending) return;
      if (ime.composing && Date.now() - ime.since < 500) {
        arm(40);
        return;
      }
      if (ime.composing) {
        ta.blur();
        ta.focus();
      }
      fire();
    }, ms);
  };
  ta.addEventListener('compositionstart', () => {
    ime.composing = true;
  });
  ta.addEventListener('compositionend', () => {
    ime.composing = false;
    if (ime.pending) fire();
  });
  ta.addEventListener('keydown', (e) => {
    if (!(e.key === 'Enter' || e.keyCode === 13)) return;
    if (e.shiftKey) return; // Shift+Enter 는 줄바꿈
    if (e.isComposing || e.keyCode === 229 || ime.composing) {
      e.preventDefault();
      if (!ime.pending) {
        ime.pending = true;
        ime.since = Date.now();
      }
      arm(60);
      return;
    }
    e.preventDefault();
    ime.pending = false;
    clearTimeout(ime.timer);
    cxRun();
  });
}

/* ── 이벤트 · 초기화 ─────────────────────────────────────────────────── */

function cxEvents() {
  if (cx.es) return;
  try {
    const es = new EventSource('/api/local/events');
    cx.es = es;
    es.addEventListener('codex', (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d && d.job) cxApplyJob(d.job);
      } catch {}
    });
    es.addEventListener('codex-log', (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d && Array.isArray(d.lines)) cxAppendLines(d.lines);
      } catch {}
    });
    es.onopen = () => {
      cx.sse = true;
    };
    es.onerror = () => {
      cx.sse = false;
    };
  } catch {}
}

/** 화면이 열렸을 때: 설치 확인 + 진행 중인 작업 복원 */
async function cxEnter() {
  cxBindComposer();
  cxEvents();
  if (!cx.loaded) await cxRefresh(false);
  else if (cx.status) cxRenderStatus({ ...cx.status, job: cx.job });
  await cxCatchUpLog();
  if (cx.job && cx.job.state === 'running') cxStartTicker();
  // SSE 가 막힌 환경이면 1.5초마다 조용히 물어본다.
  if (!cx.poll) {
    cx.poll = setInterval(() => {
      if (document.hidden) return;
      if (cx.job && cx.job.state === 'running' && !cx.sse) cxCatchUpLog();
    }, 1500);
  }
}

function cxScope(mode) {
  cx.scope = mode === 'read' ? 'read' : 'edit';
  const edit = cxEl('cxScopeEdit');
  const read = cxEl('cxScopeRead');
  if (edit) edit.classList.toggle('active', cx.scope === 'edit');
  if (read) read.classList.toggle('active', cx.scope === 'read');
  cxSetText(
    'cxScopeNote',
    cx.scope === 'read'
      ? '읽기만 합니다 — 파일을 고치지 않고 알려 주기만 해요.'
      : '이 폴더 안의 파일만 고칩니다. 폴더 밖 파일·윈도우 설정은 건드리지 않아요.',
  );
}

async function cxCopyGuide() {
  const st = cx.status;
  const lines = (st && Array.isArray(st.guide) && st.guide.length ? st.guide : ['npm i -g @openai/codex', 'codex login']).join('\n');
  const ok = await cxCopy(lines);
  cxToast(ok ? '안내를 복사했어요' : '복사하지 못했어요');
}

// 폴더 칩(빠른 선택 · 최근 폴더) 누르기
document.addEventListener('click', (e) => {
  const chip = e.target.closest && e.target.closest('.cx-chip');
  if (!chip) return;
  const dir = chip.dataset.dir || '';
  const input = cxEl('cxFolder');
  if (input && dir) {
    input.value = dir;
    input.focus();
  }
});

// 작업판 탭에서 'codex' 로 들어올 때 준비한다.
if (typeof window.setView === 'function') {
  const cxSetView = window.setView;
  window.setView = function (v) {
    cxSetView.apply(this, arguments);
    if (v === 'codex') cxEnter();
  };
}

cxScope('edit');
cxBindComposer();
