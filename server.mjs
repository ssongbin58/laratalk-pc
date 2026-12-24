// 라라톡 PC — 로컬 서버 (127.0.0.1 전용)
//   · 피클 서버(SSE)와의 연결을 이 서버가 들고 있고, 화면(브라우저)에는 로컬로만 중계한다.
//   · 카카오 로그인 · 세션 자동 갱신 · 메시지 전송 · 카드 답변 · 첨부 중계를 맡는다.
//   · 외부 패키지 0개: Node.js 내장 모듈만 쓴다.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { PickleApi, PickleError, decodeJwtExp, attachmentMime, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES } from './lib/pickle.mjs';
import * as kakao from './lib/kakao.mjs';
import * as store from './lib/store.mjs';
import * as dashboard from './lib/dashboard.mjs';
import * as workArchive from './lib/work-archive.mjs';
import * as codexlib from './lib/codex.mjs';
import * as geminilib from './lib/gemini.mjs';
import * as customerCare from './lib/customer-care.mjs';
import * as commandCenter from './lib/command-center.mjs';
import * as calendar from './lib/calendar.mjs';
// 화면(partial-chat.js)과 같은 경로 규칙 — public/lara-paths.js 한 곳에서 온다.
import laraPaths from './public/lara-paths.js';
import { runUpdate, prepareServerRestart } from './update.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');
// 라라랜드 가족 일러스트 아이콘(assets\laratalk-icon.png · assets\laratalk.ico).
// 브라우저 탭·Edge/Chrome 전용 창(--app)의 창/작업표시줄 아이콘이 여기서 나온다.
const ASSETS_DIR = path.join(HERE, 'assets');
const ICON_ALIASES = new Map([
  ['/favicon.ico', 'laratalk.ico'],
  ['/icon.png', 'laratalk-icon.png'],
  ['/icon-512.png', 'laratalk-icon.png'],
  ['/icon-192.png', 'laratalk-icon-192.png'],
  ['/apple-touch-icon.png', 'laratalk-icon-180.png'],
]);
const VERSION = '1.5.0';
const PORT_START = Number(process.env.LARATALK_PORT || 48700);
const PORT_TRIES = 20;
const HOST = '127.0.0.1';
const AUTH_WAIT_MS = 180000;

const paths = store.filePaths();

const app = {
  phase: 'starting', // starting | signed_out | connecting | connected | error
  message: '',
  error: '',
  roomId: '',
  roomTitle: '라라',
  characterName: '라라',
  avatarUrl: '',
  me: null,
  lastSeq: 0,
  streamState: 'off', // off | connecting | open
  port: 0,
  pendingAuth: null,
  scheme: null,
  session: null,
  api: null,
};

let server = null;
let streamAbort = null;
let streamPromise = null;
let dashDoc = null;
let calendarCache = { key: '', at: 0, feed: null };
let archDoc = null;
let updateInProgress = false;
let restartPending = false;
let activeMutations = 0;
const instance = randomUUID();
const clients = new Set();

// ── 세션 파일 ────────────────────────────────────────────────────────────────

function loadSession() {
  const s = store.readJson(paths.session);
  if (!s || typeof s !== 'object' || !s.login_session_token) return null;
  return s;
}

function saveSession(next) {
  const merged = { ...(app.session || {}), ...next, saved_at: new Date().toISOString() };
  app.session = merged;
  store.writeJson(paths.session, merged);
}

function clearSession() {
  app.session = null;
  store.removeFile(paths.session);
}

// ── 오늘 요약판(dashboard.json) ──────────────────────────────────────────────

function loadDashboard() {
  const raw = store.readJson(paths.dashboard);
  if (raw && typeof raw === 'object') {
    const clean = dashboard.sanitizeDashboard(raw);
    if (typeof raw.updated_at === 'string') clean.updated_at = raw.updated_at;
    return clean;
  }
  // 처음 켜면 빈 요약판으로 시작한다(개인 일정·고객 이름은 코드에 넣지 않는다).
  const seeded = dashboard.seedDashboard();
  try {
    store.writeJson(paths.dashboard, seeded);
  } catch {}
  return seeded;
}

function getDashboard() {
  if (!dashDoc) dashDoc = loadDashboard();
  return dashDoc;
}

function saveDashboard(next) {
  dashDoc = next;
  try {
    store.writeJson(paths.dashboard, next);
  } catch (e) {
    store.log('요약판 저장 실패', e && e.message ? e.message : String(e));
  }
  broadcast('dashboard', next);
}

// ── 작업 보관함(work-archive.json) ────────────────────────────────────────
//   라라 말풍선·카드에서 보관한 글, 사이드바에서 직접 쓴 작업을 이 PC에 남긴다.
//   localStorage 가 아니라 데이터 폴더의 파일이라 Edge/Chrome 을 오가도 그대로다.
//
//   GET    /api/archive        지금 보관함
//   POST   /api/archive        { title?, body, source? } → 맨 위에 담기(같은 본문은 중복 저장 안 함)
//   PUT    /api/archive/:id    { title?, body? } → 제목·본문 고치기
//   DELETE /api/archive/:id    지우기

function loadArchive() {
  const raw = store.readJson(paths.archive);
  if (raw && typeof raw === 'object') return workArchive.sanitizeArchive(raw);
  const seeded = workArchive.seedArchive();
  try {
    store.writeJson(paths.archive, seeded);
  } catch {}
  return seeded;
}

function getArchive() {
  if (!archDoc) archDoc = loadArchive();
  return archDoc;
}

function saveArchive(next) {
  archDoc = next;
  try {
    store.writeJson(paths.archive, next);
  } catch (e) {
    store.log('작업 보관함 저장 실패', e && e.message ? e.message : String(e));
  }
  broadcast('archive', next);
}

// ── PC 작업(코덱스) ─────────────────────────────────────────────────────────
//
// 이 PC에 깔린 Codex CLI(`codex`)를 불러 `codex exec` 로 일을 시키고, 그 진행 로그를
// 화면(🛠️ PC 작업 탭)에 그대로 흘려보낸다. 새 API 키가 아니라 이미 로그인해 둔
// 코덱스 계정을 쓴다. 지시(프롬프트)는 명령줄이 아니라 stdin 으로 넣는다.
//
//   GET  /api/codex/status   설치·로그인·실행 가능 여부 + 최근 폴더 + 지금 작업 상태
//   POST /api/codex/run      { folder, prompt, mode: 'edit'|'read' } → 실행
//   POST /api/codex/stop     실행 중인 작업을 그 아래 프로세스까지 함께 중지
//   GET  /api/codex/job      ?since=N 이후의 로그 줄(SSE 가 끊겼을 때의 보충)

const cx = {
  // 도우미별 설치 확인 결과(60초 동안 그대로 쓴다) — 'codex' | 'gemini'
  statuses: { codex: { status: null, at: 0 }, gemini: { status: null, at: 0 } },
  // 도우미별 독립 실행 슬롯 — 코덱스와 제미나이를 동시에 각자 실행한다.
  slots: {
    codex: { job: null, child: null },
    gemini: { job: null, child: null },
  },
};

/** 도우미 이름의 실행 슬롯(없으면 만든다). */
function cxSlot(provider) {
  const name = cxProvider(provider);
  if (!cx.slots[name]) cx.slots[name] = { job: null, child: null };
  return cx.slots[name];
}

/** 두 슬롯의 지금(또는 마지막) 작업을 한 번에 돌려준다. */
function cxJobsMeta() {
  return { codex: cxJobMeta(cxSlot('codex').job), gemini: cxJobMeta(cxSlot('gemini').job) };
}

/** 도우미 구분 없이 부를 때(예전 API 호환): 가장 최근에 시작한 작업을 고른다. */
function cxLatestJob() {
  const jobs = ['codex', 'gemini'].map((p) => cxSlot(p).job).filter(Boolean);
  if (!jobs.length) return null;
  const at = (j) => Number(j.startedMs || Date.parse(j.started_at || '') || 0);
  return jobs.slice().sort((a, b) => at(b) - at(a))[0];
}

/** 실행 중인 작업이 하나라도 있는지. */
function cxAnyRunning() {
  return ['codex', 'gemini'].some((p) => {
    const j = cxSlot(p).job;
    return !!(j && j.state === 'running');
  });
}

/** 작업 도우미 이름 정리 — 모르는 값은 코덱스로 본다. */
function cxProvider(raw) {
  const v = String(raw == null ? '' : raw).trim().toLowerCase();
  return v === 'gemini' ? 'gemini' : 'codex';
}

