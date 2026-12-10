// PC 작업(코덱스) — 이 PC에 깔린 Codex CLI 를 찾아 안전하게 부르는 도구 모음
//
//   · 설치 확인: PATH(그리고 npm 전역 폴더)에서 codex 를 찾는다. where/which 없이 직접 찾으므로
//     서버가 explorer 에서 켜져 PATH 가 애매해도 흔한 자리는 다 본다.
//   · 실행: `codex exec --json ...` 을 띄우고, 프롬프트는 **명령줄이 아니라 stdin** 으로 넣는다.
//     한글·따옴표·`&` 가 섞여도 셸이 해석할 일이 없다(윈도우 .cmd 실행의 인용 문제를 피한다).
//   · 진행 로그: `--json` 이 내보내는 JSONL 한 줄을 화면에 보여 줄 줄로 바꾼다.
//     --json 이 없는 옛 버전이면 stderr 를 로그로, stdout 을 최종 답으로 쓴다.
//   · API 키를 새로 받지 않는다. 이미 `codex login` 으로 로그인해 둔 그 계정을 그대로 쓴다.
//
// 이 파일은 서버(server.mjs)와 단위 테스트(test/unit.test.mjs)가 같이 쓴다.
// 그래서 윈도우 경로 규칙은 process.platform 이 아니라 넘겨받은 platform 으로 계산한다
// (리눅스 검증 환경에서도 윈도우 동작을 그대로 시험할 수 있게).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

/** 한 번에 시킬 수 있는 지시 길이(글자). */
export const MAX_PROMPT_CHARS = 8000;
/** 한 번 실행의 최대 시간. 넘으면 스스로 멈춘다. */
export const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;
/** 화면에 남겨 두는 로그 줄 수(넘치면 오래된 줄부터 버린다). */
export const MAX_LINES = 1200;
/** 로그 한 줄의 최대 길이. */
export const MAX_LINE_CHARS = 4000;
/** 작업 폴더 경로 길이 제한. */
export const MAX_FOLDER_CHARS = 600;
/** 코덱스가 허용하는 샌드박스 값. */
export const SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access'];

const WIN_NAMES = ['codex.exe', 'codex.cmd', 'codex.bat'];
const POSIX_NAMES = ['codex'];

