// PC 작업(제미나이) — 이 PC에 깔린 Gemini CLI(`gemini`)를 찾아 안전하게 부르는 도구 모음
//
//   · 설치 확인: PATH(그리고 npm 전역 폴더 %APPDATA%\npm 등)에서 gemini 를 찾는다.
//   · 실행: `gemini --approval-mode <yolo|default> --skip-trust -p "<지시>"` 를 띄운다.
//     지시는 셸을 거치지 않고 인자로 바로 넘긴다(npm 이 만드는 gemini.cmd 는 안쪽 index.js 를 찾아
//     node 로 바로 실행하므로 한글·따옴표도 그대로 전달된다).
//   · 진행 로그: headless 출력(stdout 한 줄씩)을 화면에 그대로 보여 준다.
//   · API 키를 새로 받지 않는다. 이미 `gemini` 로그인(Google 계정)이나 GEMINI_API_KEY 를 쓴다.
//
// 이 파일은 서버(server.mjs)와 단위 테스트(test/unit.test.mjs)가 같이 쓴다.
// 윈도우 경로 규칙은 넘겨받은 platform 으로 계산한다(리눅스 검증 환경에서도 윈도우 동작을 시험).

import fs from 'node:fs';
import path from 'node:path';
import { plib, userHome, kindOf, spawnSpec, runCapture, quickFolders } from './codex.mjs';

export const PROVIDER = 'gemini';
export const LABEL = '제미나이';
export const INSTALL_CMD = 'npm i -g @google/gemini-cli';

const WIN_NAMES = ['gemini.exe', 'gemini.cmd', 'gemini.bat'];
const POSIX_NAMES = ['gemini'];

function defaultIsFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function defaultReadFile(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/* ── 설치 찾기 ─────────────────────────────────────────────────────────────── */

/** gemini 를 찾아볼 폴더와 파일 이름. PATH 를 먼저, 그다음 npm 전역 설치 자리를 본다. */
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
    push(p.join(appdata, 'npm')); // npm i -g  →  %APPDATA%\npm\gemini.cmd
    push(p.join(local, 'npm'));
    push(p.join(local, 'Programs', 'gemini'));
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

/** PATH·전역 설치 폴더에서 gemini 를 찾는다. */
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
  hits.sort((a, b) => a.priority - b.priority || a.dir - b.dir);
  const best = hits[0];
  return { path: best.path, kind: kindOf(best.path, platform), searched: dirs.length };
}

/* ── 실행 인자 ─────────────────────────────────────────────────────────────── */

/**
 * `gemini` headless 인자.
 *  · -p "<지시>"         비대화형 실행(끝나면 스스로 종료)
 *  · --approval-mode yolo    폴더 안 수정 허용(모든 도구 호출 자동 승인) — 고른 경우에만
 *  · --approval-mode default 읽기만 — 승인이 필요한 도구(수정·셸)는 비대화형에서 막힌다
 *  · --skip-trust        작업 폴더 신뢰 확인을 건너뛴다(없는 옛 버전이면 help 로 확인해 뺀다)
 */
export function buildExecArgs({ prompt, mode = 'edit', features = {} } = {}) {
  const f = { approvalMode: true, skipTrust: false, yolo: true, ...features };
  const args = [];
  if (f.skipTrust) args.push('--skip-trust');
  const read = String(mode || '') === 'read';
  if (f.approvalMode) args.push('--approval-mode', read ? 'default' : 'yolo');
  else if (!read && f.yolo) args.push('--yolo');
  args.push('-p', String(prompt == null ? '' : prompt));
  return args;
}

/* ── 로그 다듬기 ───────────────────────────────────────────────────────────── */

/** 터미널 색·커서 제어 시퀀스(ANSI)를 지운다. */
export function stripAnsi(text) {
  return String(text == null ? '' : text)
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\r/g, '');
}

/* ── 설치 확인 ─────────────────────────────────────────────────────────────── */

function geminiHome(env = process.env, platform = process.platform) {
  const p = plib(platform);
  if (env.GEMINI_CLI_HOME) return p.join(env.GEMINI_CLI_HOME, '.gemini');
  return p.join(userHome(env, platform), '.gemini');
}

/**
 * Google 계정 로그인(oauth_creds.json)이나 API 키가 있는지 파일로 본다.
 * 실행 자체를 막지는 않는다 — 로그인이 안 됐으면 제미나이가 자기 말로 알려 준다.
 */
