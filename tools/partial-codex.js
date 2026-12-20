/* =====================================================================
   🛠️ PC 작업(코덱스) — 이 PC에 깔린 Codex CLI 에게 일을 시키는 화면
   · 왼쪽 라라 대화는 그대로 두고, 오른쪽 작업판의 네 번째 탭으로 붙는다.
   · 지시는 Enter 로 실행(한글 조합 중 Enter 도 한 번에), Shift+Enter 는 줄바꿈.
   · 대화형: 실행하면 방금 쓴 지시가 오른쪽 말풍선으로 위에 쌓이고, 그 아래에
     코덱스의 진행 로그·결과가 이어지다. 입력칸은 실행 즉시 비워서 다음 지시를 바로 쓰면 된다.
     지난 지시-결과 턴은 위로 올라가 스크롤로 계속 볼 수 있다(진행 로그는 접어 둔다).
   · 진행 로그는 /api/local/events 의 codex·codex-log 를 받아 그린다.
     (막혀 있으면 /api/codex/job 을 조용히 되묻는 것으로 대신한다)
   · 끝나면 [➡️ 라라에게 전달] 로 결과 요약을 라라 대화 입력창에 넣는다.
   ===================================================================== */

const cx = {
  loaded: false,
  checking: false,
  status: null,
  job: null,
  live: null, // 지금 턴 { prompt, folder, mode, jobId, failed, error, at }
  ignoreJobId: '', // 방금 내역으로 넘긴 작업 id — 그 작업의 늦은 신호는 무시
  seq: 0,
  sse: false,
  es: null,
  poll: null,
  tick: null,
  scope: 'edit',
  runningSince: 0,
  resultSeen: false,
  nodes: 0,
  statusBy: {}, // 도우미별 마지막 상태(codex·gemini)
};

const CX_MAX_TURNS = 12; // 화면에 남기는 지난 턴 수(넘으면 오래된 것부터 버린다)

/* ── 작업 도우미(codex | gemini) — 지휘소 설정의 provider 하나만 본다 ── */
const CX_PROVIDERS = { codex: '코덱스', gemini: '제미나이' };
function cxProviderId() {
  try {
    if (typeof ccProvider === 'function') return ccProvider();
  } catch {}
  try {
    if (typeof cc !== 'undefined' && cc && cc.settings) return cc.settings.provider === 'gemini' ? 'gemini' : 'codex';
  } catch {}
  return 'codex';
}
function cxLabel(provider) {
  return CX_PROVIDERS[provider || cxProviderId()] || CX_PROVIDERS.codex;
}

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
  const pid = cxProviderId();
  const r = await cxApi('/api/codex/status?provider=' + encodeURIComponent(pid) + (force ? '&refresh=1' : ''));
  cx.checking = false;
  if (pid !== cxProviderId()) return; // 기다리는 사이에 도우미를 바꿨으면 늦은 응답은 버린다
  if (!r.ok || !r.data) {
    cxSetStatusBadge('error', cxLabel(pid) + ' 상태를 확인하지 못했어요');
    return;
  }
  cx.status = r.data;
  cx.statusBy[pid] = r.data;
  cx.loaded = true;
  cxRenderStatus(r.data);
  if (r.data.job) {
    // 다른 도우미의 지난 작업은 이 도우미의 결과인 척 보여 주지 않는다(진행 중인 작업은 함께 본다).
    const jobProvider = r.data.job.provider || 'codex';
    if (jobProvider === pid || r.data.job.state === 'running') {
      cxApplyJob(r.data.job);
      // 화면을 새로 열었을 때 지난 작업 결과를 보여 주는 것이면 입력칸을 가리지 않게 둔다.
      cx.resultSeen = true;
    }
  }
}

