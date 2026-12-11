// 라라톡 PC 자동 업데이터 — GitHub 저장소(ssongbin58/laratalk-pc)의 main 을 따라간다.
//
//   node update.mjs            … 새 커밋이 있으면 받아 덮어쓰고, 떠 있던 서버를 새 코드로 재시작
//   node update.mjs --quiet    … 라라톡PC.bat 이 시작할 때 부른다(말없이, 실패해도 그냥 넘어감)
//   node update.mjs --check    … 받지 않고 지금 버전·최신 커밋만 보여 준다
//   node update.mjs --force    … 확인 주기(5분)를 무시하고 GitHub 에 물어본다
//
// 지키는 것
//   · 외부 패키지 0개 — Node 내장 fetch·zlib·tar 해석만 쓴다.
//   · 네트워크가 없거나 느리면 3초 만에 포기하고 지금 버전 그대로 실행한다(에러 화면 없음).
//   · 프로그램 폴더의 파일만 덮어쓴다. %USERPROFILE%\.laratalk-pc\ 의
//     session.json · dashboard.json · runtime.json 은 절대 건드리지 않는다.
//   · 같은 내용의 파일은 다시 쓰지 않는다(첫 실행 때 통째로 받아도 디스크는 그대로).
//   · 아카이브에 `..`·절대 경로처럼 폴더 밖을 가리키는 이름이 있으면 건너뛴다.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as store from './lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const REPO = process.env.LARATALK_REPO || 'ssongbin58/laratalk-pc';
export const API_URL = process.env.LARATALK_UPDATE_API || `https://api.github.com/repos/${REPO}/commits/main`;
export const TARBALL_URL = process.env.LARATALK_UPDATE_TARBALL || `https://codeload.github.com/${REPO}/tar.gz/refs/heads/main`;
export const TIMEOUT_MS = Number(process.env.LARATALK_UPDATE_TIMEOUT || 3000);
export const DOWNLOAD_TIMEOUT_MS = Number(process.env.LARATALK_UPDATE_DOWNLOAD_TIMEOUT || 30000);
/** 이 시간 안에 이미 확인했으면 --quiet 실행은 다시 묻지 않는다(GitHub 호출 아끼기). */
export const CHECK_EVERY_MS = Number(process.env.LARATALK_UPDATE_EVERY || 5 * 60 * 1000);
/** 확인이 연달아 실패하면(오프라인) 이 시간 동안은 조용히 넘어간다. */
export const RETRY_AFTER_FAIL_MS = Number(process.env.LARATALK_UPDATE_RETRY || 10 * 60 * 1000);

/**
 * 덮어쓰지 않는 폴더.
 *  · test/ tools/ .github/ .git/ … 배포본에 넣지 않는 개발용
 *  · runtime/ … 무설치 판의 실행 엔진(runtime\node.exe). zip 을 다시 받을 때만 바뀐다.
 *  · data/ … 무설치 판의 개인 데이터(로그인·일정·명함). 프로그램 파일과 함께 지워지면 안 된다.
 */
const SKIP_PREFIX = ['test/', 'tools/', '.github/', '.git/', 'runtime/', 'data/'];
const SKIP_FILES = new Set(['.gitignore', '.gitattributes']);

/* ── 작은 도구 ─────────────────────────────────────────────────────────────── */

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  } catch {}
}

export function versionFile(home) {
  return path.join(home, 'version.txt');
}

export function stateFile(home) {
  return path.join(home, 'update.json');
}

export function readVersion(home) {
  try {
    return fs.readFileSync(versionFile(home), 'utf8').trim();
  } catch {
    return '';
  }
}

function writeVersion(home, sha) {
  try {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(versionFile(home), sha + '\n', 'utf8');
  } catch {}
}

async function request(url, { headers = {}, timeout = TIMEOUT_MS, method = 'GET', consume = (res) => res } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Math.max(200, timeout));
  try {
    const res = await fetch(url, { method, headers, signal: ctl.signal, redirect: 'follow' });
    return await consume(res);
  } finally {
    clearTimeout(timer);
  }
}