/** platform 에 맞는 path 규칙을 고른다(윈도우 시험을 리눅스에서도 하기 위해). */
export function plib(platform = process.platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

export function userHome(env = process.env, platform = process.platform) {
  if (platform === 'win32') return env.USERPROFILE || env.HOME || os.homedir();
  return env.HOME || env.USERPROFILE || os.homedir();
}

/* ── 설치 찾기 ─────────────────────────────────────────────────────────────── */

/**
 * codex 를 찾아볼 폴더와 파일 이름.
 * PATH 를 먼저, 그다음 npm·bun·volta 같은 흔한 전역 설치 자리를 본다.
 */
export function pathCandidates(env = process.env, platform = process.platform) {
  const p = plib(platform);
  const home = userHome(env, platform);
  const dirs = [];
  const seen = new Set();
  const push = (d) => {
    if (!d) return;
    let n = String(d).trim();
    if (!n) return;
    n = p.normalize(n);
    const key = platform === 'win32' ? n.toLowerCase() : n;
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(n);
  };
  for (const d of String(env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':')) push(d);
  if (platform === 'win32') {
    const appdata = env.APPDATA || p.join(home, 'AppData', 'Roaming');
    const local = env.LOCALAPPDATA || p.join(home, 'AppData', 'Local');
    push(p.join(appdata, 'npm')); // npm i -g  →  %APPDATA%\npm\codex.cmd
    push(p.join(local, 'npm'));
    push(p.join(local, 'Programs', 'codex'));
    push(p.join(home, '.local', 'bin'));
    push(p.join(home, '.bun', 'bin'));
    push(p.join(home, '.volta', 'bin'));
    push(p.join(home, 'scoop', 'shims'));
    push(p.join(home, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links'));
  } else {
    push(p.join(home, '.local', 'bin'));
    push(p.join(home, '.npm-global', 'bin'));
    push(p.join(home, '.bun', 'bin'));
    push(p.join(home, '.volta', 'bin'));
    push(p.join(home, '.asdf', 'shims'));
    push('/opt/homebrew/bin');
    push('/usr/local/bin');
    push('/usr/bin');
    push('/usr/local/lib/node_modules/.bin');
  }
  return { dirs, names: platform === 'win32' ? WIN_NAMES : POSIX_NAMES };
}

/** 실행 방식: exe 는 그대로, cmd/bat 는 cmd.exe 를 거친다. */
export function kindOf(file, platform = process.platform) {
  const ext = path.extname(String(file || '')).toLowerCase();
  if (platform === 'win32') {
    if (ext === '.exe') return 'exe';
    if (ext === '.cmd' || ext === '.bat') return 'cmd';
    if (ext === '.ps1') return 'ps1';
    return 'plain'; // npm 이 만드는 확장자 없는 셸 조각 — 윈도우에서는 그대로 실행할 수 없다
  }
  return 'bin';
}

function defaultIsFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * PATH·전역 설치 폴더에서 codex 를 찾는다.
 * @returns {{path: string, kind: string, searched: number}|null}
 */
export function findOnPath({ env = process.env, platform = process.platform, isFile = defaultIsFile } = {}) {
  const { dirs, names } = pathCandidates(env, platform);
  const hits = [];
  for (let i = 0; i < dirs.length; i++) {
    for (let j = 0; j < names.length; j++) {
      const file = plib(platform).join(dirs[i], names[j]);
      if (isFile(file)) hits.push({ path: file, dir: i, priority: j });
    }
  }
  if (!hits.length) return null;
  // .exe > .cmd > .bat, 그리고 PATH 앞쪽이 먼저.
  hits.sort((a, b) => a.priority - b.priority || a.dir - b.dir);
  const best = hits[0];
  return { path: best.path, kind: kindOf(best.path, platform), searched: dirs.length };
}

/**
 * npm 이 만든 codex.cmd 는 결국 node 로 codex.js 를 부른다.
 * 그 .js 를 찾을 수 있으면 셸을 거치지 않고 node 로 바로 띄운다(인용·중지가 훨씬 깔끔하다).
 */
export function shimTarget(cmdFile, { readFile = defaultReadFile, isFile = defaultIsFile, p = /^[A-Za-z]:[\\/]/.test(String(cmdFile)) ? path.win32 : path.posix } = {}) {
  const text = readFile(cmdFile);
  if (!text) return null;
  const dir = p.dirname(cmdFile);
  const found = [];
  const re = /"([^"\r\n]+\.(?:js|cjs|mjs))"/g;
  let m;
  while ((m = re.exec(text))) found.push(m[1]);
  for (const raw of found) {
    const cand = raw.replace(/%~?dp0%?/gi, dir);
    const abs = p.isAbsolute(cand) ? cand : p.resolve(dir, cand);
    if (isFile(abs)) return abs;
  }
  return null;
}

function defaultReadFile(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** 셸 없이 값을 cmd.exe 한 줄에 넣기 위한 인용(윈도우 전용). */
export function quoteCmdArg(value) {
  const s = String(value);
  if (!/[ \t"&|<>^()%!]/.test(s)) return s;
  return '"' + s.replace(/"/g, '""') + '"';
}

/**
 * 실제로 띄울 명령을 정한다.
 *  · exe        → 그대로 spawn
 *  · cmd/bat    → 안쪽 codex.js 를 찾으면  node codex.js  /  못 찾으면 cmd.exe /c
 *  · 그 밖(bin) → 그대로 spawn
 */
export function spawnSpec(found, args, { platform = process.platform, env = process.env, isFile = defaultIsFile, readFile = defaultReadFile } = {}) {
  const file = found && found.path ? String(found.path) : '';
  const kind = (found && found.kind) || kindOf(file, platform);
  const argv = (args || []).map(String);
  if (platform === 'win32' && kind === 'cmd') {
    const inner = shimTarget(file, { isFile, readFile, p: plib(platform) });
    if (inner) return { file: process.execPath, args: [inner, ...argv], kind: 'node-shim', shell: false, inner };
    const comspec = env.ComSpec || process.env.ComSpec || 'cmd.exe';
    const line = [file, ...argv].map(quoteCmdArg).join(' ');
    return { file: comspec, args: ['/d', '/s', '/c', line], kind: 'cmd-shell', shell: false };
  }
  return { file, args: argv, kind, shell: false };
}

/* ── 작업 폴더 ─────────────────────────────────────────────────────────────── */

/** 따옴표·%환경변수%·~ 를 풀어 절대 경로로 만든다. */
export function expandFolder(raw, { env = process.env, platform = process.platform, home = userHome(env, platform) } = {}) {
  const p = plib(platform);
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  // 탐색기에서 '폴더 복사'한 값은 따옴표로 싸여 온다.
  if ((s.startsWith('"') && s.endsWith('"') && s.length > 1) || (s.startsWith("'") && s.endsWith("'") && s.length > 1)) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return '';
  if (platform === 'win32') {
    s = s.replace(/%([^%\\/]+)%/g, (m, name) => {
      const key = Object.keys(env).find((k) => k.toUpperCase() === String(name).toUpperCase());
      return key ? String(env[key]) : m;
    });
  } else {
    s = s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, b) => {
      const key = a || b;
      return Object.prototype.hasOwnProperty.call(env, key) ? String(env[key]) : m;
    });
  }
  if (s === '~') s = home;
  else if (/^~[\\/]/.test(s)) s = p.join(home, s.slice(2));
  return p.isAbsolute(s) ? p.normalize(s) : p.resolve(home, s);
}

/** 드라이브 전체·윈도우·프로그램 폴더처럼 코덱스에게 맡기면 안 되는 곳. */
export function forbiddenFolder(dir, { platform = process.platform, env = process.env } = {}) {
  const p = plib(platform);
  const norm = p.resolve(String(dir));
  const low = (s) => s.toLowerCase().replace(/[\\/]+$/, '');
  if (platform === 'win32') {
    if (/^[a-z]:$/i.test(norm) || /^[a-z]:[\\/]$/i.test(norm)) {
      return '드라이브 전체(C:\\)는 작업 폴더가 될 수 없어요. 그 안의 작업 폴더를 골라 주세요.';
    }
    const sysRoot = env.SystemRoot || env.windir || 'C:\\Windows';
    const roots = [
      sysRoot,
      env.ProgramFiles || 'C:\\Program Files',
      env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      env.ProgramData || 'C:\\ProgramData',
    ];
    const nl = low(norm);
    for (const r of roots) {
      const rl = low(p.resolve(r));
      if (nl === rl || nl.startsWith(rl + '\\')) return '윈도우·프로그램 폴더는 작업 폴더로 쓸 수 없어요.';
    }
    return '';
  }
  if (norm === '/') return '루트(/)는 작업 폴더가 될 수 없어요. 그 안의 작업 폴더를 골라 주세요.';
  for (const r of ['/etc', '/usr', '/bin', '/sbin', '/boot', '/dev', '/proc', '/sys']) {
    if (norm === r || norm.startsWith(r + '/')) return `${r} 같은 시스템 폴더는 작업 폴더로 쓸 수 없어요.`;
  }
  return '';
}

function defaultStat(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

/**
 * 작업 폴더 검사: 있는 폴더인지, 너무 넓은 곳은 아닌지.
 * @returns {{ok: boolean, dir?: string, isGit?: boolean, error?: string}}
 */
export function resolveWorkdir(raw, { env = process.env, platform = process.platform, home = userHome(env, platform), stat = defaultStat } = {}) {
  const p = plib(platform);
  const dir = expandFolder(raw, { env, platform, home });
  if (!dir) return { ok: false, error: '작업 폴더를 적어 주세요.' };
  if (dir.length > MAX_FOLDER_CHARS) return { ok: false, error: '폴더 경로가 너무 깁니다.' };
  if (/[\u0000\r\n]/.test(dir)) return { ok: false, error: '폴더 경로에 쓸 수 없는 문자가 들어 있습니다.' };
  if (platform === 'win32' && /["&|<>^*?]/.test(dir)) {
    // 실행 명령 한 줄에 그대로 들어가는 값이라 셸이 해석하는 문자는 막는다.
    return { ok: false, error: '폴더 경로에 " & | < > ^ * ? 문자는 쓸 수 없어요(실행 명령과 겹칩니다).' };
  }
  if (!p.isAbsolute(dir)) return { ok: false, error: '폴더는 전체 경로로 적어 주세요(예: C:\\ev-build).' };
  const bad = forbiddenFolder(dir, { platform, env });
  if (bad) return { ok: false, error: bad };
  const st = stat(dir);
  if (!st) return { ok: false, error: `폴더를 찾지 못했어요: ${dir}` };
  if (typeof st.isDirectory === 'function' && !st.isDirectory()) return { ok: false, error: `폴더가 아니라 파일이에요: ${dir}` };
  return { ok: true, dir, isGit: !!stat(p.join(dir, '.git')) };
}

/** 화면 위쪽 빠른 선택 칩에 쓸 폴더들(있는 것만). */
export function quickFolders({ env = process.env, platform = process.platform, home = userHome(env, platform), stat = defaultStat } = {}) {
  const p = plib(platform);
  const out = [];
  const add = (label, dir) => {
    const st = stat(dir);
    if (st && (!st.isDirectory || st.isDirectory())) out.push({ label, dir });
  };
  add('🏠 홈', home);
  for (const name of ['Desktop', '바탕 화면']) add('🖥 바탕화면', p.join(home, name));
  for (const name of ['Downloads', '다운로드']) add('⬇ 다운로드', p.join(home, name));
  for (const name of ['Documents', '문서']) add('📄 문서', p.join(home, name));
  // 같은 폴더가 두 이름으로 잡히면 한 번만
  const seen = new Set();
  return out.filter((f) => {
    const key = platform === 'win32' ? f.dir.toLowerCase() : f.dir;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/* ── 실행 인자 ─────────────────────────────────────────────────────────────── */

/** 화면의 '읽기만 / 폴더 안 수정' → 코덱스 샌드박스 이름. */
export function sandboxMode(mode) {
  return String(mode || '') === 'read' ? 'read-only' : 'workspace-write';
}

/**
 * `codex exec` 인자. 프롬프트는 마지막 `-` 로 두어 stdin 에서 읽게 한다.
 * features 로 이 PC 의 코덱스가 아는 옵션만 넣는다(옛 버전에서 '알 수 없는 옵션'으로 죽지 않게).
 */
export function buildExecArgs({ workdir, features = {}, sandbox = 'workspace-write' } = {}) {
  const f = { jsonProbe: true, json: true, cd: true, sandbox: true, skipGitRepoCheck: true, ...features };
  const args = ['exec'];
  if (f.json) args.push('--json');
  if (workdir && f.cd) args.push('--cd', String(workdir));
  if (f.sandbox) args.push('--sandbox', SANDBOXES.includes(String(sandbox)) ? String(sandbox) : 'workspace-write');
  if (f.skipGitRepoCheck) args.push('--skip-git-repo-check');
  args.push('-');
  return args;
}

/* ── 로그 해석 ─────────────────────────────────────────────────────────────── */

function clip(text, n = MAX_LINE_CHARS) {
  const s = String(text == null ? '' : text);
  return s.length > n ? s.slice(0, n) + ' …' : s;
}

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * `codex exec --json` 이 내보내는 이벤트 한 건 → 화면에 붙일 줄들.
 * @returns {{kind: 'cmd'|'out'|'msg'|'note'|'err'|'file', text: string}[]}
 */
export function parseCodexEvent(ev) {
  if (!isObj(ev)) return [];
  const type = String(ev.type || '');
  const item = isObj(ev.item) ? ev.item : {};
  switch (type) {
    case 'thread.started':
      return [{ kind: 'note', text: '코덱스 세션을 열었습니다.' }];
    case 'turn.started':
      return [{ kind: 'note', text: '작업을 시작합니다…' }];
    case 'error': {
      const msg = ev.message || (isObj(ev.error) ? ev.error.message : '') || '코덱스가 오류를 냈습니다.';
      return [{ kind: 'err', text: clip(msg) }];
    }
    case 'turn.failed': {
      const msg = (isObj(ev.error) ? ev.error.message : '') || ev.message || '작업이 실패했습니다.';
      return [{ kind: 'err', text: clip(msg) }];
    }
    case 'turn.completed': {
      const u = isObj(ev.usage) ? ev.usage : {};
      const parts = [];
      if (u.input_tokens != null) parts.push('입력 ' + Number(u.input_tokens).toLocaleString('ko-KR'));
      if (u.output_tokens != null) parts.push('출력 ' + Number(u.output_tokens).toLocaleString('ko-KR'));
      return [{ kind: 'note', text: '작업 완료' + (parts.length ? ` (${parts.join(' · ')} 토큰)` : '') }];
    }
    case 'item.started':
    case 'item.updated':
    case 'item.completed':
      break;
    default:
      return [];
  }
  const done = type === 'item.completed';
  const kind = String(item.type || '');
  if (kind === 'command_execution' || kind === 'command') {
    if (!done) return [{ kind: 'cmd', text: '$ ' + clip(item.command || '(명령)', 1000) }];
    const out = [item.aggregated_output, item.output, item.stdout].find((v) => typeof v === 'string' && v.trim());
    const rows = [];
    if (out) rows.push({ kind: 'out', text: clip(String(out).trim(), 1800) });
    const code = item.exit_code;
    rows.push({ kind: code != null && Number(code) !== 0 ? 'err' : 'note', text: `└ 종료 코드 ${code == null ? '(없음)' : code}` });
    return rows;
  }
  if (kind === 'agent_message') {
    return done && item.text ? [{ kind: 'msg', text: clip(item.text) }] : [];
  }
  if (kind === 'reasoning') {
    if (!done) return [];
    const one = clip(item.text || '', 220).replace(/\s+/g, ' ').trim();
    return one ? [{ kind: 'note', text: '💭 ' + one }] : [];
  }
  if (kind === 'file_change') {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const paths = changes.map((c) => (isObj(c) ? c.path || c.file || '' : String(c || ''))).filter(Boolean);
    if (!paths.length) return done ? [{ kind: 'file', text: '📝 파일을 고쳤습니다.' }] : [];
    return [{ kind: 'file', text: '📝 ' + clip(paths.join(', '), 800) }];
  }
  if (kind === 'mcp_tool_call') {
    return done ? [{ kind: 'note', text: '🔧 도구 실행: ' + clip(item.name || item.tool || '', 120) }] : [];
  }
  if (kind === 'web_search') {
    return done ? [{ kind: 'note', text: '🌐 웹 검색: ' + clip(item.query || '', 160) }] : [];
  }
  return [];
}

/** 이벤트들에서 마지막 코덱스 답변(agent_message)을 고른다. */
export function lastAgentMessage(events) {
  let text = '';
  for (const ev of events || []) {
    const item = isObj(ev) && isObj(ev.item) ? ev.item : null;
    if (item && item.type === 'agent_message' && typeof item.text === 'string') text = item.text;
  }
  return text;
}

/** ms → '1분 20초' */
export function humanDuration(ms) {
  const s = Math.max(0, Math.round(Number(ms) / 1000));
  if (s < 60) return `${s}초`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  if (m < 60) return rest ? `${m}분 ${rest}초` : `${m}분`;
  const h = Math.floor(m / 60);
  return `${h}시간 ${m % 60}분`;
}

/* ── 프로세스 ──────────────────────────────────────────────────────────────── */

/**
 * 명령 하나를 끝까지 받아 온다(설치 확인용). 실패·시간 초과는 던지지 않고 값으로 돌려준다.
 * @returns {Promise<{code: number|null, stdout: string, stderr: string, timedOut: boolean}>}
 */
export function runCapture(spec, { timeoutMs = 20000, env = process.env, spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(spec.file, spec.args || [], {
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: e && e.message ? e.message : String(e), timedOut: false });
      return;
    }
    let out = '';
    let err = '';
    let timedOut = false;
    const cap = (s) => (s.length > 200000 ? s.slice(-200000) : s);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {}
    }, Math.max(1000, Number(timeoutMs) || 20000));
    if (timer.unref) timer.unref();
    child.stdout?.on('data', (d) => (out = cap(out + d.toString('utf8'))));
    child.stderr?.on('data', (d) => (err = cap(err + d.toString('utf8'))));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: null, stdout: out, stderr: (err ? err + '\n' : '') + (e && e.message ? e.message : String(e)), timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: out, stderr: err, timedOut });
    });
  });
}