/** 작업 도우미를 바꿨을 때 — 그 도우미의 상태로 화면을 다시 그린다. */
function cxProviderChanged(provider) {
  const pid = provider === 'gemini' ? 'gemini' : 'codex';
  cx.status = (cx.statusBy && cx.statusBy[pid]) || null;
  cx.loaded = false;
  // 끝난 작업이 다른 도우미의 것이면 결과·로그를 비워 새 도우미의 화면으로 맞춘다.
  if (cx.job && (cx.job.provider || 'codex') !== pid && cx.job.state !== 'running') {
    cx.job = null;
    cx.live = null;
    cx.ignoreJobId = '';
    cxClearLogQuiet();
    cxShow('cxLogWrap', false);
    cxShow('cxResult', false);
    cxRenderSaid();
    cxSyncEmpty();
  }
  if (cx.status) cxRenderStatus({ ...cx.status, job: cx.job });
  else cxSetStatusBadge('checking', cxLabel(pid) + ' 확인 중…');
  cxRenderWorkStatus();
  cxRefresh(false);
}

function cxSetStatusBadge(state, text) {
  const badge = cxEl('cxBadge');
  if (badge) badge.dataset.state = state;
  cxSetText('cxBadgeText', text);
}

function cxRenderWorkStatus() {
  const badge = cxEl('cxWorkStatus');
  if (!badge) return;
  const job = cx.job;
  let state = 'idle';
  let text = `${cxLabel()} 작업 대기 중`;
  if ((job && job.state === 'running') || (!job && cx.live && !cx.live.failed)) {
    state = 'running';
    text = `🟡 ${cxLabel(job && job.provider)} 작업 중 (${cxDuration(Date.now() - cx.runningSince)})`;
  } else if (job && job.state === 'done') {
    state = 'done';
    text = `✅ 작업 완료 (${cxDuration(job.elapsed_ms || 0)})`;
  } else if (job || (cx.live && cx.live.failed)) {
    state = 'error';
    text = '⚠️ 오류·중지';
  }
  badge.dataset.state = state;
  // 경과 시간이 바뀌지 않았으면 스크린 리더에 같은 문구를 다시 알리지 않는다.
  if (badge.textContent !== text) badge.textContent = text;
}