/* ── GitHub 확인 ──────────────────────────────────────────────────────────── */

/**
 * 최신 main 커밋을 확인한다.
 * @returns {{status:'ok'|'current'|'rate_limited'|'error', sha?:string, etag?:string, code?:number|string}}
 */
export async function checkLatest({ api = API_URL, etag = '', token = '', timeout = TIMEOUT_MS } = {}) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'raratalk-pc-updater' };
  if (etag) headers['if-none-match'] = etag;
  if (token) headers.authorization = `Bearer ${token}`;
  return request(api, { headers, timeout, consume: async (res) => {
  if (res.status === 304) return { status: 'current', etag };
  if (res.status === 403 || res.status === 429) return { status: 'rate_limited', code: res.status };
  if (!res.ok) return { status: 'error', code: res.status };
  let data;
  try {
    data = await res.json();
  } catch {
    return { status: 'error', code: 'bad_json' };
  }
  const item = Array.isArray(data) ? data[0] : data;
  const sha = String((item && item.sha) || '').toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(sha)) return { status: 'error', code: 'bad_sha' };
  return { status: 'ok', sha, etag: res.headers.get('etag') || '' };
  } });
}

/* ── tar.gz 풀기(tar 해석은 30줄) ─────────────────────────────────────────── */

function cstr(buf) {
  const end = buf.indexOf(0);
  return buf.subarray(0, end === -1 ? buf.length : end).toString('utf8');
}

/** pax 확장 헤더(`길이 key=값\n`)에서 path 값을 꺼낸다. */
function paxPath(buf) {
  const text = buf.toString('utf8');
  let at = 0;
  while (at < text.length) {
    const sp = text.indexOf(' ', at);
    if (sp === -1) break;
    const len = parseInt(text.slice(at, sp), 10);
    if (!len || len <= 0) break;
    const rec = text.slice(sp + 1, at + len - 1);
    const eq = rec.indexOf('=');
    if (eq > 0 && rec.slice(0, eq) === 'path') return rec.slice(eq + 1);
    at += len;
  }
  return '';
}

/**
 * .tar.gz 하나를 [{path, data}] 로 푼다. 일반 파일만 남긴다.
 * ustar 접두사·pax 확장 헤더·GNU 긴 이름(L)을 처리한다.
 */
export function parseTarGz(buf) {
  const tar = zlib.gunzipSync(buf);
  const out = [];
  let at = 0;
  let nextName = '';
  while (at + 512 <= tar.length) {
    const head = tar.subarray(at, at + 512);
    if (head.every((b) => b === 0)) break;
    const name = cstr(head.subarray(0, 100));
    const size = parseInt(cstr(head.subarray(124, 136)).trim() || '0', 8) || 0;
    const type = String.fromCharCode(head[156] || 48);
    const prefix = cstr(head.subarray(345, 500));
    const dataStart = at + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    at = dataStart + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      nextName = paxPath(data) || nextName;
      continue;
    }
    if (type === 'g') continue;
    if (type === 'L') {
      nextName = cstr(data);
      continue;
    }
    if (type !== '0' && type !== '\u0000' && type !== '') continue; // 폴더·링크는 건너뛴다
    const full = nextName || (prefix ? prefix + '/' + name : name);
    nextName = '';
    out.push({ path: full, data });
  }
  return out;
}

/* ── 덮어쓰기 ─────────────────────────────────────────────────────────────── */

function safeRel(rel) {
  const s = String(rel || '').replace(/\\/g, '/');
  if (!s || s.startsWith('/') || /^[a-zA-Z]:/.test(s) || s.includes('\u0000')) return false;
  return !s.split('/').some((part) => part === '..');
}

/**
 * 아카이브 파일들을 프로그램 폴더에 덮어쓴다.
 * @returns {{written:string[], unchanged:string[], skipped:string[], failed:string[]}}
 */