/** 자식 프로세스와 그 아래(코덱스가 띄운 명령)를 함께 끝낸다. */
export function killTree(child, { platform = process.platform, spawnImpl = spawn, env = process.env } = {}) {
  if (!child || !child.pid) return;
  if (platform === 'win32') {
    try {
      const t = spawnImpl(env.ComSpec || process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `taskkill /pid ${Number(child.pid)} /T /F`], {
        windowsHide: true,
        stdio: 'ignore',
      });
      t.on?.('error', () => {});
    } catch {}
  } else {
    try {
      // detached:true 로 띄웠으므로 프로세스 그룹째 보낸다.
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {}
    }
  }
}

/* ── 설치 확인 ─────────────────────────────────────────────────────────────── */

function defaultCodexHome(env = process.env, platform = process.platform) {
  return env.CODEX_HOME || plib(platform).join(userHome(env, platform), '.codex');
}

/**
 * `codex login` 을 마쳤는지 파일로 본다(auth.json). 실행 자체를 막지는 않는다 —
 * 로그인이 안 됐으면 코덱스가 자기 말로 알려 주고, 그 말을 화면에 그대로 보여 준다.
 */
export function authStatus({ env = process.env, platform = process.platform, readFile = defaultReadFile, fileExists = (p) => defaultIsFile(p) } = {}) {
  const dir = defaultCodexHome(env, platform);
  const file = plib(platform).join(dir, 'auth.json');
  if (env.OPENAI_API_KEY || env.CODEX_API_KEY) return { state: 'ok', path: file, via: 'env' };
  if (!fileExists(file)) return { state: 'missing', path: file, via: 'file' };
  const raw = readFile(file);
  if (!raw) return { state: 'unknown', path: file, via: 'file' };
  try {
    const doc = JSON.parse(raw);
    const hasTokens = !!doc && (!!doc.tokens || !!doc.OPENAI_API_KEY || !!doc.api_key);
    return { state: hasTokens ? 'ok' : 'unknown', path: file, via: 'file' };
  } catch {
    return { state: 'unknown', path: file, via: 'file' };
  }
}