function cxRenderStatus(st) {
  const runBtn = cxEl('cxRunBtn');
  const label = cxLabel(st && st.provider);
  const canRun = !!(st.installed && st.runnable !== false);
  if (runBtn) runBtn.disabled = !canRun || !!(cx.job && cx.job.state === 'running');
  if (cx.job && cx.job.state === 'running') {
    cxSetStatusBadge('running', `${cxLabel(cx.job.provider)}가 일하는 중`);
  } else if (!st.installed) {
    cxSetStatusBadge('missing', label + ' 설치 필요');
  } else if (st.auth && st.auth.state === 'missing') {
    cxSetStatusBadge('warn', label + ' 로그인 필요');
  } else if (st.runnable === false) {
    cxSetStatusBadge('error', label + '를 실행하지 못했어요');
  } else {
    const ver = String(st.version || '').replace(/^(?:codex(?:-cli)?|gemini(?:-cli)?)\s*/i, '');
    cxSetStatusBadge('ready', ver ? `${label} ${ver}` : label + ' 준비됨');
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
  cxSyncEmpty();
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
  const provider = cxProviderId();
  const label = cxLabel(provider);
  if (cx.job && cx.job.state === 'running') {
    cxToast(`이미 ${label}가 일하는 중이에요`);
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
    cxToast(`${label}에게 시킬 일을 적어 주세요`);
    if (cxEl('cxPrompt')) cxEl('cxPrompt').focus();
    return;
  }
  cxSafeSet('lara_codex_folder', folder);
  const runBtn = cxEl('cxRunBtn');
  if (runBtn) runBtn.disabled = true;
  // ── 대화형 ── 방금 지시를 말풍선으로 올리고, 이전 턴은 위로 넘기고, 입력칸은 곧바로 비운다.
  //   (넘기지 못하면 아래에서 지시를 입력칸에 되돌린다 — 쓰던 글이 날아가지 않게)
  cxTurnBegin(prompt, folder, cx.scope);
  cxSetStatusBadge('running', `${label}에게 넘기는 중…`);
  const r = await cxApi('/api/codex/run', { method: 'POST', body: { folder, prompt, mode: cx.scope, provider } });
  if (!r.ok || !r.data || !r.data.ok) {
    const msg = (r.data && r.data.error) || `${label}를 실행하지 못했어요`;
    cxToast(msg);
    cxSetStatusBadge('error', msg.length > 30 ? msg.slice(0, 30) + '…' : msg);
    if (r.data && Array.isArray(r.data.guide) && r.data.guide.length) cxRenderStatus({ ...(cx.status || {}), installed: false, guide: r.data.guide });
    cxShowTurnError(msg);
    const ta = cxEl('cxPrompt');
    if (ta && !ta.value.trim()) {
      ta.value = prompt;
      ta.focus();
    }
    if (runBtn) runBtn.disabled = false;
    return;
  }
  if (r.data.job) cxApplyJob(r.data.job); // new job: cxApplyJob clears the old log
}

async function cxStop() {
  const stopBtn = cxEl('cxStopBtn');
  if (stopBtn) stopBtn.disabled = true;
  const r = await cxApi('/api/codex/stop', { method: 'POST', body: {} });
  if (r.ok && r.data && r.data.job) cxApplyJob(r.data.job);
  cxToast(r.ok && r.data && r.data.stopped ? `${cxLabel(cx.job && cx.job.provider)}를 멈췄어요` : '멈출 작업이 없어요');
}

/* ── 대화형 턴: 지시 말풍선 · 지난 턴 만들기 ──────────────────────── */

function cxFolderShort(dir) {
  const s = String(dir || '');
  const parts = s.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : s;
}

function cxClock(ms) {
  const d = new Date(Number(ms) || Date.now());
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function cxSaidMetaText(live) {
  const bits = [];
  const name = cxFolderShort(live.folder);
  if (name) bits.push('📁 ' + name);
  bits.push(live.mode === 'read' ? '읽기만' : '폴더 안 수정');
  if (live.at) bits.push(cxClock(live.at));
  return bits.join(' · ');
}

function cxJobMetaText(job) {
  const bits = [cxDuration(job.elapsed_ms || 0)];
  if (job.exit_code != null) bits.push('종료 코드 ' + job.exit_code);
  return bits.join(' · ');
}

function cxJobTitleText(job) {
  if (!job) return '—';
  if (job.state === 'done') return '✅ 결과';
  if (job.state === 'stopped') return '■ 중지됨';
  if (job.state === 'running') return '⏳ 실행 중';
  return '⚠️ 실패';
}

/** 지금 턴의 지시 말풍선을 다시 그린다. */
function cxRenderSaid() {
  const live = cx.live;
  if (!live || !live.prompt) {
    cxShow('cxTurn', false);
    cxSyncEmpty();
    return;
  }
  cxShow('cxTurn', true);
  cxSetText('cxSaidBody', live.prompt);
  cxSetText('cxSaidMeta', cxSaidMetaText(live));
  cxSyncEmpty();
}

/** 지시도 없고 지난 턴도 없을 때만 첫 안내를 보여 준다. */
function cxSyncEmpty() {
  const thread = cxEl('cxThread');
  const hasThread = !!(thread && thread.childElementCount);
  const hasLive = !!(cx.live && cx.live.prompt);
  const runnable = !!(cx.status && cx.status.installed && cx.status.runnable !== false);
  cxShow('cxEmpty', !hasThread && !hasLive && runnable);
  const clearBtn = cxEl('cxClearAll');
  if (clearBtn) {
    if (hasThread) clearBtn.removeAttribute('hidden');
    else clearBtn.setAttribute('hidden', '');
  }
}

function cxNode(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = String(text);
  return el;
}

/** 지난 턴 하나를 만든다 — 지시 말풍선 + 결과(보임) + 진행 로그(접기) + 도구. */
function cxBuildPast(live, job) {
  const wrap = cxNode('div', 'cx-past');

  const said = cxNode('div', 'cx-said cx-said-past');
  const head = cxNode('div', 'cx-said-head');
  head.append(cxNode('span', 'cx-said-who', '🗣 지시'), cxNode('span', 'cx-said-meta', cxSaidMetaText(live)));
  said.append(head, cxNode('div', 'cx-said-body', live.prompt));
  wrap.appendChild(said);

  const failed = !job && live.failed;
  const res = cxNode('div', 'cx-past-result' + (failed || (job && job.state === 'failed') ? ' cx-past-bad' : ''));
  const rhead = cxNode('div', 'cx-past-head');
  rhead.append(
    cxNode('b', '', failed ? '⚠️ 넘기지 못했어요' : cxJobTitleText(job)),
    cxNode('span', 'cx-past-meta', job ? cxJobMetaText(job) : ''),
  );
  const bodyText = job
    ? String(job.final || job.error || job.summary || '').trim()
    : String(live.error || '').trim();
  res.append(rhead, cxNode('div', 'cx-past-body', bodyText || '(남은 결과가 없어요)'));

  const log = cxEl('cxLog');
  const all = job && log ? Array.from(log.children) : [];
  const lines = all.slice(-300); // 지난 턴 로그는 마지막 300줄까지만 복사본으로 남긴다
  if (lines.length) {
    const det = cxNode('details', 'cx-past-logwrap');
    const cut = all.length - lines.length;
    det.appendChild(cxNode('summary', '', `진행 로그 ${lines.length}줄` + (cut ? ` (앞 ${cut}줄 생략)` : '')));
    const box = cxNode('div', 'cx-past-log');
    for (const n of lines) box.appendChild(n.cloneNode(true));
    det.appendChild(box);
    wrap.append(res, det);
  } else {
    wrap.appendChild(res);
  }

  // 지난 턴도 그 결과를 라라에게 넘길 수 있게 — 버튼은 이 턴의 내용을 기억한다.
  const ping = cxResultText(job || cxLiveAsJob(live));
  const tools = cxNode('div', 'cx-past-tools');
  const copyBtn = cxNode('button', '', '📋 복사');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', async () => {
    const ok = await cxCopy(ping);
    cxToast(ok ? '결과를 복사했어요' : '복사하지 못했어요');
  });
  const sendBtn = cxNode('button', '', '➡️ 라라에게');
  sendBtn.type = 'button';
  sendBtn.addEventListener('click', () => cxSendText(ping, false));
  tools.append(copyBtn, sendBtn);
  wrap.appendChild(tools);
  return wrap;
}