export function applyArchive(files, { root, home, dryRun = false } = {}) {
  const base = path.resolve(root || HERE);
  const homeDir = home ? path.resolve(home) : '';
  const names = files.map((f) => String(f.path || '').replace(/^\.\//, ''));
  const tops = new Set(names.map((n) => n.split('/')[0]));
  // GitHub 아카이브는 최상위 폴더(예: ssongbin58-laratalk-pc-ab12cd3) 하나로 싸여 있다.
  const strip = tops.size === 1 && names.length > 0 && [...tops][0] && names.every((n) => n.includes('/')) ? [...tops][0] + '/' : '';
  const written = [];
  const unchanged = [];
  const skipped = [];
  const failed = [];
  const backups = new Map();
  for (const f of files) {
    let rel = String(f.path || '').replace(/^\.\//, '');
    if (strip && rel.startsWith(strip)) rel = rel.slice(strip.length);
    rel = rel.replace(/\\/g, '/');
    if (!rel || rel.endsWith('/')) continue;
    if (SKIP_PREFIX.some((p) => rel.startsWith(p)) || SKIP_FILES.has(rel) || !safeRel(rel)) {
      skipped.push(rel);
      continue;
    }
    const dest = path.resolve(base, rel);
    if (dest !== base && !dest.startsWith(base + path.sep)) {
      skipped.push(rel);
      continue;
    }
    if (homeDir && (dest === homeDir || dest.startsWith(homeDir + path.sep))) {
      skipped.push(rel); // 개인 데이터 폴더는 프로그램 폴더 안에 있어도 건드리지 않는다
      continue;
    }
    let old;
    try {
      old = fs.readFileSync(dest);
      if (old.equals(f.data)) {
        unchanged.push(rel);
        continue;
      }
    } catch {}
    try {
      if (dryRun) {
        written.push(rel);
        continue;
      }
      if (old !== undefined || !fs.existsSync(dest)) backups.set(dest, old);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, f.data);
      written.push(rel);
    } catch (e) {
      failed.push(rel);
    }
  }
  // A failed write must not leave a mixture of old and new server modules.
  if (failed.length && !dryRun) {
    for (const [dest, old] of [...backups].reverse()) {
      try {
        if (old === undefined) fs.unlinkSync(dest);
        else fs.writeFileSync(dest, old);
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error('업데이트 파일 복구 실패: ' + path.relative(base, dest));
      }
    }
    written.length = 0;
  }
  return { written, unchanged, skipped, failed };
}

/** public/lara-paths.js is also imported by server.mjs. */
export function needsServerRestart(written) {
  return written.some((rel) => rel === 'public/lara-paths.js' || rel.startsWith('lib/') || (!rel.includes('/') && /\.(mjs|cjs|js|json)$/.test(rel)));
}

/* ── 떠 있는 서버 다루기 ──────────────────────────────────────────────────── */

async function health(port, timeout = 800) {
  try {
    return await request(`http://127.0.0.1:${port}/api/health`, { timeout, consume: async (res) => {
      if (!res.ok) return null;
      const data = await res.json();
      return data && ['raratalk-pc', 'laratalk-pc'].includes(data.app) ? data : null;
    } });
  } catch {
    return null;
  }
}

async function runningPort(home) {
  const rt = readJson(path.join(home, 'runtime.json'));
  const port = rt && Number(rt.port);
  if (!port) return 0;
  return (await health(port)) ? port : 0;
}

async function stopServer(home) {
  const port = await runningPort(home);
  if (!port) return false;
  try {
    await request(`http://127.0.0.1:${port}/api/local/shutdown`, {
      method: 'POST',
      headers: { 'x-raratalk': '1', 'x-laratalk': '1' },
      timeout: 2000,
    });
  } catch {}
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if (!(await health(port, 300))) return true;
  }
  return false;
}

async function startServer(root, home, port = 0) {
  const outPath = path.join(home, 'server.out');
  let out = 'ignore';
  try {
    fs.mkdirSync(home, { recursive: true });
    out = fs.openSync(outPath, 'a');
  } catch {}
  const child = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    cwd: root,
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
    env: { ...process.env, LARATALK_HOME: home, ...(port ? { LARATALK_PORT: String(port), LARATALK_EXACT_PORT: '1' } : {}) },
  });
  child.on('error', () => {});
  child.unref();
  if (typeof out === 'number') fs.closeSync(out);
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const port = await runningPort(home);
    if (port) return port;
  }
  return 0;
}

