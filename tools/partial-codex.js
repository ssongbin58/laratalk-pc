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
  sse: false,
  es: null,
  poll: null,
  statusBy: {}, // 도우미별 마지막 상태(codex·gemini)
  slots: { codex: cxNewSlot('codex'), gemini: cxNewSlot('gemini') },
  panelPid: 'codex', // 지금 화면에 보이는 패널
  scope: 'edit',
};
function cxNewSlot(pid) {
  return { provider: pid, loaded: false, checking: false, status: null, job: null, live: null, ignoreJobId: '', seq: 0, runningSince: 0, resultSeen: false, nodes: 0, tick: null, scope: 'edit' };
}
// 예전 코드·시험과의 호환: cx.job·cx.live·cx.runningSince 등은 코덱스 슬롯을 가리킨다.
['loaded', 'checking', 'status', 'job', 'live', 'ignoreJobId', 'seq', 'runningSince', 'resultSeen', 'nodes', 'tick', 'scope'].forEach((name) => {
  Object.defineProperty(cx, name, {
    enumerable: true,
    configurable: true,
    get() { return cx.slots.codex[name]; },
    set(v) { cx.slots.codex[name] = v; },
  });
});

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
function cxPid(pid) { return pid === 'gemini' ? 'gemini' : 'codex'; }
function cxS(pid) { return cx.slots[cxPid(pid)]; }
function cxDomId(pid, legacyId) {
  if (cxPid(pid) !== 'gemini') return legacyId;
  return legacyId.startsWith('cx') ? 'cxG' + legacyId.slice(2) : 'cxG' + legacyId;
}
function cxFolderKey(pid) { return cxPid(pid) === 'gemini' ? 'lara_gemini_folder' : 'lara_codex_folder'; }

const CX_LINE_CLASS = { cmd: 'cx-cmd', out: 'cx-out', msg: 'cx-msg', note: 'cx-note', err: 'cx-err', file: 'cx-file' };
const CX_KIND_LABEL = { running: '실행 중', done: '완료', failed: '실패', stopped: '중지됨' };

function cxEl(id, pid) {
  return document.getElementById(pid === undefined ? id : cxDomId(pid, id));
}

function cxSetText(id, text, pid) {
  const el = cxEl(id, pid);
  if (el) el.textContent = text == null ? '' : String(text);
}

function cxShow(id, on, pid) {
  const el = cxEl(id, pid);
  if (!el) return;
  // 처음 그릴 때 붙어 있는 hidden 속성도 함께 벗긴다(클래스만 바꾸면 계속 숨는다).
  el.classList.toggle('hidden', !on);
  if (on) el.removeAttribute('hidden');
}