/** 넘기지 못한 지시를 결과 텍스트 모양으로 맞춘다. */
function cxLiveAsJob(live) {
  return {
    folder: live.folder,
    prompt: live.prompt,
    state: live.failed ? 'failed' : '',
    elapsed_ms: 0,
    exit_code: null,
    final: '',
    error: live.error || '',
  };
}

/** 지금 턴을 지난 턴 목록 위로 넘긴다. */
function cxArchiveLive() {
  const live = cx.live;
  if (!live || !live.prompt) return;
  const thread = cxEl('cxThread');
  if (!thread) return;
  const job = live.jobId && cx.job && cx.job.id === live.jobId ? cx.job : null;
  const atBottom = cxBodyAtBottom();
  thread.appendChild(cxBuildPast(live, job));
  while (thread.childElementCount > CX_MAX_TURNS) thread.removeChild(thread.firstElementChild);
  cxShow('cxThread', true);
  cx.live = null;
  if (atBottom) cxScrollBodyToEnd();
}

/** 새 지시 하나를 시작한다: 이전 턴은 위로, 방금 지시는 말풍선으로, 입력칸은 비운다. */
function cxTurnBegin(prompt, folder, mode) {
  const prevJobId = cx.job ? cx.job.id : '';
  cxArchiveLive();
  cx.live = {
    prompt: String(prompt || ''),
    folder: String(folder || ''),
    mode: mode === 'read' ? 'read' : 'edit',
    jobId: '',
    failed: false,
    error: '',
    at: Date.now(),
  };
  cx.job = null;
  cx.ignoreJobId = prevJobId; // 바로 위로 넘긴 작업의 늦은 SSE 소식은 무시
  cxClearLogQuiet();
  cxShow('cxLogWrap', false);
  cxShow('cxResult', false);
  cxSetText('cxTimer', '');
  cxSetText('cxJobTitle', '작업 로그 — ' + folder);
  cx.resultSeen = false;
  cx.runningSince = cx.live.at;
  cxRenderWorkStatus();
  cxStartTicker();
  cxRenderSaid();
  // 방금 올린 지시가 보이도록(그 아래에 로그가 쌓인다)
  const body = cxEl('cxBody');
  const turn = cxEl('cxTurn');
  if (body && turn) {
    body.scrollTop += turn.getBoundingClientRect().top - body.getBoundingClientRect().top - 6;
  }
  // 입력칸은 곧바로 비운다 — 다음 지시를 지우지 않고 바로 쓸 수 있게.
  const ta = cxEl('cxPrompt');
  if (ta) {
    ta.value = '';
    if (typeof ta.focus === 'function') ta.focus();
  }
}

