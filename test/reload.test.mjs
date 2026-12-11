import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mockUpdate } from './mock-update.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const headers = { 'x-laratalk': '1' };

async function waitFor(fn) {
  const until = Date.now() + 12000;
  while (Date.now() < until) {
    try { const value = await fn(); if (value) return value; } catch {}
    await pause(100);
  }
  throw new Error('server did not become ready');
}

async function fixture(entries, options) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-reload-'));
  const home = path.join(root, 'data');
  fs.mkdirSync(home);
  for (const name of ['server.mjs', 'update.mjs', 'lib', 'public']) fs.cpSync(path.join(APP, name), path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(home, 'session.json'), '{}');
  fs.writeFileSync(path.join(home, 'dashboard.json'), '{"memo":"keep"}');
  const gh = await mockUpdate(entries, options);
  const reservation = net.createServer();
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    cwd: root, windowsHide: true, stdio: 'ignore',
    env: { ...process.env, LARATALK_HOME: home, LARATALK_PORT: String(port), LARATALK_EXACT_PORT: '1', LARATALK_NO_BROWSER: '1', LARATALK_UPDATE_API: gh.api, LARATALK_UPDATE_TARBALL: gh.tarball },
  });
  const health = async () => {
    const res = await fetch(base + '/api/health', { signal: AbortSignal.timeout(500) });
    return res.ok ? res.json() : null;
  };
  await waitFor(health);
  return {
    root, home, base, gh, health,
    update: async (init = {}) => {
      const res = await fetch(base + '/api/local/update-and-reload', { method: 'POST', headers, ...init });
      return { status: res.status, data: await res.json() };
    },
    async close() {
      try { await fetch(base + '/api/local/shutdown', { method: 'POST', headers, signal: AbortSignal.timeout(800) }); } catch {}
      await pause(300);
      if (child.exitCode === null) child.kill();
      await gh.close();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

test('화면 업데이트: 로컬 보안·중복 실행 차단, 서버 유지, 재확인 시 최신', async () => {
  const app = await fixture([['public/index.html', '<title>new UI</title>']], { delay: 150 });
  try {
    const before = await app.health();
    assert.equal((await app.update({ headers: {} })).status, 403);
    assert.equal((await app.update({ headers: { ...headers, origin: 'https://evil.example' } })).status, 403);
    const first = app.update();
    await pause(60);
    assert.equal((await app.update()).status, 409);
    const result = await first;
    assert.equal(result.status, 200);
    assert.equal(result.data.status, 'updated');
    assert.equal(result.data.restart, false);
    assert.equal((await app.health()).instance, before.instance);
    assert.equal(await (await fetch(app.base)).text(), '<title>new UI</title>');
    assert.equal((await app.update()).data.status, 'current');
    assert.equal(app.gh.downloads(), 1);
  } finally { await app.close(); }
});

for (const name of ['server.mjs', 'lib/dashboard.mjs', 'public/lara-paths.js']) {
  test(`서버 업데이트: ${name} 변경 후 같은 포트 재시작·개인 데이터 보존`, async () => {
    const app = await fixture([[name, fs.readFileSync(path.join(APP, name), 'utf8') + '\n// updated\n']]);
    try {
      const before = await app.health();
      const result = await app.update();
      assert.equal(result.status, 200);
      assert.equal(result.data.restart, true);
      assert.equal(result.data.previousInstance, before.instance);
      const after = await waitFor(async () => { const h = await app.health(); return h && h.instance !== before.instance ? h : null; });
      assert.notEqual(after.pid, before.pid);
      assert.equal(after.port, before.port);
      assert.equal(fs.readFileSync(path.join(app.home, 'session.json'), 'utf8'), '{}');
      assert.equal(fs.readFileSync(path.join(app.home, 'dashboard.json'), 'utf8'), '{"memo":"keep"}');
      assert.equal((await app.update()).data.status, 'current');
    } finally { await app.close(); }
  });
}

test('다운로드 실패: 오류 응답 후 서버 유지, 다시 누르면 파일 다운로드 재시도', async () => {
  const app = await fixture([['public/index.html', '<title>retry</title>']], { failDownload: true });
  try {
    const before = await app.health();
    assert.equal((await app.update()).status, 502);
    assert.equal((await app.health()).instance, before.instance);
    assert.equal((await app.update()).data.status, 'updated');
    assert.equal(app.gh.downloads(), 2);
  } finally { await app.close(); }
});

function uiContext(responses) {
  const source = fs.readFileSync(path.join(APP, 'tools/partial-chat.js'), 'utf8');
  const start = source.indexOf('let laraUpdating = false;');
  const end = source.indexOf('/* ── 전송', start);
  const toasts = [];
  let reloads = 0;
  let calls = 0;
  const button = { setAttribute() {}, removeAttribute() {} };
  const ctx = vm.createContext({
    document: { getElementById: () => button },
    location: { reload: () => reloads++ },
    showToast: message => toasts.push(message),
    laraApi: async () => responses.update,
    fetch: async () => { calls++; return { ok: true, json: async () => responses.health.shift() }; },
    AbortSignal, Date, setTimeout: fn => { fn(); },
  });
  vm.runInContext(source.slice(start, end), ctx);
  return { run: () => vm.runInContext('laraUpdateAndReload()', ctx), toasts, button, reloads: () => reloads, calls: () => calls };
}

test('업데이트 화면: 최신·화면 변경·서버 변경에 따른 토스트와 새로고침', async () => {
  const current = uiContext({ update: { ok: true, data: { status: 'current' } } });
  await current.run();
  assert.equal(current.reloads(), 0);
  assert.ok(current.toasts.includes('이미 최신 버전이에요'));
  const ui = uiContext({ update: { ok: true, data: { status: 'updated', restart: false } } });
  await ui.run();
  assert.equal(ui.reloads(), 1);
  assert.equal(ui.calls(), 0);
  for (const app of ['raratalk-pc', 'laratalk-pc']) {
    const server = uiContext({ update: { ok: true, data: { status: 'updated', restart: true, previousInstance: 'old' } }, health: [{ app, instance: 'old' }, { app, instance: 'new' }] });
    await server.run();
    assert.equal(server.calls(), 2, '기존 서버의 health 성공은 재시작 완료로 보지 않는다');
    assert.equal(server.reloads(), 1);
    assert.ok(server.toasts.includes('업데이트 완료! 새로고침합니다'));
    assert.equal(server.button.disabled, false);
  }
  const error = uiContext({ update: { ok: false, data: { error: 'download failed' } } });
  await error.run();
  assert.equal(error.reloads(), 0);
  assert.ok(error.toasts.includes('download failed'));
});
