// 실제 브라우저·바로가기를 건드리지 않고 실행 진입점과 서버 재사용을 검증한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn) {
  const until = Date.now() + 10000;
  while (Date.now() < until) {
    const value = await fn();
    if (value) return value;
    await pause(50);
  }
  throw new Error('실행 결과 대기 시간 초과');
}

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'raratalk browser startup '));
  const home = path.join(root, 'data');
  const log = path.join(root, 'browser.jsonl');
  const preload = path.join(root, 'preload.mjs');
  const children = [];
  const reservation = net.createServer();
  await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const env = {
    ...process.env, LARATALK_HOME: home, LARATALK_PORT: String(port), LARATALK_NO_BROWSER: '', LARATALK_LAUNCHED: '',
    RARATALK_BROWSER: '',
    NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
  };
  for (const rel of ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe']) {
    const exe = path.join(root, rel);
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, '');
  }
  fs.writeFileSync(preload, `
    import cp from 'node:child_process';
    import fs from 'node:fs';
    import { EventEmitter } from 'node:events';
    import { syncBuiltinESMExports } from 'node:module';
    // Windows が子プロセス起動時に補うシステム変数も、テスト内では仮の設置先に固定する。
    process.env.ProgramFiles = ${JSON.stringify(root)};
    process.env['ProgramFiles(x86)'] = '';
    process.env.LOCALAPPDATA = '';
    // 전체 테스트가 병렬 실행되어도 다른 테스트의 서버·업데이트 대역을 탐색하지 않는다.
    const realFetch = globalThis.fetch;
    globalThis.fetch = (input, options) => {
      const url = new URL(input);
      if (url.pathname === '/api/health' && url.port !== ${JSON.stringify(String(port))}) {
        return Promise.reject(new Error('테스트 서버 밖의 탐색 차단'));
      }
      return realFetch(input, options);
    };
    const realSpawn = cp.spawn;
    cp.spawn = (exe, args, options) => {
      if (args[0] === ${JSON.stringify(path.join(APP, 'server.mjs'))}) return realSpawn(exe, args, options);
      if (args.some(arg => arg.startsWith('--app='))) {
        fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ exe, args, pid: process.pid }) + '\\n');
      } else if (!args.includes('--sync')) {
        throw new Error('예상하지 못한 외부 실행: ' + exe);
      }
      return Object.assign(new EventEmitter(), { unref() {} });
    };
    syncBuiltinESMExports();
  `);
  const runtime = () => {
    try { return JSON.parse(fs.readFileSync(path.join(home, 'runtime.json'), 'utf8')); }
    catch { return null; }
  };
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  t.after(async () => {
    const rt = runtime();
    if (rt) {
      try {
        await fetch(`http://127.0.0.1:${rt.port}/api/local/shutdown`, {
          method: 'POST', headers: { 'x-raratalk': '1' }, signal: AbortSignal.timeout(1000),
        });
        await waitFor(() => !runtime());
      } finally {
        if (runtime()) { try { process.kill(rt.pid); } catch {} }
      }
    }
    for (const child of children) if (child.exitCode === null) child.kill();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return {
    env, runtime, calls,
    start(entry, args = [], extraEnv = {}) {
      const child = spawn(process.execPath, [path.join(APP, entry), ...args], {
        cwd: APP, env: { ...env, ...extraEnv }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.push(child);
      let output = '';
      child.stdout.on('data', (data) => { output += data; });
      child.stderr.on('data', (data) => { output += data; });
      return {
        child,
        exited: new Promise((resolve, reject) => {
          child.once('error', reject);
          child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(output || `exit ${code}`)));
        }),
      };
    },
  };
}

test('실행 도우미: Edge 옵션·환경변수, 기존 서버 재사용, 기본 Chrome, 창은 실행당 한 번', async (t) => {
  const app = await fixture(t);
  await app.start('launch.mjs', ['--browser=edge']).exited;
  const rt = app.runtime();
  assert.ok(rt?.port);
  assert.equal(app.calls().length, 1);
  assert.match(app.calls()[0].exe, /msedge\.exe$/i);
  await app.start('launch.mjs', [], { RARATALK_BROWSER: 'edge' }).exited;
  assert.equal(app.runtime().pid, rt.pid);
  assert.equal(app.calls().length, 2);
  assert.ok(app.calls()[1].exe.endsWith('msedge.exe'));
  await app.start('launch.mjs').exited;
  assert.equal(app.calls().length, 3);
  assert.ok(app.calls()[2].exe.endsWith('chrome.exe'));
  for (const call of app.calls()) {
    assert.ok(call.args.includes(`--app=http://127.0.0.1:${rt.port}/`));
    assert.notEqual(call.pid, rt.pid, '서버 자식 프로세스는 중복 창을 열지 않는다');
  }
});

for (const [label, args, extraEnv] of [
  ['명령줄', ['--browser=edge'], {}],
  ['환경변수', [], { RARATALK_BROWSER: 'edge' }],
  ['브라우저 차단', ['--browser=edge'], { LARATALK_NO_BROWSER: '1' }],
  ['기본 실행', [], {}],
]) {
  test(`서버 직접 실행: ${label}`, async (t) => {
    const app = await fixture(t);
    const running = app.start('server.mjs', args, extraEnv);
    // 서버는 종료 훅에서 닫는다. 시작 실패는 기다리는 중에도 즉시 보고한다.
    running.exited.catch(() => {});
    const rt = await waitFor(app.runtime);
    const res = await fetch(`http://127.0.0.1:${rt.port}/api/health`);
    assert.equal(res.status, 200);
    if (label === '브라우저 차단' || label === '기본 실행') {
      assert.equal(app.calls().length, 0);
    } else {
      await waitFor(() => app.calls().length);
      assert.equal(app.calls().length, 1);
      assert.match(app.calls()[0].exe, /msedge\.exe$/i);
      assert.ok(app.calls()[0].args.includes(`--app=http://127.0.0.1:${rt.port}/`));
    }
  });
}

test('Edge 배치: 공백 경로에서도 기존 실행 단추에 환경변수를 전달', { skip: process.platform !== 'win32' }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'raratalk edge batch '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const name = 'RaraTalk_엣지실행.bat';
  fs.copyFileSync(path.join(APP, name), path.join(root, name));
  // 실제 실행 단추(자동 업데이트 포함) 대신 로컬 대역만 호출한다.
  fs.writeFileSync(path.join(root, '라라톡PC.bat'), '@echo off\r\necho %RARATALK_BROWSER%>"%~dp0browser.txt"\r\nexit /b 0\r\n');
  const child = spawn('cmd.exe', ['/d', '/c', name], { cwd: root, windowsHide: true });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`batch exit ${code}`)));
  });
  assert.equal(fs.readFileSync(path.join(root, 'browser.txt'), 'utf8').trim(), 'edge');
});