/** 넘기지 못한 지시를 결과 칸에 이유와 함께 보여 준다. */
function cxShowTurnError(msg) {
  if (cx.live) {
    cx.live.failed = true;
    cx.live.error = String(msg || '');
  }
  cxStopTicker();
  cxRenderWorkStatus();
  cxShow('cxResult', true);
  cxSetText('cxResultTitle', '⚠️ 실행하지 못했어요');
  cxSetText('cxResultMeta', '');
  cxSetText('cxResultBody', String(msg || ''));
  cxRenderSaid();
  const body = cxEl('cxBody');
  if (body) cxScrollBodyToEnd();
}

/** 지난 지시·결과를 모두 지운다(지금 턴은 남긴다). */
function cxClearHistory() {
  const thread = cxEl('cxThread');
  if (thread) {
    thread.innerHTML = '';
    cxShow('cxThread', false);
  }
  cxSyncEmpty();
  cxToast('지난 지시 내역을 지웠어요');
}

function cxBodyAtBottom() {
  const body = cxEl('cxBody');
  if (!body) return true;
  return body.scrollHeight - body.scrollTop - body.clientHeight < 60;
}

function cxScrollBodyToEnd() {
  const body = cxEl('cxBody');
  if (body) body.scrollTop = body.scrollHeight;
}

/* ── 작업 상태 그리기 ─────────────────────────────────────────────── */

/** 서버 작업과 지금 턴을 짝지음: 새 작업이면 이전 턴을 위로 넘기고 이 작업을 지금 턴으로. */
function cxEnsureTurnFor(job) {
  if (cx.live && cx.live.jobId === job.id) return;
  // 방금 넣은 지시(cxTurnBegin)가 이 작업으로 확정됨
  if (cx.live && cx.live.prompt && !cx.live.jobId && !cx.live.failed) {
    cx.live.jobId = job.id;
    cx.ignoreJobId = '';
    return;
  }
  // 화면을 새로 열었거나 서버에서 다른 작업으로 바뀌었다 → 남은 턴은 위로, 이 작업을 지금 턴으로.
  if (cx.live && cx.live.prompt) cxArchiveLive();
  cx.ignoreJobId = '';
  cx.live = {
    prompt: String(job.prompt || ''),
    folder: String(job.folder || ''),
    mode: job.mode === 'read' ? 'read' : 'edit',
    jobId: job.id,
    failed: false,
    error: '',
    at: Date.parse(job.started_at || '') || Date.now(),
  };
  cxRenderSaid();
}

function cxApplyJob(job, opts) {
  if (!job || !job.id) return;
  // 방금 내역으로 넘긴 작업의 늦은 신호(SSE 마지막 소식)는 새 턴에 붙이지 않는다.
  if (cx.ignoreJobId && job.id === cx.ignoreJobId && (!cx.job || cx.job.id !== job.id)) return;
  const sameJob = cx.job && cx.job.id === job.id;
  const wasRunning = sameJob ? cx.job.state === 'running' : !!(cx.live && !cx.live.jobId && !cx.live.failed);
  // 뒤늦게 도착한 옛 상태(SSE 로 이미 '완료'를 받았는데 POST 응답의 '실행 중'이 나중에 옴)는 버린다.
  const rank = { running: 0, done: 1, failed: 1, stopped: 1 };
  if (sameJob && (rank[job.state] ?? 0) < (rank[cx.job.state] ?? 0)) return;
  if (!sameJob) {
    cxEnsureTurnFor(job);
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
    cxSetStatusBadge('running', `${cxLabel(job.provider)}가 일하는 중`);
  } else {
    cxStopTicker();
    cxSetText('cxTimer', cxDuration(job.elapsed_ms || 0));
    if (job.state === 'done') cxSetStatusBadge('ready', '작업 완료');
    else if (job.state === 'stopped') cxSetStatusBadge('warn', '중지됨');
    else cxSetStatusBadge('error', '작업 실패');
  }
  cxRenderWorkStatus();
  if (job.state === 'done' && wasRunning) cxToast(`${cxLabel(job.provider)} 작업이 완료되었어요!`);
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
    cxScrollBodyToEnd();
  }
  cxSyncEmpty();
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
    if (cx.job ? cx.job.state !== 'running' : !cx.live || cx.live.failed) {
      cxStopTicker();
      return;
    }
    const ms = Date.now() - (cx.runningSince || Date.now());
    cxSetText('cxTimer', '⏱ ' + cxDuration(ms));
    cxRenderWorkStatus();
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
  // 지금 턴의 로그 칸만 비운다(말풍선·결과 카드는 그대로 — "지난 내역" 버튼과 다른 뜻).
  const box = cxEl('cxLog');
  if (box) box.innerHTML = '';
  cx.nodes = 0;
  cxShow('cxLogWrap', false);
  cxShow('cxResult', false);
  cxToast('이번 턴의 진행 로그를 지웠어요');
}