function providerLabelOfJob(job) {
  return cxProviderLabel(job && job.provider);
}

function cxProviderLabel(provider) {
  return cxProvider(provider) === 'gemini' ? geminilib.LABEL : '코덱스';
}

function cxRecentsFile() {
  return path.join(paths.home, 'codex-recents.json');
}

function cxRecents() {
  const raw = store.readJson(cxRecentsFile());
  if (!Array.isArray(raw)) return [];
  return raw.filter((d) => typeof d === 'string' && d).slice(0, 8);
}

function cxPushRecent(dir) {
  const list = [dir, ...cxRecents().filter((d) => d !== dir)].slice(0, 8);
  try {
    store.writeJson(cxRecentsFile(), list);
  } catch {}
  return list;
}

function cxJobMeta(job) {
  const j = job === undefined ? cxLatestJob() : job;
  if (!j) return null;
  return {
    id: j.id,
    state: j.state, // running | done | failed | stopped
    provider: j.provider || 'codex',
    folder: j.folder,
    mode: j.mode,
    prompt: j.prompt,
    started_at: j.started_at,
    ended_at: j.ended_at,
    elapsed_ms: j.elapsed_ms,
    exit_code: j.exit_code,
    final: j.final,
    summary: j.summary,
    error: j.error,
    seq: j.seq,
    line_count: j.lines.length,
    truncated: !!j.truncated,
  };
}

function cxFlush(job) {
  if (job.flushTimer) {
    clearTimeout(job.flushTimer);
    job.flushTimer = 0;
  }
  const lines = job.pending.splice(0, job.pending.length);
  if (lines.length) broadcast('codex-log', { id: job.id, lines });
}

function cxPushLine(job, kind, text) {
  const t = String(text == null ? '' : text);
  if (!t.trim()) return;
  job.seq += 1;
  const line = {
    seq: job.seq,
    kind,
    text: t.length > codexlib.MAX_LINE_CHARS ? t.slice(0, codexlib.MAX_LINE_CHARS) + ' …' : t,
    at: new Date().toISOString(),
  };
  job.lines.push(line);
  if (job.lines.length > codexlib.MAX_LINES) {
    job.lines.splice(0, job.lines.length - codexlib.MAX_LINES);
    job.truncated = true;
  }
  job.pending.push(line);
  if (!job.flushTimer) {
    // 코덱스는 한꺼번에 여러 줄을 뱉는다 — 80ms 모아서 한 번에 보낸다.
    job.flushTimer = setTimeout(() => cxFlush(job), 80);
    if (job.flushTimer.unref) job.flushTimer.unref();
  }
}

function cxProgress(job) {
  broadcast('codex', { job: cxJobMeta(job), jobs: cxJobsMeta(), provider: job && job.provider ? job.provider : 'codex' });
}

function cxSummary(job) {
  const stateLabel = { done: '완료', failed: '실패', stopped: '중지됨', running: '실행 중' }[job.state] || job.state;
  const rows = [`🛠️ PC 작업(${cxProviderLabel(job.provider)}) — ${job.folder}`];
  rows.push(`· 상태: ${stateLabel} (${codexlib.humanDuration(job.elapsed_ms || 0)}${job.exit_code == null ? '' : `, 종료 코드 ${job.exit_code}`})`);
  rows.push(`· 지시: ${String(job.prompt || '').replace(/\s+/g, ' ').slice(0, 240)}`);
  if (job.error) rows.push(`· 메모: ${job.error}`);
  const final = String(job.final || '').trim();
  if (final) rows.push('', final.length > 2500 ? final.slice(0, 2500) + '\n…(뒤는 줄였어요)' : final);
  else if (job.state === 'running') rows.push('', '(아직 결과가 없어요)');
  return rows.join('\n');
}

async function cxStatus({ provider = 'codex', refresh = false } = {}) {
  const name = cxProvider(provider);
  const slot = cx.statuses[name];
  const now = Date.now();
  if (!refresh && slot.status && now - slot.at < 60000) {
    return { ...slot.status, provider: name, recents: cxRecents(), job: cxJobMeta(cxSlot(name).job), jobs: cxJobsMeta() };
  }
  const det =
    name === 'gemini'
      ? await geminilib.detect({
          env: process.env,
          platform: process.platform,
          home: process.env.LARATALK_GEMINI_HOME || process.env.LARATALK_CODEX_HOME || undefined,
          override: process.env.LARATALK_GEMINI_PATH || '',
        })
      : await codexlib.detect({
          env: process.env,
          platform: process.platform,
          home: process.env.LARATALK_CODEX_HOME || undefined,
          override: process.env.LARATALK_CODEX_PATH || '',
        });
  slot.status = det;
  slot.at = now;
  store.log(name === 'gemini' ? '제미나이 확인' : '코덱스 확인', det.installed ? det.path : '미설치', det.version || '');
  return { ...det, provider: name, recents: cxRecents(), job: cxJobMeta(cxSlot(name).job), jobs: cxJobsMeta() };
}

function cxOnStdoutLine(job, rawLine) {
  const line = job.provider === 'gemini' ? geminilib.stripAnsi(rawLine).replace(/\r$/, '') : String(rawLine == null ? '' : rawLine).replace(/\r$/, '');
  if (!line.trim()) return;
  if (!job.json) {
    job.textOut = (job.textOut ? job.textOut + '\n' : '') + line;
    cxPushLine(job, 'msg', line);
    return;
  }
  let ev;
  try {
    ev = JSON.parse(line);
  } catch {
    // JSONL 이 아닌 줄(경고문 등)은 그대로 보여 준다.
    cxPushLine(job, 'out', line);
    return;
  }
  job.events.push(ev);
  if (job.events.length > 4000) job.events.splice(0, 1000);
  for (const row of codexlib.parseCodexEvent(ev)) cxPushLine(job, row.kind, row.text);
  if (ev && ev.type === 'turn.completed' && ev.usage) job.usage = ev.usage;
}

function cxFail(job, message) {
  job.state = job.state === 'stopped' ? 'stopped' : 'failed';
  job.error = job.error || message || `${cxProviderLabel(job.provider)}를 실행하지 못했습니다`;
  job.ended_at = job.ended_at || new Date().toISOString();
  job.elapsed_ms = job.elapsed_ms || Date.now() - job.startedMs;
  cxPushLine(job, 'err', job.error);
  job.summary = cxSummary(job);
  cxFlush(job);
  cxProgress(job);
  const slot = cxSlot(job.provider);
  if (slot.job === job) slot.child = null;
}