export function authStatus({ env = process.env, platform = process.platform, readFile = defaultReadFile, fileExists = (p) => defaultIsFile(p) } = {}) {
  const p = plib(platform);
  const dir = geminiHome(env, platform);
  const oauth = p.join(dir, 'oauth_creds.json');
  if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY) return { state: 'ok', path: oauth, via: 'env' };
  if (fileExists(oauth)) {
    const raw = readFile(oauth);
    if (!raw) return { state: 'ok', path: oauth, via: 'file' };
    try {
      const doc = JSON.parse(raw);
      const has = !!doc && (!!doc.access_token || !!doc.refresh_token || !!doc.expiry_date);
      return { state: has ? 'ok' : 'unknown', path: oauth, via: 'file' };
    } catch {
      return { state: 'unknown', path: oauth, via: 'file' };
    }
  }
  const settingsFile = p.join(dir, 'settings.json');
  if (fileExists(settingsFile)) {
    const raw = readFile(settingsFile);
    try {
      const doc = JSON.parse(raw || '{}');
      if (doc && (doc.apiKey || (doc.security && doc.security.auth && doc.security.auth.selectedType && doc.security.auth.selectedType !== 'oauth-personal'))) {
        return { state: 'unknown', path: settingsFile, via: 'file' };
      }
    } catch {}
  }
  if (fileExists(p.join(dir, 'google_accounts.json'))) return { state: 'unknown', path: oauth, via: 'file' };
  return { state: 'missing', path: oauth, via: 'file' };
}

function firstLine(s) {
  return String(s || '')
    .split(/\r?\n/)
    .map((x) => stripAnsi(x).trim())
    .filter(Boolean)[0] || '';
}

/**
 * 설치 확인 한 번: 찾기 → --version → --help 로 쓸 수 있는 옵션 확인.
 * @returns {Promise<object>} 화면과 /api/codex/status?provider=gemini 가 그대로 쓰는 모양
 */
export async function detect({ env = process.env, platform = process.platform, isFile = defaultIsFile, readFile = defaultReadFile, run = runCapture, timeoutMs = 20000, home, override = '' } = {}) {
  const h = home || userHome(env, platform);
  const hint = [INSTALL_CMD, 'gemini'];
  const base = {
    ok: true,
    provider: PROVIDER,
    platform,
    home: h,
    folders: quickFolders({ env, platform, home: h }),
    auth: authStatus({ env, platform, readFile }),
    hint,
    checked_at: new Date().toISOString(),
  };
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
      exec: { approvalMode: false, skipTrust: false, prompt: true },
      message: '이 PC에서 제미나이 CLI(gemini)를 찾지 못했어요.',
      guide: [
        '제미나이 CLI(Gemini CLI)를 설치하면 이 탭에서 무료 한도 안에서 PC 작업을 맡길 수 있어요.',
        '1) Node.js 가 있어야 합니다(라라톡 PC 를 쓰고 있으면 이미 있습니다).',
        `2) 명령 창(CMD)에서  ${INSTALL_CMD}`,
        '3) 명령 창에서  gemini  → Google 계정으로 로그인 (처음 한 번)',
        '4) 이 화면의 [↻ 다시 확인] 을 누르세요.',
      ],
    };
  }
  const ver = await run(spawnSpec(found, ['--version'], { platform, env, isFile }), { timeoutMs, env });
  const version = firstLine(ver.stdout) || firstLine(ver.stderr) || '';
  const help = await run(spawnSpec(found, ['--help'], { platform, env, isFile }), { timeoutMs, env });
  const helpText = `${help.stdout}\n${help.stderr}`;
  const exec = { approvalMode: false, skipTrust: false, yolo: false, prompt: true, probed: false };
  if (helpText.trim()) {
    exec.approvalMode = /--approval-mode\b/.test(helpText);
    exec.yolo = /--yolo\b/.test(helpText) || exec.approvalMode;
    exec.skipTrust = /--skip-trust\b/.test(helpText);
    exec.probed = true;
  }
  const exeOk = ver.code === 0 || !!version;
  const messages = [];
  if (!exeOk) messages.push('제미나이 CLI를 찾았지만 실행되지 않았어요. 설치를 다시 확인해 주세요.');
  if (base.auth.state === 'missing') messages.push('제미나이 로그인이 아직이에요 — 명령 창에서 gemini 를 한 번 실행해 Google 계정으로 로그인해 주세요.');
  const guide = [];
  if (!exeOk) guide.push(...base.guide || hint);
  else if (base.auth.state === 'missing') {
    guide.push(
      '제미나이 로그인이 아직이에요.',
      '1) 명령 창(CMD)에서  gemini  를 실행합니다.',
      '2) 열린 브라우저에서 Google 계정으로 로그인합니다 (처음 한 번).',
      '3) 이 화면의 [↻ 다시 확인] 을 누르세요.',
    );
  }
  return {
    ...base,
    installed: true,
    runnable: exeOk,
    path: found.path,
    kind: found.kind,
    version,
    exec,
    message: messages[0] || `제미나이 ${version ? version.replace(/^gemini(?:-cli)?\s*/i, '') + ' ' : ''}준비됨`,
    guide,
    launch: spawnSpec(found, ['--version'], { platform, env, isFile }).kind,
  };
}