/* ── 본체 ────────────────────────────────────────────────────────────────── */

/**
 * 새 버전을 확인하고, 있으면 받아 덮어쓴 뒤 (떠 있었다면) 새 코드로 서버를 다시 띄운다.
 * @returns {{status:'updated'|'current'|'skipped'|'offline'|'rate_limited'|'error', sha?:string, written?:number, restart?:boolean, code?:any}}
 */
export async function runUpdate(opts = {}) {
  const root = path.resolve(opts.root || HERE);
  const home = path.resolve(opts.home || store.homeDir());
  const quiet = !!opts.quiet;
  const say = (msg) => {
    store.log('[update]', msg);
    if (!quiet) console.log(msg);
  };
  const state = readJson(stateFile(home)) || {};
  const current = readVersion(home);
  const now = Date.now();

  if (!opts.force && current) {
    if (state.checked_at) {
      const last = Date.parse(state.checked_at) || 0;
      if (now - last < CHECK_EVERY_MS) return { status: 'skipped', sha: current };
    }
    if (state.failed_at) {
      const lastFail = Date.parse(state.failed_at) || 0;
      if (now - lastFail < RETRY_AFTER_FAIL_MS) return { status: 'offline', sha: current };
    }
  }

  let token = '';
  try {
    token = fs.readFileSync(path.join(home, 'github_token.txt'), 'utf8').trim();
  } catch {}

  let found;
  try {
    found = await checkLatest({ api: opts.api || API_URL, etag: state.applied_sha === current && current ? state.etag || '' : '', token, timeout: opts.timeout || TIMEOUT_MS });
  } catch (e) {
    writeState(home, state, { failed_at: new Date(now).toISOString(), last_error: 'network' });
    say('GitHub 에 닿지 못했어요 — 지금 버전으로 실행합니다.');
    return { status: 'offline', sha: current };
  }

  if (found.status === 'current') {
    writeState(home, state, { checked_at: new Date(now).toISOString(), etag: found.etag || state.etag, failed_at: '' });
    return { status: 'current', sha: current };
  }
  if (found.status !== 'ok') {
    writeState(home, state, { checked_at: new Date(now).toISOString(), failed_at: found.status === 'error' ? new Date(now).toISOString() : '', last_error: found.status });
    return { status: found.status === 'rate_limited' ? 'rate_limited' : 'error', sha: current, code: found.code };
  }

  const sha = found.sha;
  if (sha === current) {
    writeState(home, state, { checked_at: new Date(now).toISOString(), etag: found.etag || '', applied_sha: sha, failed_at: '' });
    return { status: 'current', sha };
  }

  if (opts.checkOnly) {
    say(`새 버전이 있어요: ${current || '(없음)'} → ${sha}`);
    return { status: 'available', sha };
  }

  say(`새 버전을 받는 중… (${current || '처음'} → ${sha.slice(0, 7)})`);
  let buf;
  try {
    buf = await request(opts.tarball || TARBALL_URL, {
      headers: { 'user-agent': 'raratalk-pc-updater', accept: 'application/x-gzip' },
      timeout: opts.downloadTimeout || DOWNLOAD_TIMEOUT_MS,
      consume: async (res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return Buffer.from(await res.arrayBuffer());
      },
    });
  } catch (e) {
    writeState(home, state, { last_error: 'download' });
    say('새 버전을 받지 못했어요 — 지금 버전으로 실행합니다.');
    return { status: 'offline', sha };
  }

  let files;
  try {
    files = parseTarGz(buf);
  } catch (e) {
    writeState(home, state, { last_error: 'archive' });
    say('받은 파일을 풀지 못했어요 — 지금 버전으로 실행합니다.');
    return { status: 'error', sha, code: 'archive' };
  }

  // 서버가 떠 있으면 잠깐 내리고(파일을 반쯤 새로 쓰는 동안 옛 서버가 읽지 않도록) 덮어쓴 뒤 다시 띄운다.
  const planned = applyArchive(files, { root, home, dryRun: true });
  const restartRequired = needsServerRestart(planned.written);
  // The HTTP caller owns its restart; stopping here would kill its response.
  const port = opts.restart === false || !restartRequired ? 0 : await runningPort(home);
  const wasRunning = !!port;
  if (wasRunning && !(await stopServer(home))) return { status: 'error', sha, code: 'stop_failed' };
  let applied = { written: [], unchanged: [], skipped: [] };
  try {
    applied = applyArchive(files, { root, home });
    if (applied.failed.length) throw new Error('write_failed');
    writeVersion(home, sha);
    writeState(home, state, { checked_at: new Date(now).toISOString(), etag: found.etag || state.etag, applied_at: new Date().toISOString(), applied_sha: sha, last_error: '' });
    say(
      applied.written.length
        ? `업데이트 완료 — ${applied.written.length}개 파일 (${sha.slice(0, 7)})`
        : `바꿀 파일이 없어요 — 이미 저장소와 같은 파일입니다 (${sha.slice(0, 7)})`,
    );
  } catch (e) {
    writeState(home, state, { etag: '', last_error: 'apply' });
    say('업데이트를 적용하지 못했어요 — 지금 버전으로 실행합니다.');
    return { status: 'error', sha, code: 'apply' };
  } finally {
    if (wasRunning) {
      const restartedPort = await startServer(root, home, port);
      if (!restartedPort) say('서버를 다시 띄우지 못했어요 — 라라톡PC.bat 을 다시 눌러 주세요.');
    }
  }
  return { status: applied.written.length ? 'updated' : 'current', sha, written: applied.written.length, changedFiles: applied.written, restartRequired, restart: wasRunning };
}