async function cxStart(body) {
  const b = body && typeof body === 'object' ? body : {};
  const provider = cxProvider(b.provider);
  const slot = cxSlot(provider);
  if (slot.job && slot.job.state === 'running') {
    return { status: 409, body: { ok: false, error: cxProviderLabel(provider) + '가 아직 일하는 중이에요. [■ 중지]를 누른 뒤 다시 실행해 주세요.' } };
  }
  const label = cxProviderLabel(provider);
  const st = await cxStatus({ provider });
  if (!st.installed) {
    return { status: 409, body: { ok: false, error: st.message, guide: st.guide, installed: false, provider } };
  }
  if (st.runnable === false) {
    return { status: 409, body: { ok: false, error: st.message || `${label}를 실행하지 못했어요.`, guide: st.guide, installed: true, provider } };
  }
  const check = codexlib.resolveWorkdir(b.folder, {
    env: process.env,
    platform: process.platform,
    home: process.env.LARATALK_CODEX_HOME || codexlib.userHome(),
  });
  if (!check.ok) return { status: 400, body: { ok: false, error: check.error } };
  const prompt = String(b.prompt == null ? '' : b.prompt).trim();
  if (!prompt) return { status: 400, body: { ok: false, error: `${label}에게 시킬 일을 적어 주세요.` } };
  if (prompt.length > codexlib.MAX_PROMPT_CHARS) {
    return { status: 400, body: { ok: false, error: `지시가 너무 깁니다 (${codexlib.MAX_PROMPT_CHARS.toLocaleString('ko-KR')}자까지)` } };
  }
  const sandbox = codexlib.sandboxMode(b.mode);
  const mode = sandbox === 'read-only' ? 'read' : 'edit';

  const job = {
    id: 'cx_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
    state: 'running',
    provider,
    folder: check.dir,
    is_git: check.isGit,
    mode,
    prompt,
    started_at: new Date().toISOString(),
    startedMs: Date.now(),
    ended_at: '',
    elapsed_ms: 0,
    exit_code: null,
    final: '',
    summary: '',
    error: '',
    lines: [],
    pending: [],
    events: [],
    seq: 0,
    json: st.exec ? !!st.exec.json : false,
    textOut: '',
    flushTimer: 0,
    timer: 0,
    truncated: false,
    usage: null,
    stopped_by_user: false,
  };
  slot.job = job;
  cxPushRecent(check.dir);
  cxPushLine(job, 'note', `작업 도우미: ${label}`);
  cxPushLine(job, 'note', `작업 폴더: ${check.dir}`);
  cxPushLine(job, 'note', mode === 'read' ? '범위: 읽기만 — 파일을 고치지 않습니다.' : '범위: 이 폴더 안의 파일 수정을 허용합니다.');
  cxProgress(job);

  const args =
    provider === 'gemini'
      ? geminilib.buildExecArgs({ prompt, mode, features: st.exec || {} })
      : codexlib.buildExecArgs({ workdir: check.dir, features: st.exec || {}, sandbox });
  const spec = codexlib.spawnSpec({ path: st.path, kind: st.kind }, args, { platform: process.platform, env: process.env });
  const runEnv = provider === 'gemini' ? { ...process.env, GEMINI_SANDBOX: process.env.GEMINI_SANDBOX ?? 'false' } : process.env;
  store.log(provider === 'gemini' ? '제미나이 실행' : '코덱스 실행', job.id, spec.kind, check.dir);

  let child;
  try {
    child = spawn(spec.file, spec.args, {
      cwd: provider === 'gemini' ? check.dir : HERE,
      env: runEnv,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: !!spec.shell,
      detached: process.platform !== 'win32',
    });
  } catch (e) {
    cxFail(job, `${label}를 띄우지 못했습니다: ` + (e && e.message ? e.message : String(e)));
    return { status: 502, body: { ok: false, error: job.error, job: cxJobMeta(job), jobs: cxJobsMeta() } };
  }
  slot.child = child;
  store.log(provider === 'gemini' ? '제미나이 프로세스' : '코덱스 프로세스', job.id, `pid=${child.pid}`, `stdin=${!!child.stdin}`);

  // 코덱스는 지시를 stdin 으로 넣고 닫는다(명령줄 인용 문제·셸 해석을 피한다).
  // 제미나이는 -p 인자로 지시를 넘기므로 stdin 만 닫는다.
  try {
    child.stdin.on('error', (e) => store.log('작업 stdin 오류', job.id, e && e.message ? e.message : String(e)));
    if (provider === 'gemini') {
      child.stdin.end();
    } else {
      child.stdin.write(prompt + '\n');
      child.stdin.end();
    }
  } catch (e) {
    store.log('작업 stdin 실패', job.id, e && e.message ? e.message : String(e));
  }

  let buf = '';
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      cxOnStdoutLine(job, line);
    }
    if (buf.length > 200000) {
      cxOnStdoutLine(job, buf);
      buf = '';
    }
  });
  let errBuf = '';
  child.stderr?.on('data', (d) => {
    errBuf += d;
    let i;
    while ((i = errBuf.indexOf('\n')) >= 0) {
      const line = errBuf.slice(0, i);
      errBuf = errBuf.slice(i + 1);
      if (line.trim()) cxPushLine(job, 'out', line);
    }
    if (errBuf.length > 100000) errBuf = '';
  });

  child.on('error', (e) => {
    clearTimeout(job.timer);
    cxFail(job, `${label} 실행 오류: ` + (e && e.message ? e.message : String(e)));
  });

  child.on('close', (code) => {
    clearTimeout(job.timer);
    if (buf.trim()) cxOnStdoutLine(job, buf);
    if (errBuf.trim()) cxPushLine(job, 'out', errBuf);
    buf = '';
    errBuf = '';
    job.exit_code = code;
    job.ended_at = new Date().toISOString();
    job.elapsed_ms = Date.now() - job.startedMs;
    job.final = job.json ? codexlib.lastAgentMessage(job.events) : job.textOut.trim();
    if (job.state === 'running') job.state = code === 0 ? 'done' : 'failed';
    if (job.state === 'failed' && !job.error) {
      job.error = `${label}가 오류로 끝났어요 (종료 코드 ${code == null ? '없음' : code}).`;
      cxPushLine(job, 'err', job.error);
    } else if (job.state === 'done') {
      cxPushLine(job, 'note', `끝났습니다 — ${codexlib.humanDuration(job.elapsed_ms)} 걸렸어요.`);
    }
    job.summary = cxSummary(job);
    cxFlush(job);
    cxProgress(job);
    if (slot.child === child) slot.child = null;
    store.log(provider === 'gemini' ? '제미나이 끝' : '코덱스 끝', job.id, job.state, `${codexlib.humanDuration(job.elapsed_ms)}`);
  });

  const limit = Number(process.env.LARATALK_CODEX_TIMEOUT_MS) || codexlib.DEFAULT_TIMEOUT_MS;
  job.timer = setTimeout(() => {
    if (job.state !== 'running') return;
    job.error = `시간이 너무 오래 걸려 스스로 멈췄어요 (${codexlib.humanDuration(limit)}).`;
    cxPushLine(job, 'err', job.error);
    job.state = 'failed';
    job.ended_at = new Date().toISOString();
    job.elapsed_ms = Date.now() - job.startedMs;
    codexlib.killTree(child, { platform: process.platform, env: process.env });
  }, Math.max(10000, limit));
  if (job.timer.unref) job.timer.unref();

  return { status: 200, body: { ok: true, job: cxJobMeta(job), jobs: cxJobsMeta(), guide: st.guide || [] } };
}

/** 실행 중인 슬롯을 멈춘다 — provider 를 주면 그 도우미만, 없으면 실행 중인 슬롯 모두. */
function cxStop(body) {
  const b = body && typeof body === 'object' ? body : {};
  let targets = [];
  if (b.id) {
    targets = ['codex', 'gemini'].filter((p) => cxSlot(p).job && cxSlot(p).job.id === String(b.id));
  } else if (b.provider != null) {
    targets = [cxProvider(b.provider)];
  } else {
    targets = ['codex', 'gemini'];
  }
  let stoppedAny = false;
  let firstStopped = null;
  for (const pid of targets) {
    const slot = cxSlot(pid);
    const job = slot.job;
    if (!job || job.state !== 'running' || !slot.child) continue;
    job.state = 'stopped';
    job.stopped_by_user = true;
    job.error = '중지했습니다.';
    cxPushLine(job, 'note', '■ 중지했습니다.');
    codexlib.killTree(slot.child, { platform: process.platform, env: process.env });
    cxProgress(job);
    store.log(providerLabelOfJob(job) + ' 중지', job.id);
    if (!firstStopped) firstStopped = job;
    stoppedAny = true;
  }
  const focus = firstStopped || (b.provider != null ? cxSlot(cxProvider(b.provider)).job : cxLatestJob());
  return { ok: true, stopped: stoppedAny, job: cxJobMeta(focus), jobs: cxJobsMeta() };
}

// ── 화면(브라우저)으로 보내는 이벤트 ─────────────────────────────────────────