/**
 * 설치 확인 한 번: 찾기 → --version → `exec --help` 로 쓸 수 있는 옵션 확인.
 * @returns {Promise<object>} 화면과 /api/codex/status 가 그대로 쓰는 모양
 */
export async function detect({ env = process.env, platform = process.platform, isFile = defaultIsFile, readFile = defaultReadFile, run = runCapture, timeoutMs = 20000, home, override = '' } = {}) {
  const h = home || userHome(env, platform);
  const base = {
    ok: true,
    platform,
    home: h,
    folders: quickFolders({ env, platform, home: h }),
    auth: authStatus({ env, platform, readFile }),
    hint: ['npm i -g @openai/codex', 'codex login'],
    checked_at: new Date().toISOString(),
  };
  // LARATALK_CODEX_PATH 를 주면 그 파일을 그대로 쓴다(특이한 설치 위치·검증용).
  const found =
    override && isFile(override)
      ? { path: String(override), kind: kindOf(override, platform), searched: 0 }
      : findOnPath({ env, platform, isFile });
  if (!found) {
    return {
      ...base,
      installed: false,
      path: '',
      kind: '',
      version: '',
      exec: { json: false, cd: true, sandbox: true, skipGitRepoCheck: true },
      message: '이 PC에서 코덱스를 찾지 못했어요.',
      guide: [
        '코덱스(Codex CLI)를 설치하면 이 탭에서 바로 PC 작업을 맡길 수 있어요.',
        '1) Node.js 가 있어야 합니다(라라톡 PC 를 쓰고 있으면 이미 있습니다).',
        '2) 명령 창(CMD)에서  npm i -g @openai/codex',
        '3) codex login  → 브라우저에서 GPT 계정으로 로그인',
        '4) 이 화면의 [↻ 다시 확인] 을 누르세요.',
      ],
    };
  }
  const spec = spawnSpec(found, ['--version'], { platform, env, isFile });
  const ver = await run(spec, { timeoutMs, env });
  const version = firstLine(ver.stdout) || firstLine(ver.stderr) || '';
  const exec = { json: false, cd: true, sandbox: true, skipGitRepoCheck: true };
  const helpSpec = spawnSpec(found, ['exec', '--help'], { platform, env, isFile });
  const help = await run(helpSpec, { timeoutMs, env });
  const helpText = `${help.stdout}\n${help.stderr}`;
  if (helpText.trim()) {
    exec.json = /--json\b|--experimental-json\b/.test(helpText);
    exec.cd = /--cd\b/.test(helpText) || /-C,\s*--cd/.test(helpText);
    exec.sandbox = /--sandbox\b/.test(helpText);
    exec.skipGitRepoCheck = /--skip-git-repo-check\b/.test(helpText);
    exec.probed = true;
  }
  const exeOk = ver.code === 0 || !!version;
  const messages = [];
  if (!exeOk) messages.push('코덱스를 찾았지만 실행되지 않았어요. 설치를 다시 확인해 주세요.');
  if (base.auth.state === 'missing') messages.push('코덱스 로그인이 아직이에요 — 명령 창에서 codex login 을 한 번 실행해 주세요.');
  return {
    ...base,
    installed: true,
    runnable: exeOk,
    path: found.path,
    kind: found.kind,
    version,
    exec,
    message: messages[0] || `코덱스 ${version ? version.replace(/^codex(?:-cli)?\s*/i, '') + ' ' : ''}준비됨`,
    guide: exeOk ? [] : base.hint,
    launch: spec.kind,
  };
}

function firstLine(s) {
  return String(s || '')
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)[0] || '';
}
