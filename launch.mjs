// 라라톡 PC 실행 도우미.
//   node launch.mjs          … 서버가 없으면 백그라운드로 띄우고, 주소창 없는 전용 창을 연다 (라라톡PC.bat 이 부른다)
//   node launch.mjs --stop   … 실행 중인 라라톡 PC 서버를 깔끔히 끝낸다 (종료.bat 이 부른다)
//   node launch.mjs --status … 지금 상태만 보여 준다

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import * as store from './lib/store.mjs';
import { findBrowser } from './lib/browser.mjs';
import { spawnShortcutSync } from './shortcut.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT_START = Number(process.env.LARATALK_PORT || 48700);
const PORT_TRIES = 20;
const HOST = '127.0.0.1';
const paths = store.filePaths();

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function health(port, timeoutMs = 900) {
  try {
    const res = await fetch(`http://${HOST}:${port}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const json = await res.json();
    return json && ['raratalk-pc', 'laratalk-pc'].includes(json.app) ? json : null;
  } catch {
    return null;
  }
}

/** 이미 떠 있는 서버의 포트. 런타임 파일 → 흔한 포트 순서로 확인한다. */
async function findRunning() {
  const rt = store.readJson(paths.runtime);
  if (rt && Number(rt.port)) {
    const h = await health(Number(rt.port));
    if (h) return Number(rt.port);
  }
  for (let i = 0; i < PORT_TRIES; i++) {
    const port = PORT_START + i;
    if (rt && Number(rt.port) === port) continue;
    const h = await health(port, 400);
    if (h) return port;
  }
  return 0;
}

/** 주소창 없는 전용 창(--app) — Chrome 먼저, 없으면 Edge, 둘 다 없으면 기본 브라우저. */
export function openWindow(port, { home = paths.home, env = process.env, browser = findBrowser, spawnProcess = spawn, openFallback = openDefault } = {}) {
  const url = `http://${HOST}:${port}/`;
  if (env.LARATALK_NO_BROWSER === '1') return false;
  const exe = browser(env);
  if (exe) {
    try {
      const args = [`--app=${url}`, '--window-size=1280,900', '--no-first-run', '--no-default-browser-check'];
      // 전용(경량) 프로필 — Chrome 은 chrome-app-profile, Edge 는 edge-app-profile.
      //   평소 쓰는 프로필의 무거운 탭·확장프로그램과 부딪혀 창이 곧 닫히는 일을 막는다.
      //   LARATALK_USE_DEFAULT_PROFILE=1 이면 브라우저 기본 프로필로 연다(예전 동작).
      if (env.LARATALK_USE_DEFAULT_PROFILE !== '1') {
        const folder = /(?:^|[\\/])msedge(?:\.exe)?$/i.test(exe)
          ? 'edge-app-profile'
          : /(?:^|[\\/])chrome(?:\.exe)?$/i.test(exe)
            ? 'chrome-app-profile'
            : '';
        if (folder) {
          const profile = path.resolve(home, folder);
          fs.mkdirSync(profile, { recursive: true });
          args.push(`--user-data-dir=${profile}`, '--disable-extensions', '--disable-sync');
        }
      }
      const child = spawnProcess(exe, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.on('error', () => openFallback(url));
      child.unref();
      return true;
    } catch {}
  }
  return openFallback(url);
}

function openDefault(url) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${url}"`], {
        windowsVerbatimArguments: true,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', () => {});
      child.unref();
      return true;
    }
    const bin = process.platform === 'darwin' ? 'open' : 'xdg-open';
    spawn(bin, [url], { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch {
    return false;
  }
}

async function startServer() {
  store.ensureDir(paths.home);
  const out = fs.openSync(path.join(paths.home, 'server.out'), 'a');
  const child = spawn(process.execPath, [path.join(HERE, 'server.mjs')], {
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
    cwd: HERE,
    env: { ...process.env, LARATALK_LAUNCHED: '1' },
  });
  child.on('error', (e) => {
    store.log('서버 실행 실패', e && e.message ? e.message : String(e));
  });
  child.unref();
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    const rt = store.readJson(paths.runtime);
    if (rt && Number(rt.pid) === child.pid && Number(rt.port)) {
      const h = await health(Number(rt.port), 500);
      if (h) return Number(rt.port);
    }
    const found = await findRunning();
    if (found) return found;
  }
  return 0;
}

async function stop() {
  const port = await findRunning();
  if (!port) {
    console.log('라라톡 PC가 실행 중이 아닙니다.');
    return 0;
  }
  try {
    await fetch(`http://${HOST}:${port}/api/local/shutdown`, {
      method: 'POST',
      headers: { 'x-raratalk': '1', 'x-laratalk': '1' },
      signal: AbortSignal.timeout(2000),
    });
  } catch {}
  for (let i = 0; i < 20; i++) {
    await sleep(200);
    if (!(await health(port, 300))) {
      console.log('라라톡 PC를 종료했습니다.');
      return 0;
    }
  }
  const rt = store.readJson(paths.runtime);
  if (rt && Number(rt.pid)) {
    try {
      process.kill(Number(rt.pid));
    } catch {}
    console.log('라라톡 PC 서버를 종료했습니다.');
    return 0;
  }
  console.log('라라톡 PC를 종료하지 못했습니다.');
  return 1;
}

async function status() {
  const port = await findRunning();
  if (!port) {
    console.log('라라톡 PC: 실행 중 아님');
    return 0;
  }
  const h = await health(port);
  console.log(`라라톡 PC: 실행 중 — http://${HOST}:${port} (pid ${h ? h.pid : '?'}, ${h ? h.phase : '?'})`);
  console.log(`로그: ${paths.log}`);
  return 0;
}

async function main() {
  const arg = process.argv[2];
  if (process.argv.includes('--browser=edge')) { process.env.RARATALK_BROWSER = 'edge'; process.env.LARATALK_BROWSER = 'edge'; }
  if (process.argv.includes('--browser=chrome')) { process.env.RARATALK_BROWSER = 'chrome'; process.env.LARATALK_BROWSER = 'chrome'; }
  const major = Number(String(process.versions.node).split('.')[0]);
  if (!Number.isFinite(major) || major < 18) {
    console.error(`Node.js ${process.versions.node} 에서는 실행되지 않습니다. https://nodejs.org 의 LTS(22 이상)를 설치해 주세요.`);
    return 1;
  }
  if (major < 22 && arg !== '--status' && arg !== '--stop') {
    console.log(`(알림) Node.js ${process.versions.node} — 22 이상을 권장합니다. 계속 실행합니다.`);
  }
  if (arg === '--stop') return stop();
  if (arg === '--status') return status();

  let port = await findRunning();
  if (!port) port = await startServer();
  if (!port) {
    console.error('라라톡 PC 서버를 시작하지 못했습니다. 로그를 확인해 주세요: ' + paths.log);
    return 1;
  }
  // 바탕화면 바로가기에 가족 일러스트 아이콘을 입힌다. 따로 띄워서 창 여는 일을 막지 않는다
  // (실패해도 조용히 넘어간다 — 바로가기 아이콘 때문에 실행이 늦어지거나 막히면 안 된다).
  spawnShortcutSync({ root: HERE, home: paths.home });
  openWindow(port);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
  .then((code) => setTimeout(() => process.exit(code), 250))
  .catch((e) => {
    console.error('실행 실패:', e && e.message ? e.message : e);
    setTimeout(() => process.exit(1), 250);
  });