function writeEvent(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

function broadcast(event, data) {
  const payload = data === undefined ? {} : data;
  for (const res of [...clients]) {
    if (!writeEvent(res, event, payload)) {
      try {
        res.end();
      } catch {}
      clients.delete(res);
    }
  }
}

function snapshot() {
  return {
    app: 'raratalk-pc',
    version: VERSION,
    port: app.port,
    phase: app.phase,
    message: app.message,
    error: app.error,
    stream: app.streamState,
    room: app.roomId ? { id: app.roomId, title: app.roomTitle } : null,
    character: { name: app.characterName, avatar_url: app.avatarUrl },
    me: app.me,
    last_seq: app.lastSeq,
    has_session: !!app.session,
    auth_waiting: !!app.pendingAuth,
  };
}

function setPhase(phase, extra = {}) {
  app.phase = phase;
  if ('message' in extra) app.message = extra.message || '';
  if ('error' in extra) app.error = extra.error || '';
  broadcast('state', snapshot());
}

// ── 피클 연결 ────────────────────────────────────────────────────────────────

function makeApi(session) {
  return new PickleApi({
    loginSessionToken: session.login_session_token,
    accessToken: session.login_session_jwt || '',
    deviceId: session.device_id || undefined,
    log: (...a) => store.log('[pickle]', ...a),
    onRotate: (r) => {
      saveSession({ login_session_token: r.login_session_token, login_session_jwt: r.login_session_jwt, expires_at: r.expires_at });
    },
  });
}

async function loadProfile() {
  if (!app.api) return;
  try {
    const ch = await app.api.getCharacter();
    if (ch && ch.name) app.characterName = ch.name;
    if (ch && ch.avatar_url) app.avatarUrl = ch.avatar_url;
  } catch {}
  try {
    const pf = await app.api.getProfile();
    if (pf) app.me = { display_name: pf.display_name || '', handle: pf.handle || '' };
  } catch {}
}

function pickRoom(sync) {
  const rooms = (sync && Array.isArray(sync.rooms) && sync.rooms) || [];
  const mine = rooms.find((r) => r && r.kind === 'character');
  const chosen = mine || rooms.find((r) => r && r.room_id === app.session?.room_id) || rooms[0];
  if (!chosen) return null;
  app.roomId = chosen.room_id;
  app.roomTitle = chosen.title || app.characterName || '라라';
  app.lastSeq = Number(chosen.last_seq) || 0;
  if (chosen.title) app.roomTitle = chosen.title;
  saveSession({ room_id: chosen.room_id, room_title: chosen.title || '', user_id: app.session?.user_id || '' });
  return chosen;
}

async function connect({ initial = false } = {}) {
  const session = app.session;
  if (!session || !session.login_session_token) {
    setPhase('signed_out', { message: '카카오로 피클을 연결해 주세요.' });
    return false;
  }
  setPhase('connecting', { message: '피클에 연결하는 중…' });
  app.api = makeApi(session);
  try {
    if (initial) {
      // 시작할 때 한 번 갱신해서 세션(7일)을 확실히 살려 둔다.
      await app.api.refresh();
    } else {
      await app.api.ensureAccess();
    }
    const sync = await app.api.sync();
    const room = pickRoom(sync);
    if (!room) throw new Error('내 피클 방을 찾지 못했습니다');
    await loadProfile();
    setPhase('connected', { message: '' });
    startEvents();
    store.log('피클 연결됨', `방 ${app.roomId}`);
    return true;
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    if (e instanceof PickleError && e.signedOut) {
      clearSession();
      stopEvents();
      app.api = null;
      setPhase('signed_out', { message: '', error: '로그인 세션이 끝났어요. 카카오로 다시 연결해 주세요.' });
      store.log('세션 만료 — 다시 로그인 필요');
      return false;
    }
    setPhase('error', { error: err.message || '피클에 연결하지 못했습니다', message: '' });
    store.log('연결 실패', err.message || String(e));
    return false;
  }
}

// ── 이벤트 스트림(폴링 대신 SSE 상시 연결) ───────────────────────────────────

function stopEvents() {
  if (streamAbort) {
    try {
      streamAbort.abort();
    } catch {}
    streamAbort = null;
  }
  streamPromise = null;
  app.streamState = 'off';
}

function startEvents() {
  if (streamAbort || !app.api) return;
  streamAbort = new AbortController();
  app.streamState = 'connecting';
  streamPromise = pump(streamAbort.signal).catch(() => {});
}

function handleFrame(frame) {
  if (!frame || !frame.event) return;
  const raw = frame.data || '';
  if (!raw) return;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return;
  }
  const name = frame.event;
  if (name === 'chat') {
    const seq = Number(data.seq) || 0;
    if (seq > app.lastSeq) app.lastSeq = seq;
    broadcast('chat', data);
    return;
  }
  if (name === 'room') {
    const roomId = data.room_id;
    const last = Number(data.last_seq) || 0;
    if (!roomId || roomId === app.roomId) {
      if (last > app.lastSeq) app.lastSeq = last;
    }
    broadcast('room', data);
    return;
  }
  if (name === 'sync') {
    broadcast('sync', data);
    return;
  }
  if (name === 'usage' || name === 'status') {
    broadcast('meta', { name, data });
  }
}

async function catchUp() {
  if (!app.api || !app.roomId) return;
  try {
    const delta = await app.api.historyDelta(app.roomId, app.lastSeq, 200);
    const items = Array.isArray(delta.items) ? delta.items : [];
    if (items.length) {
      const maxSeq = items.reduce((m, it) => Math.max(m, Number(it.seq) || 0), 0);
      if (maxSeq > app.lastSeq) app.lastSeq = maxSeq;
      broadcast('items', { items, reactions: delta.reactions || [], card_states: delta.card_states || [] });
      store.log('놓친 메시지 보충', `${items.length}건`);
    }
    if (Number(delta.head_seq) > app.lastSeq) app.lastSeq = Number(delta.head_seq);
  } catch (e) {
    if (e instanceof PickleError && e.signedOut) throw e;
  }
}

async function pump(signal) {
  let wait = 1500;
  let first = true;
  while (!signal.aborted) {
    // 끊긴 동안 생긴 메시지를 먼저 채운다(연결 직후의 빈틈은 스트림이 바로 이어 준다).
    if (!first) {
      try {
        await catchUp();
      } catch (e) {
        if (e instanceof PickleError && e.signedOut) {
          clearSession();
          app.api = null;
          app.streamState = 'off';
          setPhase('signed_out', { error: '로그인 세션이 끝났어요. 카카오로 다시 연결해 주세요.' });
          return;
        }
      }
    }
    first = false;
    try {
      app.streamState = 'open';
      broadcast('state', snapshot());
      for await (const frame of app.api.events({ signal })) {
        wait = 1500;
        handleFrame(frame);
      }
      // 서버가 스트림을 닫았다: 스스로 다시 연결한다
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      if (signal.aborted) break;
      if (e instanceof PickleError && e.signedOut) {
        clearSession();
        app.api = null;
        app.streamState = 'off';
        setPhase('signed_out', { error: '로그인 세션이 끝났어요. 카카오로 다시 연결해 주세요.' });
        return;
      }
      store.log('이벤트 스트림 끊김', err.message || String(e));
    }
    if (signal.aborted) break;
    app.streamState = 'reconnecting';
    broadcast('state', snapshot());
    await new Promise((r) => setTimeout(r, wait));
    wait = Math.min(wait * 2, 30000);
  }
  app.streamState = 'off';
}

// ── 카카오 로그인 ────────────────────────────────────────────────────────────

async function beginKakao() {
  if (app.pendingAuth) {
    return { ok: true, url: app.pendingAuth.url };
  }
  const { url, verifier } = kakao.buildAuthorize();
  const pending = { verifier, url, startedAt: Date.now(), timer: null };
  app.pendingAuth = pending;
  pending.timer = setTimeout(() => {
    if (app.pendingAuth === pending) {
      app.pendingAuth = null;
      restoreScheme();
      setPhase('signed_out', { message: '', error: '카카오 로그인 시간이 지났어요. 다시 시도해 주세요.' });
    }
  }, AUTH_WAIT_MS);
  if (pending.timer.unref) pending.timer.unref();

  try {
    app.scheme = await kakao.registerScheme({
      nodeExe: process.execPath,
      callbackScript: path.join(HERE, 'callback.mjs'),
      port: app.port,
    });
  } catch (e) {
    app.scheme = null;
    store.log('URL 스킴 등록 실패', e && e.message ? e.message : String(e));
  }
  kakao.openBrowser(url);
  setPhase(app.phase === 'connected' ? 'connected' : 'signed_out', {
    message: '브라우저에서 카카오 로그인을 마쳐 주세요.',
    error: '',
  });
  return { ok: true, url, scheme: !!(app.scheme && app.scheme.supported) };
}

function restoreScheme() {
  const info = app.scheme;
  app.scheme = null;
  if (info) kakao.restoreScheme(info).catch(() => {});
}