/** A detached supervisor survives the HTTP process and waits for its exit.
 * Inline source keeps this protocol stable even when update.mjs is replaced. */
export async function prepareServerRestart({ root = HERE, home = store.homeDir(), port, pid = process.pid }) {
  const source = `
    const fs = require('node:fs');
    const path = require('node:path');
    const { spawn } = require('node:child_process');
    const [root, home, port, pid] = process.argv.slice(1);
    let requested = false;
    const timer = setTimeout(() => process.exit(1), 30000);
    process.on('disconnect', () => { if (!requested) process.exit(0); });
    process.once('message', async (message) => {
      if (message !== 'restart') return process.exit(0);
      requested = true;
      process.disconnect();
      for (;;) {
        try { process.kill(Number(pid), 0); }
        catch (error) { if (error.code === 'ESRCH') break; else return process.exit(1); }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const out = fs.openSync(path.join(home, 'server.out'), 'a');
      const child = spawn(process.execPath, [path.join(root, 'server.mjs')], {
        cwd: root, detached: true, windowsHide: true,
        env: { ...process.env, LARATALK_HOME: home, LARATALK_PORT: port, LARATALK_EXACT_PORT: '1', LARATALK_NO_BROWSER: '1' },
        stdio: ['ignore', out, out]
      });
      fs.closeSync(out);
      child.once('error', () => process.exit(1));
      child.once('spawn', () => { child.unref(); clearTimeout(timer); process.exit(0); });
    });
    process.send('ready');
  `;
  fs.mkdirSync(home, { recursive: true });
  const out = fs.openSync(path.join(home, 'server.out'), 'a');
  let child;
  try {
    child = spawn(process.execPath, ['-e', source, root, home, String(port), String(pid)], {
      cwd: root, detached: true, windowsHide: true, stdio: ['ignore', out, out, 'ipc'],
    });
  } finally {
    fs.closeSync(out);
  }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => failed(new Error('restart supervisor timeout')), 5000);
    const failed = (error) => { clearTimeout(timer); child.kill(); reject(error); };
    const exited = () => failed(new Error('restart supervisor exited'));
    child.once('error', failed);
    child.once('exit', exited);
    child.once('message', (message) => {
      if (message !== 'ready') return;
      clearTimeout(timer);
      child.removeListener('exit', exited);
      child.removeListener('error', failed);
      child.on('error', () => {});
      child.unref();
      child.channel?.unref();
      resolve();
    });
  });
  return { start() { child.send('restart'); }, cancel() { child.kill(); } };
}