/** 슬롯(도우미) 하나의 상태를 홈 카드·탭 표시에 쓴다. */
function cxSlotInfo(pid) {
  pid = cxPid(pid);
  const slot = cxS(pid);
  const label = cxLabel(pid);
  const job = slot.job;
  const st = slot.status || (cx.statusBy && cx.statusBy[pid]) || null;
  if (job && job.state === 'running') return { state: 'running', text: label + ' 작업 중' };
  if (job && job.state === 'done') return { state: 'done', text: label + ' 작업 완료' };
  if (job && (job.state === 'failed' || job.state === 'stopped')) return { state: 'error', text: label + ' 확인 필요' };
  if (st) {
    if (!st.installed) return { state: 'missing', text: label + ' 설치 필요' };
    if (st.runnable === false) return { state: 'error', text: label + ' 실행 불가' };
    if (st.auth && st.auth.state === 'missing') return { state: 'warn', text: label + ' 로그인 필요' };
    return { state: 'ready', text: label + ' 준비됨' };
  }
  return { state: 'checking', text: label + ' 상태 확인 중' };
}
function cxRenderSlotTabs() {
  ['codex', 'gemini'].forEach((pid) => {
    const info = cxSlotInfo(pid);
    const el = document.getElementById(pid === 'gemini' ? 'cxTabGeminiState' : 'cxTabCodexState');
    if (el) { el.textContent = info.text; el.dataset.state = info.state; }
    const tab = document.getElementById(pid === 'gemini' ? 'cxTabGemini' : 'cxTabCodex');
    if (tab) { tab.classList.toggle('active', cx.panelPid === pid); tab.setAttribute('aria-selected', String(cx.panelPid === pid)); }
  });
}
function cxShowProvider(pid) {
  pid = cxPid(pid);
  cx.panelPid = pid;
  ['codex', 'gemini'].forEach((p) => {
    const panel = document.getElementById(p === 'gemini' ? 'cxPanelGemini' : 'cxPanelCodex');
    if (panel) panel.classList.toggle('hidden', p !== pid);
  });
  cxRenderSlotTabs();
  cxBindComposer(pid);
  const slot = cxS(pid);
  if (slot.status) cxRenderStatus({ ...slot.status, job: slot.job }, pid);
  cxRenderWorkStatus(pid);
  cxSyncEmpty(pid);
  cxRenderSaid(pid);
  if (slot.job && slot.job.state === 'running') cxStartTicker(pid);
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

async function cxRefresh(force, pid) {
  if (pid === undefined) {
    await cxRefresh(force, 'codex');
    await cxRefresh(force, 'gemini');
    return;
  }
  pid = cxPid(pid);
  const slot = cxS(pid);
  if (slot.checking) return;
  slot.checking = true;
  const badge = cxEl('cxBadge', pid);
  if (badge && !slot.status) badge.dataset.state = 'checking';
  const r = await cxApi('/api/codex/status?provider=' + encodeURIComponent(pid) + (force ? '&refresh=1' : ''));
  slot.checking = false;
  if (!r.ok || !r.data) {
    cxSetStatusBadge('error', cxLabel(pid) + ' 상태를 확인하지 못했어요', pid);
    cxRenderSlotTabs();
    return;
  }
  slot.status = r.data;
  cx.statusBy[pid] = r.data;
  slot.loaded = true;
  cxRenderStatus(r.data, pid);
  if (r.data.job) {
    const jobProvider = r.data.job.provider || pid;
    if (jobProvider === pid || r.data.job.state === 'running') {
      cxApplyJob(r.data.job);
      slot.resultSeen = true;
    }
  }
  if (r.data.jobs) {
    ['codex', 'gemini'].forEach((p) => {
      const j = r.data.jobs[p];
      if (j && j.id && (!cxS(p).job || cxS(p).job.id !== j.id) && p !== pid) {
        // 다른 도우미의 작업 상태도 홈 카드에는 바로 반영해 둔다(화면을 덮지 않음).
        cxS(p).job = j;
      }
    });
  }
  cxRenderSlotTabs();
  cxRenderWorkStatus(pid);
}

/** 작업 도우미를 바꿨을 때 — 그 도우미의 패널을 보여 주고 상태를 다시 그린다. */
function cxProviderChanged(provider) {
  const pid = cxPid(provider);
  cxShowProvider(pid);
  cxRefresh(false, pid);
}

function cxSetStatusBadge(state, text, pid) {
  pid = cxPid(pid || cx.panelPid);
  const badge = cxEl('cxBadge', pid);
  if (badge) badge.dataset.state = state;
  cxSetText('cxBadgeText', text, pid);
  cxRenderSlotTabs();
}

function cxRenderWorkStatus(pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  const badge = cxEl('cxWorkStatus', pid);
  if (!badge) return;
  const job = slot.job;
  let state = 'idle';
  let text = `${cxLabel(pid)} 작업 대기 중`;
  if ((job && job.state === 'running') || (!job && slot.live && !slot.live.failed)) {
    state = 'running';
    text = `🟡 ${cxLabel(job && job.provider || pid)} 작업 중 (${cxDuration(Date.now() - slot.runningSince)})`;
  } else if (job && job.state === 'done') {
    state = 'done';
    text = `✅ 작업 완료 (${cxDuration(job.elapsed_ms || 0)})`;
  } else if (job || (slot.live && slot.live.failed)) {
    state = 'error';
    text = '⚠️ 오류·중지';
  }
  badge.dataset.state = state;
  // 경과 시간이 바뀌지 않았으면 스크린 리더에 같은 문구를 다시 알리지 않는다.
  if (badge.textContent !== text) badge.textContent = text;
  cxRenderSlotTabs();
}

function cxRenderStatus(st, pid) {
  pid = cxPid(pid || (st && st.provider) || 'codex');
  const slot = cxS(pid);
  const runBtn = cxEl('cxRunBtn', pid);
  const label = cxLabel(st && st.provider || pid);
  const canRun = !!(st.installed && st.runnable !== false);
  if (runBtn) runBtn.disabled = !canRun || !!(slot.job && slot.job.state === 'running');
  if (slot.job && slot.job.state === 'running') {
    cxSetStatusBadge('running', `${cxLabel(slot.job.provider || pid)}가 일하는 중`, pid);
  } else if (!st.installed) {
    cxSetStatusBadge('missing', label + ' 설치 필요', pid);
  } else if (st.auth && st.auth.state === 'missing') {
    cxSetStatusBadge('warn', label + ' 로그인 필요', pid);
  } else if (st.runnable === false) {
    cxSetStatusBadge('error', label + '를 실행하지 못했어요', pid);
  } else {
    const ver = String(st.version || '').replace(/^(?:codex(?:-cli)?|gemini(?:-cli)?)\s*/i, '');
    cxSetStatusBadge('ready', ver ? `${label} ${ver}` : label + ' 준비됨', pid);
  }
  const pathEl = cxEl('cxPath', pid);
  if (pathEl) {
    pathEl.textContent = st.path || '';
    pathEl.title = st.path || '';
    pathEl.classList.toggle('hidden', !st.path);
  }
  // 안내 상자(미설치·로그인 필요)
  const guide = Array.isArray(st.guide) ? st.guide.filter(Boolean) : [];
  const needGuide = !st.installed || (st.auth && st.auth.state === 'missing') || st.runnable === false;
  cxShow('cxGuide', needGuide, pid);
  if (needGuide) {
    const ol = cxEl('cxGuideList', pid);
    if (ol) {
      const rows = guide.length ? guide : [st.message || label + '를 확인해 주세요.'];
      ol.innerHTML = rows
        .map((line) => {
          const m = /^(\d+\))\s*(.*)$/.exec(String(line));
          return m ? `<li><b>${cxEsc(m[1])}</b> ${cxEsc(m[2])}</li>` : `<li>${cxEsc(line)}</li>`;
        })
        .join('');
    }
  }
  cxShow('cxSetup', canRun, pid);
  cxRenderFolders(st, pid);
  cxSyncEmpty(pid);
}

function cxEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function cxRenderFolders(st, pid) {
  pid = cxPid(pid || 'codex');
  const quick = cxEl('cxQuick', pid);
  if (quick) {
    const list = Array.isArray(st.folders) ? st.folders : [];
    quick.innerHTML = list
      .map((f) => `<button type="button" class="cx-chip" data-dir="${cxEsc(f.dir)}" title="${cxEsc(f.dir)}">${cxEsc(f.label)}</button>`)
      .join('');
  }
  const recent = cxEl('cxRecent', pid);
  const input = cxEl('cxFolder', pid);
  const current = String((input || {}).value || '').trim();
  if (recent) {
    const list = Array.isArray(st.recents) ? st.recents : [];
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
  if (input && !input.value) {
    const saved = cxSafeGet(cxFolderKey(pid));
    const recentList = Array.isArray(st.recents) && st.recents.length ? String(st.recents[0]) : '';
    const homeDir = Array.isArray(st.folders) && st.folders.length ? String((st.folders[0] || {}).dir || '') : '';
    input.value = saved || recentList || homeDir || '';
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

async function cxRun(pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  const label = cxLabel(pid);
  if (slot.job && slot.job.state === 'running') {
    cxToast(`이미 ${label}가 일하는 중이에요`);
    return;
  }
  const folderEl = cxEl('cxFolder', pid);
  const promptEl = cxEl('cxPrompt', pid);
  const folder = String((folderEl || {}).value || '').trim();
  const prompt = String((promptEl || {}).value || '').trim();
  if (!folder) {
    cxToast('작업 폴더를 적어 주세요');
    if (folderEl) folderEl.focus();
    return;
  }
  if (!prompt) {
    cxToast(`${label}에게 시킬 일을 적어 주세요`);
    if (promptEl) promptEl.focus();
    return;
  }
  cxSafeSet(cxFolderKey(pid), folder);
  const runBtn = cxEl('cxRunBtn', pid);
  if (runBtn) runBtn.disabled = true;
  // ── 대화형 ── 방금 지시를 말풍선으로 올리고, 이전 턴은 위로 넘기고, 입력칸은 곧바로 비운다.
  //   (넘기지 못하면 아래에서 지시를 입력칸에 되돌린다 — 쓰던 글이 날아가지 않게)
  cxTurnBegin(prompt, folder, slot.scope, pid);
  cxSetStatusBadge('running', `${label}에게 넘기는 중…`, pid);
  const r = await cxApi('/api/codex/run', { method: 'POST', body: { folder, prompt, mode: slot.scope, provider: pid } });
  if (!r.ok || !r.data || !r.data.ok) {
    const msg = (r.data && r.data.error) || `${label}를 실행하지 못했어요`;
    cxToast(msg);
    cxSetStatusBadge('error', msg.length > 30 ? msg.slice(0, 30) + '…' : msg, pid);
    if (r.data && Array.isArray(r.data.guide) && r.data.guide.length) cxRenderStatus({ ...(slot.status || {}), installed: false, guide: r.data.guide }, pid);
    cxShowTurnError(msg, pid);
    const ta = cxEl('cxPrompt', pid);
    if (ta && !ta.value.trim()) {
      ta.value = prompt;
      ta.focus();
    }
    if (runBtn) runBtn.disabled = false;
    return;
  }
  if (r.data.job) cxApplyJob(r.data.job); // new job: cxApplyJob clears the old log
}

async function cxStop(pid) {
  pid = cxPid(pid || 'codex');
  const stopBtn = cxEl('cxStopBtn', pid);
  if (stopBtn) stopBtn.disabled = true;
  const r = await cxApi('/api/codex/stop', { method: 'POST', body: { provider: pid } });
  const job = r.data && r.data.job && (r.data.job.provider || 'codex') === pid ? r.data.job : (r.ok && r.data && r.data.jobs ? r.data.jobs[pid] : null);
  if (r.ok && job) cxApplyJob(job);
  cxToast(r.ok && r.data && r.data.stopped ? `${labelOfStopped(pid)}를 멈췄어요` : '멈출 작업이 없어요');
  cxRenderSlotTabs();
}
function labelOfStopped(pid) { return cxLabel(pid); }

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
function cxRenderSaid(pid) {
  pid = cxPid(pid || 'codex');
  const live = cxS(pid).live;
  if (!live || !live.prompt) {
    cxShow('cxTurn', false, pid);
    cxSyncEmpty(pid);
    return;
  }
  cxShow('cxTurn', true, pid);
  cxSetText('cxSaidBody', live.prompt, pid);
  cxSetText('cxSaidMeta', cxSaidMetaText(live), pid);
  cxSyncEmpty(pid);
}

/** 지시도 없고 지난 턴도 없을 때만 첫 안내를 보여 준다. */
function cxSyncEmpty(pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  const thread = cxEl('cxThread', pid);
  const hasThread = !!(thread && thread.childElementCount);
  const hasLive = !!(slot.live && slot.live.prompt);
  const runnable = !!(slot.status && slot.status.installed && slot.status.runnable !== false);
  cxShow('cxEmpty', !hasThread && !hasLive && runnable, pid);
  const clearBtn = cxEl('cxClearAll', pid);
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
function cxBuildPast(live, job, pid) {
  pid = cxPid(pid || 'codex');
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

  const log = cxEl('cxLog', pid);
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
  const ping = cxResultText(job || cxLiveAsJob(live), pid);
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
function cxLiveAsJob(live, pid) {
  return {
    provider: cxPid(pid || 'codex'),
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
function cxArchiveLive(pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  const live = slot.live;
  if (!live || !live.prompt) return;
  const thread = cxEl('cxThread', pid);
  if (!thread) return;
  const job = live.jobId && slot.job && slot.job.id === live.jobId ? slot.job : null;
  const atBottom = cxBodyAtBottom(pid);
  thread.appendChild(cxBuildPast(live, job, pid));
  while (thread.childElementCount > CX_MAX_TURNS) thread.removeChild(thread.firstElementChild);
  cxShow('cxThread', true, pid);
  slot.live = null;
  if (atBottom) cxScrollBodyToEnd(pid);
}

/** 새 지시 하나를 시작한다: 이전 턴은 위로, 방금 지시는 말풍선으로, 입력칸은 비운다. */
function cxTurnBegin(prompt, folder, mode, pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  const prevJobId = slot.job ? slot.job.id : '';
  cxArchiveLive(pid);
  slot.live = {
    prompt: String(prompt || ''),
    folder: String(folder || ''),
    mode: mode === 'read' ? 'read' : 'edit',
    jobId: '',
    failed: false,
    error: '',
    at: Date.now(),
  };
  slot.job = null;
  slot.ignoreJobId = prevJobId; // 바로 위로 넘긴 작업의 늦은 SSE 소식은 무시
  cxClearLogQuiet(pid);
  cxShow('cxLogWrap', false, pid);
  cxShow('cxResult', false, pid);
  cxSetText('cxTimer', '', pid);
  cxSetText('cxJobTitle', '작업 로그 — ' + folder, pid);
  slot.resultSeen = false;
  slot.runningSince = slot.live.at;
  cxRenderWorkStatus(pid);
  cxStartTicker(pid);
  cxRenderSaid(pid);
  // 방금 올린 지시가 보이도록(그 아래에 로그가 쌓인다)
  const body = cxEl('cxBody', pid);
  const turn = cxEl('cxTurn', pid);
  if (body && turn) {
    body.scrollTop += turn.getBoundingClientRect().top - body.getBoundingClientRect().top - 6;
  }
  // 입력칸은 곧바로 비운다 — 다음 지시를 지우지 않고 바로 쓸 수 있게.
  const ta = cxEl('cxPrompt', pid);
  if (ta) {
    ta.value = '';
    if (typeof ta.focus === 'function') ta.focus();
  }
}

/** 넘기지 못한 지시를 결과 칸에 이유와 함께 보여 준다. */
function cxShowTurnError(msg, pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  if (slot.live) {
    slot.live.failed = true;
    slot.live.error = String(msg || '');
  }
  cxStopTicker(pid);
  cxRenderWorkStatus(pid);
  cxShow('cxResult', true, pid);
  cxSetText('cxResultTitle', '⚠️ 실행하지 못했어요', pid);
  cxSetText('cxResultMeta', '', pid);
  cxSetText('cxResultBody', String(msg || ''), pid);
  cxRenderSaid(pid);
  cxScrollBodyToEnd(pid);
}

/** 지난 지시·결과를 모두 지운다(지금 턴은 남긴다). */
function cxClearHistory(pid) {
  pid = cxPid(pid || 'codex');
  const thread = cxEl('cxThread', pid);
  if (thread) {
    thread.innerHTML = '';
    cxShow('cxThread', false, pid);
  }
  cxSyncEmpty(pid);
  cxToast('지난 지시 내역을 지웠어요');
}

function cxBodyAtBottom(pid) {
  const body = cxEl('cxBody', pid);
  if (!body) return true;
  return body.scrollHeight - body.scrollTop - body.clientHeight < 60;
}

function cxScrollBodyToEnd(pid) {
  const body = cxEl('cxBody', pid);
  if (body) body.scrollTop = body.scrollHeight;
}

/* ── 작업 상태 그리기 ─────────────────────────────────────────────── */

/** 서버 작업과 지금 턴을 짝지음: 새 작업이면 이전 턴을 위로 넘기고 이 작업을 지금 턴으로. */
function cxEnsureTurnFor(job, pid) {
  pid = cxPid(pid || job.provider || 'codex');
  const slot = cxS(pid);
  if (slot.live && slot.live.jobId === job.id) return;
  // 방금 넣은 지시(cxTurnBegin)가 이 작업으로 확정됨
  if (slot.live && slot.live.prompt && !slot.live.jobId && !slot.live.failed) {
    slot.live.jobId = job.id;
    slot.ignoreJobId = '';
    return;
  }
  // 화면을 새로 열었거나 서버에서 다른 작업으로 바뀌었다 → 남은 턴은 위로, 이 작업을 지금 턴으로.
  if (slot.live && slot.live.prompt) cxArchiveLive(pid);
  slot.ignoreJobId = '';
  slot.live = {
    prompt: String(job.prompt || ''),
    folder: String(job.folder || ''),
    mode: job.mode === 'read' ? 'read' : 'edit',
    jobId: job.id,
    failed: false,
    error: '',
    at: Date.parse(job.started_at || '') || Date.now(),
  };
  cxRenderSaid(pid);
}

function cxApplyJob(job, opts) {
  if (!job || !job.id) return;
  const pid = cxPid(job.provider || 'codex');
  const slot = cxS(pid);
  // 방금 내역으로 넘긴 작업의 늦은 신호(SSE 마지막 소식)는 새 턴에 붙이지 않는다.
  if (slot.ignoreJobId && job.id === slot.ignoreJobId && (!slot.job || slot.job.id !== job.id)) return;
  const sameJob = slot.job && slot.job.id === job.id;
  const wasRunning = sameJob ? slot.job.state === 'running' : !!(slot.live && !slot.live.jobId && !slot.live.failed);
  // 뒤늦게 도착한 옛 상태(SSE 로 이미 '완료'를 받았는데 POST 응답의 '실행 중'이 나중에 옴)는 버린다.
  const rank = { running: 0, done: 1, failed: 1, stopped: 1 };
  if (sameJob && (rank[job.state] ?? 0) < (rank[slot.job.state] ?? 0)) return;
  if (!sameJob) {
    cxEnsureTurnFor(job, pid);
    slot.seq = 0;
    slot.resultSeen = false;
    cxClearLogQuiet(pid);
  }
  slot.job = job;
  const running = job.state === 'running';
  cxShow('cxLogWrap', true, pid);
  const runBtn = cxEl('cxRunBtn', pid);
  const stopBtn = cxEl('cxStopBtn', pid);
  if (runBtn) runBtn.disabled = running || !(slot.status && slot.status.installed && slot.status.runnable !== false);
  if (stopBtn) stopBtn.disabled = !running;

  cxSetText('cxJobTitle', `작업 로그 — ${job.folder || ''}`, pid);
  if (running) {
    slot.runningSince = Date.parse(job.started_at || '') || Date.now();
    cxStartTicker(pid);
    cxSetStatusBadge('running', `${cxLabel(pid)}가 일하는 중`, pid);
  } else {
    cxStopTicker(pid);
    cxSetText('cxTimer', cxDuration(job.elapsed_ms || 0), pid);
    if (job.state === 'done') cxSetStatusBadge('ready', '작업 완료', pid);
    else if (job.state === 'stopped') cxSetStatusBadge('warn', '중지됨', pid);
    else cxSetStatusBadge('error', '작업 실패', pid);
  }
  cxRenderWorkStatus(pid);
  if (job.state === 'done' && wasRunning) cxToast(`${cxLabel(pid)} 작업이 완료되었어요!`);
  cxRenderResult(job, pid);
  // 지금 화면에 없던 로그는 서버에 한 번 더 물어 채운다(창을 새로 열었을 때).
  if (!(opts && opts.fromPoll)) cxCatchUpLog(pid);
}

function cxRenderResult(job, pid) {
  pid = cxPid(pid || job.provider || 'codex');
  const slot = cxS(pid);
  const running = job.state === 'running';
  cxShow('cxResult', !running && !!(job.final || job.error || job.summary), pid);
  if (running) return;
  const title = cxEl('cxResultTitle', pid);
  if (title) title.textContent = job.state === 'done' ? '✅ 결과' : job.state === 'stopped' ? '■ 중지됨' : '⚠️ 실패';
  const meta = cxEl('cxResultMeta', pid);
  if (meta) {
    const bits = [cxDuration(job.elapsed_ms || 0)];
    if (job.exit_code != null) bits.push('종료 코드 ' + job.exit_code);
    meta.textContent = bits.join(' · ');
  }
  const body = cxEl('cxResultBody', pid);
  if (body) {
    body.textContent = String(job.final || job.error || job.summary || '').trim();
  }
  // 결과가 처음 나올 때 한 번은 보이게 내려 준다(로그에 밀려 화면 밖에 있지 않게).
  if (!slot.resultSeen) {
    slot.resultSeen = true;
    cxScrollBodyToEnd(pid);
  }
  cxSyncEmpty(pid);
}

function cxDuration(ms) {
  const s = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (s < 60) return s + '초';
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `${m}분 ${r}초` : `${m}분`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
}

function cxStartTicker(pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  if (slot.tick) return;
  slot.tick = setInterval(() => {
    if (slot.job ? slot.job.state !== 'running' : !slot.live || slot.live.failed) {
      cxStopTicker(pid);
      return;
    }
    const ms = Date.now() - (slot.runningSince || Date.now());
    cxSetText('cxTimer', '⏱ ' + cxDuration(ms), pid);
    cxRenderWorkStatus(pid);
  }, 1000);
}

function cxStopTicker(pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  if (slot.tick) clearInterval(slot.tick);
  slot.tick = null;
}

/* ── 로그 ─────────────────────────────────────────────────────────────── */

function cxClearLogQuiet(pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  const box = cxEl('cxLog', pid);
  if (box) box.innerHTML = '';
  slot.nodes = 0;
  slot.seq = 0;
}

function cxClearLog(pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  // 지금 턴의 로그 칸만 비운다(말풍선·결과 카드는 그대로 — "지난 내역" 버튼과 다른 뜻).
  const box = cxEl('cxLog', pid);
  if (box) box.innerHTML = '';
  slot.nodes = 0;
  cxShow('cxLogWrap', false, pid);
  cxShow('cxResult', false, pid);
  cxToast('이번 턴의 진행 로그를 지웠어요');
}

function cxAppendLines(lines, pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  const box = cxEl('cxLog', pid);
  if (!box || !Array.isArray(lines) || !lines.length) return;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const bodyAtBottom = cxBodyAtBottom(pid);
  const frag = document.createDocumentFragment();
  for (const line of lines) {
    const seq = Number(line && line.seq) || 0;
    if (seq && seq <= slot.seq) continue; // SSE 와 되묻기가 겹쳐도 한 번만
    if (seq) slot.seq = seq;
    const row = document.createElement('div');
    row.className = 'cx-line ' + (CX_LINE_CLASS[line.kind] || 'cx-out');
    row.textContent = String(line.text == null ? '' : line.text);
    frag.appendChild(row);
    slot.nodes += 1;
  }
  box.appendChild(frag);
  while (box.childElementCount > 900) box.removeChild(box.firstElementChild);
  if (atBottom) box.scrollTop = box.scrollHeight;
  // 화면이 아래에 머물러 있으면 대화도 함께 내려 준다(올려 보는 중이면 그대로 둔다).
  if (bodyAtBottom) cxScrollBodyToEnd(pid);
}

async function cxCatchUpLog(pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  if (!slot.job) return;
  const id = slot.job.id;
  const r = await cxApi('/api/codex/job?provider=' + encodeURIComponent(pid) + '&since=' + slot.seq);
  if (!r.ok || !r.data) return;
  // 물어보는 사이에 새 턴이 시작됐으면(지금 턴이 비었거나 다른 작업) 이 응답은 버린다.
  if (!slot.job || slot.job.id !== id) return;
  const fresh = r.data.job;
  if (fresh && fresh.id === id) {
    cxApplyJob(fresh, { fromPoll: true });
  }
  const lines = r.data.lines || [];
  if (lines.length) cxAppendLines(lines, pid);
}

function cxLogText(pid) {
  pid = cxPid(pid || 'codex');
  const box = cxEl('cxLog', pid);
  if (!box) return '';
  return Array.from(box.children)
    .map((n) => n.textContent)
    .join('\n');
}

async function cxCopyLog(pid) {
  pid = cxPid(pid || 'codex');
  const text = cxLogText(pid);
  if (!text.trim()) {
    cxToast('복사할 로그가 없어요');
    return;
  }
  const ok = await cxCopy(text);
  cxToast(ok ? '로그를 복사했어요' : '복사하지 못했어요');
}

async function cxCopyResult(pid) {
  pid = cxPid(pid || 'codex');
  const text = cxResultText(null, pid);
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

function cxResultText(job, pid) {
  pid = cxPid(pid || (job && job.provider) || 'codex');
  job = job || cxS(pid).job;
  if (!job || !(job.prompt || job.final || job.error)) return '';
  const label = CX_KIND_LABEL[job.state] || job.state || '';
  const provider = job.provider || pid;
  const rows = [`🛠️ PC 작업(${cxLabel(provider)}) — ${job.folder || ''}`];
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

function cxSendToLara(sendNow, pid) {
  pid = cxPid(pid || 'codex');
  cxSendText(cxResultText(null, pid), sendNow);
}

/* ── 입력창: 한글 조합 중 Enter 도 한 번에 실행 ─────────────────────── */

function cxBindComposer(pid) {
  pid = cxPid(pid || 'codex');
  const ta = cxEl('cxPrompt', pid);
  if (!ta || ta.dataset.bound === '1') return;
  ta.dataset.bound = '1';
  const ime = { composing: false, pending: false, timer: 0, since: 0 };
  const fire = () => {
    ime.pending = false;
    clearTimeout(ime.timer);
    ime.timer = setTimeout(() => {
      ime.timer = 0;
      cxRun(pid);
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
    cxRun(pid);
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
        if (d && d.jobs) {
          ['codex', 'gemini'].forEach((p) => {
            const j = d.jobs[p];
            if (j && j.id && (!cxS(p).job || cxS(p).job.id !== j.id) && !(d.job && (d.job.provider || 'codex') === p)) {
              cxS(p).job = j;
              cxRenderWorkStatus(p);
            }
          });
        }
      } catch {}
    });
    es.addEventListener('codex-log', (e) => {
      try {
        const d = JSON.parse(e.data);
        if (!d || !Array.isArray(d.lines)) return;
        const owners = ['codex', 'gemini'].filter((p) => cxS(p).job && d.id === cxS(p).job.id);
        if (d.provider) owners.sort((a, b) => (a === d.provider ? -1 : b === d.provider ? 1 : 0));
        owners.forEach((p) => cxAppendLines(d.lines, p));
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

/** 화면이 열렸을 때: 두 도우미의 설치 확인 + 진행 중인 작업 복원 */
async function cxEnter() {
  ['codex', 'gemini'].forEach((pid) => cxBindComposer(pid));
  cxEvents();
  for (const pid of ['codex', 'gemini']) {
    const slot = cxS(pid);
    if (!slot.loaded) await cxRefresh(false, pid);
    else if (slot.status) cxRenderStatus({ ...slot.status, job: slot.job }, pid);
    if (slot.job) await cxCatchUpLog(pid);
    cxRenderSaid(pid);
    cxSyncEmpty(pid);
    if (slot.job && slot.job.state === 'running') cxStartTicker(pid);
  }
  cxRenderSlotTabs();
  // SSE 가 막힌 환경이면 1.5초마다 조용히 물어본다.
  if (!cx.poll) {
    cx.poll = setInterval(() => {
      if (document.hidden) return;
      ['codex', 'gemini'].forEach((pid) => {
        const slot = cxS(pid);
        if (slot.job && slot.job.state === 'running' && !cx.sse) cxCatchUpLog(pid);
      });
    }, 1500);
  }
}

function cxScope(mode, pid) {
  pid = cxPid(pid || 'codex');
  const slot = cxS(pid);
  slot.scope = mode === 'read' ? 'read' : 'edit';
  const edit = cxEl('cxScopeEdit', pid);
  const read = cxEl('cxScopeRead', pid);
  if (edit) edit.classList.toggle('active', slot.scope === 'edit');
  if (read) read.classList.toggle('active', slot.scope === 'read');
  cxSetText(
    'cxScopeNote',
    slot.scope === 'read'
      ? '읽기만 합니다 — 파일을 고치지 않고 알려 주기만 해요.'
      : '이 폴더 안의 파일만 고칩니다. 폴더 밖 파일·윈도우 설정은 건드리지 않아요.',
    pid,
  );
}

async function cxCopyGuide(pid) {
  pid = cxPid(pid || cxProviderId());
  const st = cxS(pid).status || cx.statusBy[pid];
  const fallback = pid === 'gemini' ? ['npm i -g @google/gemini-cli', 'gemini'] : ['npm i -g @openai/codex', 'codex login'];
  const lines = (st && Array.isArray(st.guide) && st.guide.length ? st.guide : fallback).join('\n');
  const ok = await cxCopy(lines);
  cxToast(ok ? '안내를 복사했어요' : '복사하지 못했어요');
}

/** 단일 화면 HTML 이던 PC 작업을 도우미별 독립 패널 두 개로 나눈다(코덱스=기존 ID, 제미나이=cxG… ID). */
function cxEnsurePanels() {
  const view = document.getElementById('codexView');
  if (!view || document.getElementById('cxPanelCodex')) return;
  if (!view.firstChild) return;
  const codexPanel = document.createElement('div');
  codexPanel.className = 'cx-panel';
  codexPanel.id = 'cxPanelCodex';
  codexPanel.dataset.provider = 'codex';
  while (view.firstChild) codexPanel.appendChild(view.firstChild);
  view.appendChild(codexPanel);

  const g = codexPanel.cloneNode(true);
  g.id = 'cxPanelGemini';
  g.dataset.provider = 'gemini';
  g.classList.add('hidden');
  g.querySelectorAll('[id]').forEach((el) => {
    if (el.id && el.id.startsWith('cx')) el.id = 'cxG' + el.id.slice(2);
  });
  g.querySelectorAll('label[for]').forEach((el) => {
    const f = el.getAttribute('for') || '';
    if (f.startsWith('cx')) el.setAttribute('for', 'cxG' + f.slice(2));
  });
  const rewrites = [
    [/cxClearHistory\(\)/g, "cxClearHistory('gemini')"],
    [/cxRefresh\(true\)/g, "cxRefresh(true, 'gemini')"],
    [/cxCopyGuide\(\)/g, "cxCopyGuide('gemini')"],
    [/cxCopyLog\(\)/g, "cxCopyLog('gemini')"],
    [/cxClearLog\(\)/g, "cxClearLog('gemini')"],
    [/cxSendToLara\(false\)/g, "cxSendToLara(false, 'gemini')"],
    [/cxSendToLara\(true\)/g, "cxSendToLara(true, 'gemini')"],
    [/cxCopyResult\(\)/g, "cxCopyResult('gemini')"],
    [/cxScope\('edit'\)/g, "cxScope('edit', 'gemini')"],
    [/cxScope\('read'\)/g, "cxScope('read', 'gemini')"],
    [/cxStop\(\)/g, "cxStop('gemini')"],
    [/cxRun\(\)/g, "cxRun('gemini')"],
  ];
  g.querySelectorAll('[onclick]').forEach((el) => {
    let h = el.getAttribute('onclick') || '';
    for (const [re, to] of rewrites) h = h.replace(re, to);
    el.setAttribute('onclick', h);
  });
  const setTxt = (sel, text) => { const el = g.querySelector(sel); if (el) el.textContent = text; };
  setTxt('.cx-guide b', '이 PC에 제미나이(Gemini CLI)를 연결하면 여기서 바로 일을 맡길 수 있어요');
  setTxt('#cxGEmpty b', '제미나이에게 이 폴더에서 할 일을 지시해 보세요');
  const ep = g.querySelector('#cxGEmpty p');
  if (ep) ep.textContent = '코덱스와 동시에 각자 작업을 실행할 수 있어요. 지시는 대화처럼 위로 쌓이고, 그 아래에 로그와 결과가 이어집니다.';
  const ws = g.querySelector('.cx-work-status');
  if (ws) ws.textContent = '제미나이 작업 대기 중';
  setTxt('#cxGBadgeText', '제미나이 확인 중…');
  const fi = g.querySelector('#cxGFolder');
  if (fi) fi.placeholder = 'C:\\gemini-project';
  // 패널 머리글(어느 도우미인지 한눈에)
  const head = document.createElement('div');
  head.className = 'cx-panel-title';
  head.textContent = '제미나이 (Gemini) 작업 슬롯';
  g.insertBefore(head, g.firstChild);
  const headC = document.createElement('div');
  headC.className = 'cx-panel-title';
  headC.textContent = '코덱스 (Codex) 작업 슬롯';
  codexPanel.insertBefore(headC, codexPanel.firstChild);
  view.appendChild(g);
}

// 폴더 칩(빠른 선택 · 최근 폴더) 누르기 — 어느 도우미 패널의 칩인지 그 패널 입력칸에 넣는다.
document.addEventListener('click', (e) => {
  const chip = e.target.closest && e.target.closest('.cx-chip');
  if (!chip) return;
  const dir = chip.dataset.dir || '';
  const panel = chip.closest ? chip.closest('.cx-panel') : null;
  const pid = panel && panel.dataset.provider === 'gemini' ? 'gemini' : 'codex';
  const input = cxEl('cxFolder', pid);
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

cxEnsurePanels();
cxScope('edit', 'codex');
cxScope('edit', 'gemini');
cxBindComposer('codex');
cxBindComposer('gemini');