async function finishKakao(rawInput) {
  const pending = app.pendingAuth;
  if (!pending) throw new Error('카카오 로그인을 먼저 시작해 주세요.');
  let code;
  try {
    code = kakao.parseCode(rawInput);
  } catch (e) {
    throw new Error(e && e.message ? e.message : '받은 값이 올바르지 않습니다');
  }
  clearTimeout(pending.timer);
  app.pendingAuth = null;
  setPhase('connecting', { message: '카카오 로그인을 확인하는 중…' });
  const idToken = await kakao.exchangeCode(code, pending.verifier);
  const api = new PickleApi({ log: (...a) => store.log('[pickle]', ...a) });
  const res = await api.loginWithKakao(idToken);
  if (res && res.status === 'phone_verification_required') {
    setPhase('signed_out', {
      message: '',
      error: '이 카카오 계정은 아직 피클 계정과 연결돼 있지 않습니다. 피클 앱에서 쓰는 계정으로 로그인한 뒤(전화번호 인증) 다시 시도해 주세요.',
    });
    restoreScheme();
    return;
  }
  if (!res || !res.login_session_jwt || !res.login_session_token) {
    setPhase('signed_out', { message: '', error: '피클이 로그인 세션을 주지 않았습니다. 잠시 뒤 다시 시도해 주세요.' });
    restoreScheme();
    return;
  }
  saveSession({
    login_session_token: res.login_session_token,
    login_session_jwt: res.login_session_jwt,
    expires_at: res.expires_at || '',
    user_id: res.user_id || '',
    device_id: randomUUID().toUpperCase(),
  });
  restoreScheme();
  store.log('카카오 로그인 성공');
  stopEvents();
  await connect({ initial: false });
}

// ── HTTP ────────────────────────────────────────────────────────────────────

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        // 응답을 돌려줄 수 있도록 끊지 않고 버리기만 한다.
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) {
        const e = new Error('요청이 너무 큽니다');
        e.code = 'too_large';
        reject(e);
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

/** 파일 본문(이진) 읽기 — 첨부 업로드용. */
function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) {
        const e = new Error('파일이 너무 큽니다');
        e.code = 'too_large';
        reject(e);
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const text = await readBody(req);
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('요청 형식이 올바르지 않습니다');
  }
}

function hostOk(req) {
  const host = String(req.headers.host || '');
  const m = /^(127\.0\.0\.1|localhost)(:(\d+))?$/.exec(host);
  if (!m) return false;
  if (m[3] && Number(m[3]) !== app.port) return false;
  return true;
}

function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // 같은 창에서 보낸 요청·스킴 콜백은 Origin 이 없다
  const expected = [`http://127.0.0.1:${app.port}`, `http://localhost:${app.port}`];
  return expected.includes(String(origin));
}

function requiresHeader(req) {
  return ['x-raratalk', 'x-laratalk'].some((name) => String(req.headers[name] || '') === '1');
}

function sendFile(res, file, mime) {
  return fs.promises.readFile(file).then(
    (data) => {
      res.writeHead(200, {
        'content-type': mime || 'application/octet-stream',
        'cache-control': 'no-cache',
        'content-length': data.length,
      });
      res.end(data);
    },
    () => sendJson(res, 404, { error: 'not found' }),
  );
}

/** assets\ 안의 파일을 보낸다. 없거나 폴더 밖이면 Promise<false> — 부르는 쪽이 화면 폴더로 넘어간다. */
function serveFromAssets(res, rel, mime) {
  const file = path.normalize(path.join(ASSETS_DIR, rel));
  if (file !== ASSETS_DIR && !file.startsWith(ASSETS_DIR + path.sep)) return Promise.resolve(false);
  if (!fs.existsSync(file)) return Promise.resolve(false);
  return sendFile(res, file, mime).then(() => true);
}

async function serveStatic(req, res, pathname) {
  // ① 아이콘: /favicon.ico · /icon.png · /icon-192.png · /icon-512.png · /apple-touch-icon.png
  const alias = ICON_ALIASES.get(pathname);
  if (alias) {
    if (await serveFromAssets(res, alias, MIME[path.extname(alias).toLowerCase()])) return;
  }
  // ② assets\ 안의 파일을 그대로 부르는 경우(/assets/laratalk.ico 등)
  if (pathname.startsWith('/assets/')) {
    const rel = pathname.slice('/assets/'.length);
    if (rel && !rel.includes('..') && (await serveFromAssets(res, rel, MIME[path.extname(rel).toLowerCase()]))) return;
  }
  // ③ 화면(public\)
  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 403, { error: 'forbidden' });
  const ext = path.extname(file).toLowerCase();
  return sendFile(res, file, MIME[ext]);
}