function writeState(home, prev, patch) {
  writeJson(stateFile(home), { ...(prev && typeof prev === 'object' ? prev : {}), ...patch });
}

/* ── 실행 ────────────────────────────────────────────────────────────────── */

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

/** 무설치(포터블) 판인가 — 폴더 안에 실행 엔진(runtime\node.exe)이 함께 들어 있는가. */
export function portableEngine(root = HERE) {
  for (const rel of ['runtime/node.exe', 'runtime/node']) {
    const p = path.join(root, rel);
    try {
      if (fs.existsSync(p)) {
        let version = '';
        try {
          version = fs.readFileSync(path.join(root, 'runtime', 'node-version.txt'), 'utf8').trim();
        } catch {}
        return { path: p, version };
      }
    } catch {}
  }
  return null;
}

if (isMain) {
  const argv = process.argv.slice(2);
  const quiet = argv.includes('--quiet');
  const force = argv.includes('--force');
  const checkOnly = argv.includes('--check');
  const portable = portableEngine();
  const major = Number(String(process.versions.node).split('.')[0]);
  if (!quiet && portable) {
    console.log(`무설치 판 — 폴더 안 실행 엔진으로 돌고 있습니다. (Node.js ${process.versions.node}${portable.version ? ` / 포터블 ${portable.version}` : ''})`);
    if (Number.isFinite(major) && major < 22) {
      console.log('(알림) 실행 엔진이 조금 옛 버전입니다. 포터블 zip 을 다시 받으면 새 엔진으로 바뀝니다.');
    }
  }
  runUpdate({ quiet, force, checkOnly })
    .then((r) => {
      if (quiet) return;
      const home = store.homeDir();
      const now = readVersion(home) || '(없음)';
      if (r.status === 'updated') {
        console.log(`\n라라톡 PC 를 최신 버전으로 바꿨어요. (${now.slice(0, 7)})`);
        if (portable) console.log('실행 엔진(runtime)과 개인 데이터(data)는 그대로 두었습니다. 새 엔진이 필요하면 포터블 zip 을 다시 받아 주세요.');
      }
      else if (r.status === 'current') console.log(`\n이미 최신 버전이에요. (${now.slice(0, 7)})`);
      else if (r.status === 'available') console.log(`\n새 버전이 있어요. --check 없이 실행하면 받아요.`);
      else if (r.status === 'skipped') console.log(`\n방금 확인했어요. (${now.slice(0, 7)}) --force 로 다시 확인할 수 있어요.`);
      else if (r.status === 'offline') console.log('\nGitHub 에 닿지 못했어요. 지금 버전으로 그대로 씁니다.');
      else if (r.status === 'rate_limited') console.log('\nGitHub 확인 횟수를 잠시 넘었어요. 잠시 뒤 다시 확인합니다.');
      else console.log('\n확인하지 못했어요. 지금 버전으로 그대로 씁니다.');
      console.log(`버전 파일: ${versionFile(home)}`);
    })
    .catch((e) => {
      if (!quiet) console.error('업데이트 확인 중 문제:', e && e.message ? e.message : e);
    })
    .finally(() => {
      // --quiet 은 시작을 막지 않도록 어떤 경우에도 0 으로 끝난다.
      setTimeout(() => process.exit(0), 50);
    });
}