function cxAppendLines(lines) {
  const box = cxEl('cxLog');
  if (!box || !Array.isArray(lines) || !lines.length) return;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const bodyAtBottom = cxBodyAtBottom();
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
  // 화면이 아래에 머물러 있으면 대화도 함께 내려 준다(올려 보는 중이면 그대로 둔다).
  if (bodyAtBottom) cxScrollBodyToEnd();
}

async function cxCatchUpLog() {
  if (!cx.job) return;
  const id = cx.job.id;
  const r = await cxApi('/api/codex/job?since=' + cx.seq);
  if (!r.ok || !r.data) return;
  // 물어보는 사이에 새 턴이 시작됐으면(지금 턴이 비었거나 다른 작업) 이 응답은 버린다.
  if (!cx.job || cx.job.id !== id) return;
  const fresh = r.data.job;
  if (fresh && fresh.id === id) {
    cxApplyJob(fresh, { fromPoll: true });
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
  const text = cxResultText();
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

function cxResultText(job) {
  job = job || cx.job;
  if (!job || !(job.prompt || job.final || job.error)) return '';
  const label = CX_KIND_LABEL[job.state] || job.state || '';
  const rows = [`🛠️ PC 작업(${cxLabel(job.provider)}) — ${job.folder || ''}`];
  const meta = [cxDuration(job.elapsed_ms || 0)];
  if (job.exit_code != null) meta.push('종료 코드 ' + job.exit_code);
  rows.push(`· 상태: ${label} (${meta.join(', ')})`);
  rows.push(`· 지시: ${String(job.prompt || '').replace(/\s+/g, ' ').slice(0, 240)}`);
  if (job.error && job.state !== 'done') rows.push(`· 메모: ${job.error}`);
  const final = String(job.final || '').trim();
  if (final) rows.push('', final.length > 2500 ? final.slice(0, 2500) + '\n…(뒤는 줄였어요)' : final);
  return rows.join('\n');
}

function cxSendText(text, sendNow) {
  if (!text) {
    cxToast('먼저 PC 작업을 실행해 주세요');
    return;
  }
  if (typeof chatUsePrompt !== 'function') {
    cxCopy(text).then((ok) => cxToast(ok ? '결과를 복사했어요' : '복사하지 못했어요'));
    return;
  }
  chatUsePrompt(text, !!sendNow);
  if (!sendNow) cxToast('라라 입력창에 넣었어요 — 확인하고 Enter');
}

function cxSendToLara(sendNow) {
  cxSendText(cxResultText(), sendNow);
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
        // 다른(지난) 작업의 줄이 이번 턴 로그에 섮이지 않게 작업 id 를 본다.
        if (d && Array.isArray(d.lines) && cx.job && d.id === cx.job.id) cxAppendLines(d.lines);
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
  cxRenderSaid();
  cxSyncEmpty();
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
  const fallback = cxProviderId() === 'gemini' ? ['npm i -g @google/gemini-cli', 'gemini'] : ['npm i -g @openai/codex', 'codex login'];
  const lines = (st && Array.isArray(st.guide) && st.guide.length ? st.guide : fallback).join('\n');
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