async function handleApi(req, res, urlObj) {
  const p = urlObj.pathname;
  const method = req.method || 'GET';

  if (p === '/api/local/command-settings' && method === 'GET') {
    return sendJson(res, 200, { ok: true, settings: commandCenter.sanitizeSettings(store.readJson(path.join(paths.home, 'command-settings.json')) || {}) });
  }
  if (p === '/api/local/command-settings' && method === 'PUT') {
    if (!requiresHeader(req)) return sendJson(res, 403, { error: 'forbidden' });
    const file = path.join(paths.home, 'command-settings.json');
    const patch = await readJsonBody(req);
    if (patch && patch.calendar && typeof patch.calendar === 'object') {
      for (const [key, label] of [['primary', '기본 캘린더'], ['customer', '성빈 고객관리']]) {
        const value = String(patch.calendar[key] ?? '').trim();
        if (value && !calendar.isIcsUrl(value)) {
          return sendJson(res, 400, { ok: false, error: `${label} 주소는 Google Calendar 비공개 iCal 주소(https://calendar.google.com/.../basic.ics)를 넣어 주세요.` });
        }
      }
    }
    const settings = commandCenter.mergeSettings(store.readJson(file) || {}, patch);
    try {
      for (const tool of settings.tools) if (tool.target) commandCenter.toolTarget(tool.target);
    } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
    store.writeJson(file, settings);
    calendarCache.at = 0; // 캘린더 주소가 바뀌면 다음 요청에서 새로 읽는다
    broadcast('command-settings', settings);
    return sendJson(res, 200, { ok: true, settings });
  }
  // 조회 월과 앞뒤 한 달 전체(KST). month=YYYY-MM 생략 시 현재 달.
  //   GET /api/calendar            (60초 캐시)
  //   GET /api/calendar?refresh=1  (바로 다시 읽기)
  if (p === '/api/calendar' && method === 'GET') {
    const now = new Date();
    const month = urlObj.searchParams.get('month') ?? undefined;
    let window;
    try { window = calendar.calendarWindow(now, month); }
    catch { return sendJson(res, 400, { ok: false, error: 'month는 YYYY-MM 형식이어야 합니다.' }); }
    const settings = commandCenter.sanitizeSettings(store.readJson(path.join(paths.home, 'command-settings.json')) || {});
    const cal = settings.calendar || { primary: '', customer: '' };
    const key = `${cal.primary}|${cal.customer}|${window.month}|${window.today}`;
    const force = urlObj.searchParams.get('refresh') === '1';
    if (force || !calendarCache.feed || calendarCache.key !== key || Date.now() - calendarCache.at > 60000) {
      const feed = await calendar.fetchCalendar(cal, { now, month: window.month });
      calendarCache = { key, at: Date.now(), feed };
    }
    return sendJson(res, 200, calendarCache.feed);
  }
  if (p === '/api/local/tools/open' && method === 'POST') {
    if (!requiresHeader(req)) return sendJson(res, 403, { error: 'forbidden' });
    const body = await readJsonBody(req);
    const settings = commandCenter.sanitizeSettings(store.readJson(path.join(paths.home, 'command-settings.json')) || {});
    const tool = settings.tools.find(t => t.id === body.id);
    try {
      if (!tool?.target) throw new Error('먼저 도구의 실행 위치를 지정해 주세요.');
      const target = commandCenter.toolTarget(tool.target);
      if (target.kind === 'url') return sendJson(res, 200, { ok: true, url: target.value });
      if (process.platform !== 'win32' || !fs.existsSync(target.value) || !fs.statSync(target.value).isFile()) throw new Error('이 PC에서 실행 파일을 찾지 못했습니다. 도구 설정을 확인해 주세요.');
      await new Promise((resolve, reject) => {
        const child = spawn(target.value, [], { cwd: path.dirname(target.value), detached: true, stdio: 'ignore', windowsHide: true });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
      });
      return sendJson(res, 200, { ok: true });
    } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
  }

  if (p === '/api/health') {
    return sendJson(res, 200, { app: 'raratalk-pc', version: VERSION, port: app.port, pid: process.pid, instance, phase: app.phase });
  }

  // 스킴이 넘겨준 콜백은 브라우저 화면이 아니라 다른 프로세스에서 온다
  if (p === '/api/auth/callback' && method === 'POST') {
    const raw = await readBody(req);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><meta charset="utf-8"><title>RaraTalk PC · 라라톡 PC</title>' +
        '<body style="font-family:sans-serif;padding:40px;line-height:1.7">' +
        '<h2>카카오 로그인을 받았습니다</h2><p>라라톡 PC 창으로 돌아가세요. 이 창은 닫으셔도 됩니다.</p></body>',
    );
    finishKakao(raw).catch((e) => {
      store.log('카카오 로그인 실패', e && e.message ? e.message : String(e));
      setPhase('signed_out', { error: e && e.message ? e.message : '카카오 로그인에 실패했습니다' });
      restoreScheme();
    });
    return;
  }

  if (p === '/api/auth/status' && method === 'GET') {
    return sendJson(res, 200, snapshot());
  }

  if (p === '/api/local/state' && method === 'GET') {
    return sendJson(res, 200, snapshot());
  }

  if (method !== 'GET' && !requiresHeader(req)) {
    return sendJson(res, 403, { error: 'forbidden' });
  }

  if (p === '/api/local/update-and-reload' && method === 'POST') {
    if (updateInProgress) return sendJson(res, 409, { error: '업데이트를 진행 중이에요. 잠시 기다려 주세요.' });
    if (cx.slots.codex.child || cx.slots.gemini.child || app.pendingAuth || activeMutations > 1) return sendJson(res, 409, { error: '진행 중인 작업이나 로그인을 마친 뒤 업데이트해 주세요.' });
    updateInProgress = true;
    let restarting = false;
    try {
      const result = await runUpdate({ root: HERE, home: paths.home, quiet: true, force: true, restart: false });
      if (!['updated', 'current'].includes(result.status)) {
        const error = result.status === 'offline' ? 'GitHub에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.'
          : result.status === 'rate_limited' ? 'GitHub 확인 횟수를 초과했어요. 잠시 뒤 다시 시도해 주세요.'
          : '업데이트를 적용하지 못했어요. 다시 시도해 주세요.';
        return sendJson(res, 502, { ...result, error });
      }
      restartPending ||= !!result.restartRequired;
      if (restartPending) {
        const supervisor = await prepareServerRestart({ root: HERE, home: paths.home, port: app.port });
        restarting = true;
        res.once('finish', () => {
          supervisor.start();
          shutdown(0);
        });
        res.once('close', () => {
          if (!res.writableFinished) { supervisor.cancel(); updateInProgress = false; }
        });
      }
      return sendJson(res, 200, { ...result, restart: restarting, previousInstance: instance });
    } finally {
      if (!restarting) updateInProgress = false;
    }
  }

  if (updateInProgress && method !== 'GET') return sendJson(res, 409, { error: '업데이트를 진행 중이에요. 잠시 기다려 주세요.' });

  if (p === '/api/local/events' && method === 'GET') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    if (res.flushHeaders) res.flushHeaders();
    clients.add(res);
    writeEvent(res, 'hello', snapshot());
    const beat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {}
    }, 20000);
    const done = () => {
      clearInterval(beat);
      clients.delete(res);
    };
    req.on('close', done);
    res.on('close', done);
    return;
  }

  if (p === '/api/local/history' && method === 'GET') {
    if (!app.api || app.phase !== 'connected') return sendJson(res, 409, { error: 'not_connected' });
    const limit = Math.min(Math.max(Number(urlObj.searchParams.get('limit')) || 200, 20), 200);
    try {
      const win = await app.api.historyWindow(app.roomId);
      let messages = Array.isArray(win.messages) ? win.messages : [];
      if (messages.length > limit) messages = messages.slice(-limit);
      const head = Number(win.head_seq) || app.lastSeq;
      if (head > app.lastSeq) app.lastSeq = head;
      return sendJson(res, 200, {
        messages,
        reactions: win.reactions || [],
        card_states: win.card_states || [],
        last_seq: app.lastSeq,
        read_seq: Number(win.read_seq) || 0,
        room: { id: app.roomId, title: app.roomTitle },
      });
    } catch (e) {
      if (e instanceof PickleError && e.signedOut) {
        clearSession();
        stopEvents();
        setPhase('signed_out', { error: '로그인 세션이 끝났어요. 카카오로 다시 연결해 주세요.' });
        return sendJson(res, 401, { error: 'signed_out' });
      }
      return sendJson(res, 502, { error: e && e.message ? e.message : '기록을 읽지 못했습니다' });
    }
  }

  if (p === '/api/local/send' && method === 'POST') {
    if (!app.api || app.phase !== 'connected') return sendJson(res, 409, { error: 'not_connected' });
    const body = await readJsonBody(req);
    const text = String(body.text == null ? '' : body.text).replace(/\s+$/, '');
    // 사진·파일만 있는 메시지도 보낼 수 있다(피클 앱과 같다).
    const rawAtts = Array.isArray(body.attachments) ? body.attachments : [];
    if (rawAtts.length > MAX_ATTACHMENTS) return sendJson(res, 400, { error: `한 번에 ${MAX_ATTACHMENTS}개까지 보낼 수 있습니다` });
    const refs = [];
    const uploadIds = [];
    for (const a of rawAtts) {
      const ref = typeof a === 'string' ? a : a && a.ref != null ? String(a.ref) : '';
      const uid = typeof a === 'object' && a ? a.upload_id : '';
      if (!ref || !/^attachments\/[^\u0000-\u001f]{1,400}$/.test(ref) || ref.includes('..') || ref.includes('\\')) {
        return sendJson(res, 400, { error: '첨부 경로가 올바르지 않습니다' });
      }
      refs.push(ref);
      if (uid) uploadIds.push(String(uid).slice(0, 64));
    }
    if (!text.trim() && !refs.length) return sendJson(res, 400, { error: '보낼 내용이 없습니다' });
    if (text.length > 8000) return sendJson(res, 400, { error: '글이 너무 깁니다 (8,000자까지)' });
    const clientMsgId = body.client_msg_id ? String(body.client_msg_id) : randomUUID();
    try {
      // 피클 앱과 같은 순서: 보내기 직전에 입력창 대기를 풀고, 첨부 경로를 메시지에 실어 보낸다.
      for (const uid of uploadIds) {
        try {
          await app.api.releasePendingAttachment(uid);
        } catch (e) {
          store.log('첨부 대기 해제 실패', uid, e && e.message ? e.message : String(e));
        }
      }
      const out = await app.api.sendText(app.roomId, text, clientMsgId, refs);
      return sendJson(res, 200, {
        ok: true,
        client_msg_id: clientMsgId,
        responder: out && out.responder ? out.responder : '',
        attachments: refs,
      });
    } catch (e) {
      if (e instanceof PickleError && e.signedOut) {
        setPhase('signed_out', { error: '로그인 세션이 끝났어요. 카카오로 다시 연결해 주세요.' });
        return sendJson(res, 401, { error: 'signed_out' });
      }
      return sendJson(res, 502, { error: e && e.message ? e.message : '보내지 못했습니다' });
    }
  }

  // ── 첨부 올리기 ───────────────────────────────────────────────────────────
  if (p === '/api/local/upload' && method === 'POST') {
    if (!app.api || app.phase !== 'connected') return sendJson(res, 409, { error: 'not_connected' });
    const rawName = String(urlObj.searchParams.get('filename') || 'file').trim();
    // 경로 구분자·제어문자를 걷어낸다(피클 서버가 파일 이름으로 경로를 만든다).
    const name = rawName.replace(/[\\/\r\n\t\u0000-\u001f]/g, '_').slice(0, 120) || 'file';
    const mime = attachmentMime(name);
    if (!mime) {
      return sendJson(res, 415, {
        error: '사진(JPG·PNG·HEIC·GIF·WEBP)·문서(PDF·TXT·MD·CSV·Word·Excel·PowerPoint)·압축(ZIP)·코드(JS·MJS·TS·PY·JSON·HTML·CSS·BAT·SH·LOG)만 보낼 수 있습니다',
      });
    }
    let buf;
    try {
      buf = await readRawBody(req, MAX_ATTACHMENT_BYTES);
    } catch (e) {
      if (e && e.code === 'too_large') {
        return sendJson(res, 413, { error: `파일 하나는 ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB까지 보낼 수 있습니다` });
      }
      return sendJson(res, 400, { error: '파일을 읽지 못했습니다' });
    }
    if (!buf.length) return sendJson(res, 400, { error: '빈 파일은 보낼 수 없습니다' });
    const uploadId = randomUUID();
    try {
      const up = await app.api.uploadAttachment(buf, { name, mime, uploadId });
      await app.api.registerPendingAttachment(up.ref, uploadId);
      store.log('첨부 올림', name, `${buf.length}B`, up.ref);
      return sendJson(res, 200, {
        ok: true,
        ref: up.ref,
        upload_id: uploadId,
        name,
        size: buf.length,
        mime,
        kind: mime.startsWith('image/') ? 'image' : 'file',
      });
    } catch (e) {
      if (e instanceof PickleError && e.signedOut) {
        setPhase('signed_out', { error: '로그인 세션이 끝났어요. 카카오로 다시 연결해 주세요.' });
        return sendJson(res, 401, { error: 'signed_out' });
      }
      store.log('첨부 올리기 실패', name, e && e.message ? e.message : String(e));
      return sendJson(res, 502, { error: e && e.message ? e.message : '첨부를 올리지 못했습니다' });
    }
  }

  // 첨부를 빼면 서버의 대기 업로드도 놓아준다.
  if (p === '/api/local/upload/release' && method === 'POST') {
    const body = await readJsonBody(req);
    const uploadId = String(body.upload_id || '').slice(0, 64);
    if (!uploadId) return sendJson(res, 400, { error: 'upload_id 가 없습니다' });
    if (!app.api || app.phase !== 'connected') return sendJson(res, 200, { ok: true, released: false });
    try {
      await app.api.releasePendingAttachment(uploadId);
      return sendJson(res, 200, { ok: true, released: true });
    } catch (e) {
      store.log('첨부 취소 실패', uploadId, e && e.message ? e.message : String(e));
      return sendJson(res, 200, { ok: true, released: false });
    }
  }

  // ── 오늘 일정·리드 요약판 ─────────────────────────────────────────────────
  if (p === '/api/local/dashboard' && method === 'GET') {
    const doc = getDashboard();
    return sendJson(res, 200, { ok: true, dashboard: doc, summary: dashboard.dashboardSummary(doc) });
  }

  if (p === '/api/local/dashboard' && method === 'POST') {
    const body = await readJsonBody(req);
    const patch = body && typeof body.dashboard === 'object' && body.dashboard ? body.dashboard : body;
    const replace = !!(body && body.replace === true);
    const next = replace ? dashboard.sanitizeDashboard(patch) : dashboard.mergeDashboard(getDashboard(), patch || {});
    saveDashboard(next);
    store.log('요약판 갱신', `일정 ${next.events.length} · 할일 ${next.tasks.length} · 리드 ${next.leads.length}`);
    return sendJson(res, 200, { ok: true, dashboard: next, summary: dashboard.dashboardSummary(next) });
  }

  // ── 📁 작업 보관함 ───────────────────────────────────────────────────────
  if (p === '/api/archive' && method === 'GET') {
    return sendJson(res, 200, { ok: true, archive: getArchive() });
  }

  if (p === '/api/archive' && method === 'POST') {
    const body = await readJsonBody(req);
    const out = workArchive.addItem(getArchive(), body || {});
    if (!out.item) return sendJson(res, 400, { ok: false, error: out.error || '보관할 내용이 없습니다' });
    if (!out.duplicate) {
      saveArchive(out.archive);
      store.log('작업 보관', out.item.id, out.item.title);
    }
    return sendJson(res, 200, { ok: true, item: out.item, duplicate: !!out.duplicate, archive: out.archive });
  }

  if (p.startsWith('/api/archive/') && (method === 'PUT' || method === 'DELETE')) {
    let id = '';
    try {
      id = decodeURIComponent(p.slice('/api/archive/'.length));
    } catch {
      id = '';
    }
    if (!id || id.includes('/')) return sendJson(res, 400, { ok: false, error: 'id 가 올바르지 않습니다' });
    if (method === 'DELETE') {
      const out = workArchive.removeItem(getArchive(), id);
      if (!out.removed) return sendJson(res, 404, { ok: false, error: '보관함에 없는 작업입니다', archive: out.archive });
      saveArchive(out.archive);
      store.log('작업 보관함에서 지움', id);
      return sendJson(res, 200, { ok: true, removed: true, archive: out.archive });
    }
    const body = await readJsonBody(req);
    const out = workArchive.updateItem(getArchive(), id, body || {});
    if (!out.found) return sendJson(res, 404, { ok: false, error: '보관함에 없는 작업입니다', archive: out.archive });
    if (!out.item) return sendJson(res, 400, { ok: false, error: out.error || '고칠 수 없습니다', archive: out.archive });
    saveArchive(out.archive);
    store.log('작업 보관 고침', out.item.id, out.item.title);
    return sendJson(res, 200, { ok: true, item: out.item, archive: out.archive });
  }

  // ── 고객관리센터(customer.db) 읽기 전용 ─────────────────────────────────
  //   이 서버는 customer.db 를 절대 고치지 않는다. 읽어서 명단·문구만 돌려준다.
  //   GET /api/care/today?days=3   오늘부터 N일 안의 안부 계획 + 추천 고객 + 개인별 문구
  //   GET /api/customers/search?q= 이름·전화번호·차종 빠른 검색
  if (p === '/api/care/today' && method === 'GET') {
    const days = urlObj.searchParams.get('days');
    const includeBefore2017 = /^(1|true|yes)$/i.test(String(urlObj.searchParams.get('includeBefore2017') || ''));
    const out = await customerCare.today({ days: days == null ? 3 : Number(days), includeBefore2017, home: paths.home });
    return sendJson(res, 200, out);
  }

  if (p === '/api/customers/search' && method === 'GET') {
    const out = await customerCare.searchCustomers({ q: urlObj.searchParams.get('q') || '', home: paths.home });
    return sendJson(res, 200, out);
  }

  // ── PC 작업(코덱스) ─────────────────────────────────────────────────────
  if (p === '/api/codex/status' && method === 'GET') {
    try {
      const provider = cxProvider(urlObj.searchParams.get('provider'));
      const st = await cxStatus({ provider, refresh: urlObj.searchParams.get('refresh') === '1' });
      return sendJson(res, 200, { ok: true, ...st });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e && e.message ? e.message : '작업 도우미 상태를 확인하지 못했습니다' });
    }
  }

  if (p === '/api/codex/job' && method === 'GET') {
    const providerQ = urlObj.searchParams.get('provider');
    const idQ = urlObj.searchParams.get('id');
    let job = null;
    if (idQ) {
      job = ['codex', 'gemini'].map((pid) => cxSlot(pid).job).find((j) => j && j.id === idQ) || null;
    } else if (providerQ != null && providerQ !== '') {
      job = cxSlot(cxProvider(providerQ)).job;
    } else {
      job = cxLatestJob();
    }
    if (!job) return sendJson(res, 200, { ok: true, job: null, jobs: cxJobsMeta(), lines: [] });
    const since = Number(urlObj.searchParams.get('since')) || 0;
    const lines = job.lines.filter((l) => l.seq > since);
    return sendJson(res, 200, { ok: true, job: cxJobMeta(job), jobs: cxJobsMeta(), lines });
  }

  if (p === '/api/codex/run' && method === 'POST') {
    const body = await readJsonBody(req);
    const out = await cxStart(body);
    return sendJson(res, out.status, out.body);
  }

  if (p === '/api/codex/stop' && method === 'POST') {
    let body = {};
    try { body = await readJsonBody(req); } catch {}
    const out = cxStop(body);
    return sendJson(res, 200, out);
  }

  if (p === '/api/local/answer' && method === 'POST') {
    if (!app.api || app.phase !== 'connected') return sendJson(res, 409, { error: 'not_connected' });
    const body = await readJsonBody(req);
    const requestId = String(body.request_id || '');
    if (!requestId) return sendJson(res, 400, { error: 'request_id 가 없습니다' });
    const answer = {};
    if (body.action) answer.action = String(body.action);
    if (body.option_id != null) answer.option_id = String(body.option_id);
    if (body.value != null) answer.value = String(body.value);
    const attempts = [];
    const first = { ...answer };
    if (!first.action) first.action = 'answered';
    try {
      let out = await app.api.answerRequest(requestId, first);
      if ((!out || out.status !== 'ok') && first.action === 'answered') {
        // 서버가 action 이름을 다르게 받는 경우(select) 한 번만 다른 이름으로 시도한다
        out = await app.api.answerRequest(requestId, { ...answer, action: 'select' });
      }
      const ok = !!(out && out.status === 'ok');
      if (!ok) store.log('카드 답변 거부', requestId, JSON.stringify(out || {}).slice(0, 200));
      return sendJson(res, ok ? 200 : 502, { ok, result: out || null });
    } catch (e) {
      return sendJson(res, 502, { ok: false, error: e && e.message ? e.message : '답변을 보내지 못했습니다' });
    }
  }

  if (p === '/api/local/read' && method === 'POST') {
    const body = await readJsonBody(req);
    const seq = Number(body.seq) || 0;
    if (!app.api || !app.roomId || seq <= 0) return sendJson(res, 200, { ok: false });
    try {
      await app.api.markRead(app.roomId, seq);
      return sendJson(res, 200, { ok: true });
    } catch {
      return sendJson(res, 200, { ok: false });
    }
  }

  if (p === '/api/local/attachment' && method === 'GET') {
    if (!app.api) return sendJson(res, 409, { error: 'not_connected' });
    const attPath = String(urlObj.searchParams.get('path') || '');
    // 라라는 downloads/ · work/ · browser/ · sheets/ 에도 그림을 만든다 — 그 경로도 중계한다.
    // (폴더 밖 `..` · 절대경로 · http: 같은 스킴은 그대로 400. 규칙은 lara-paths.js 한 곳)
    const safeAtt = laraPaths.safePath(attPath);
    if (!safeAtt || safeAtt !== attPath) return sendJson(res, 400, { error: 'bad path' });
    try {
      const upstream = await app.api.attachment(safeAtt);
      const type = upstream.headers.get('content-type') || 'application/octet-stream';
      // 동영상은 통째로 메모리에 담지 않고 그대로 흘려보낸다.
      // (휴대폰으로 찍은 시승·출고 영상은 25MB 를 넘기 쉽고, 그때 아래 크기 제한에 걸리면 팝업에서 재생되지 않는다.)
      if (/^video\//i.test(type) || /\.(mp4|webm|mov|m4v)$/i.test(safeAtt)) {
        res.writeHead(200, { 'content-type': type, 'cache-control': 'private, max-age=3600' });
        if (method === 'HEAD' || !upstream.body) {
          res.end();
          return;
        }
        await pipeline(Readable.fromWeb(upstream.body), res).catch(() => {});
        return;
      }
      res.writeHead(200, {
        'content-type': type,
        'cache-control': 'private, max-age=3600',
      });
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length > 25 * 1024 * 1024) {
        res.destroy();
        return;
      }
      res.end(buf);
      return;
    } catch (e) {
      return sendJson(res, 502, { error: 'attachment_failed' });
    }
  }

  if (p === '/api/auth/kakao/start' && method === 'POST') {
    try {
      const out = await beginKakao();
      return sendJson(res, 200, out);
    } catch (e) {
      setPhase(app.phase, { error: e && e.message ? e.message : '카카오 로그인을 시작하지 못했습니다' });
      return sendJson(res, 500, { error: e && e.message ? e.message : 'failed' });
    }
  }

  if (p === '/api/auth/kakao/paste' && method === 'POST') {
    const body = await readJsonBody(req);
    const text = String(body.text || '');
    if (!text.trim()) return sendJson(res, 400, { error: '붙여넣은 값이 비어 있습니다' });
    try {
      await finishKakao(text);
      return sendJson(res, 200, snapshot());
    } catch (e) {
      setPhase('signed_out', { error: e && e.message ? e.message : '카카오 로그인에 실패했습니다' });
      return sendJson(res, 502, { error: e && e.message ? e.message : 'failed' });
    }
  }

  if (p === '/api/auth/logout' && method === 'POST') {
    clearSession();
    stopEvents();
    app.api = null;
    app.roomId = '';
    app.me = null;
    app.lastSeq = 0;
    setPhase('signed_out', { message: '카카오로 피클을 연결해 주세요.', error: '' });
    store.log('로그아웃');
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/local/reconnect' && method === 'POST') {
    stopEvents();
    const ok = await connect({ initial: true });
    return sendJson(res, 200, { ok, ...snapshot() });
  }

  if (p === '/api/local/shutdown' && method === 'POST') {
    sendJson(res, 200, { ok: true });
    setTimeout(() => shutdown(0), 120);
    return;
  }

  return sendJson(res, 404, { error: 'not found' });
}

async function onRequest(req, res) {
  const urlObj = new URL(req.url || '/', `http://${HOST}:${app.port}`);
  if (!hostOk(req)) {
    return sendJson(res, 403, { error: 'forbidden host' });
  }
  if (!originOk(req)) {
    return sendJson(res, 403, { error: 'forbidden origin' });
  }
  try {
    if (urlObj.pathname.startsWith('/api/')) {
      const mutation = req.method !== 'GET' && req.method !== 'HEAD';
      if (mutation) activeMutations++;
      try { return await handleApi(req, res, urlObj); }
      finally { if (mutation) activeMutations--; }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method' });
    return await serveStatic(req, res, urlObj.pathname);
  } catch (e) {
    if (!res.headersSent) sendJson(res, 500, { error: e && e.message ? e.message : 'server error' });
    else {
      try {
        res.end();
      } catch {}
    }
  }
}

// ── 시작 · 종료 ─────────────────────────────────────────────────────────────

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const s = http.createServer(onRequest);
    s.once('error', (e) => {
      if (e && e.code === 'EADDRINUSE') resolve(null);
      else reject(e);
    });
    s.listen(port, HOST, () => resolve(s));
  });
}

async function listenFirstFree() {
  if (process.env.LARATALK_EXACT_PORT === '1') {
    const s = await listenOn(PORT_START);
    if (!s) throw new Error('재시작할 서버 포트가 이미 사용 중입니다');
    return { server: s, port: s.address().port };
  }
  for (let i = 0; i < PORT_TRIES; i++) {
    const port = PORT_START + i;
    const s = await listenOn(port);
    if (s) return { server: s, port };
  }
  const s = await listenOn(0);
  return { server: s, port: s.address().port };
}

function writeRuntime() {
  store.writeJson(paths.runtime, {
    port: app.port,
    pid: process.pid,
    version: VERSION,
    started_at: new Date().toISOString(),
  });
}

function shutdown(code = 0) {
  stopEvents();
  restoreScheme();
  for (const pid of ['codex', 'gemini']) {
    const child = cx.slots[pid] && cx.slots[pid].child;
    if (!child) continue;
    try {
      codexlib.killTree(child, { platform: process.platform, env: process.env });
    } catch {}
  }
  try {
    if (server) {
      server.closeAllConnections?.();
      server.close();
    }
  } catch {}
  const rt = store.readJson(paths.runtime);
  if (rt && Number(rt.pid) === process.pid) store.removeFile(paths.runtime);
  setTimeout(() => process.exit(code), 60);
}

async function main() {
  store.ensureDir(paths.home);
  const picked = await listenFirstFree();
  server = picked.server;
  app.port = picked.port;
  writeRuntime();
  store.log(`라라톡 PC 시작 — http://${HOST}:${app.port} (Node ${process.version})`);
  const browserArg = process.argv.find(arg => /^--browser=(edge|chrome)$/.test(arg));
  if (browserArg) process.env.RARATALK_BROWSER = browserArg.split('=')[1];
  if (process.env.LARATALK_LAUNCHED !== '1' && process.env.LARATALK_NO_BROWSER !== '1' && (browserArg || process.env.RARATALK_BROWSER)) {
    const { openWindow } = await import('./launch.mjs');
    openWindow(app.port);
  }

  app.session = loadSession();
  if (app.session) {
    connect({ initial: true }).catch((e) => store.log('시작 연결 실패', e && e.message ? e.message : String(e)));
  } else {
    setPhase('signed_out', { message: '카카오로 피클을 연결해 주세요.' });
  }
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('uncaughtException', (e) => store.log('예상치 못한 오류', e && e.stack ? String(e.stack).slice(0, 500) : String(e)));
process.on('unhandledRejection', (e) => store.log('처리되지 않은 실패', e && e.stack ? String(e.stack).slice(0, 500) : String(e)));
process.on('exit', () => {
  const rt = store.readJson(paths.runtime);
  if (rt && Number(rt.pid) === process.pid) store.removeFile(paths.runtime);
});

export { app };

if (process.argv[2] !== '--import-only') {
  main().catch((e) => {
    store.log('서버 시작 실패', e && e.stack ? String(e.stack) : String(e));
    process.exit(1);
  });
}
