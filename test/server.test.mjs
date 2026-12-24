// 서버 통합 검증 (브라우저 없이): 로그인 유지 · SSE 중계 · 전송 · 카드 답변 · 보안 경계
//   node --test test/

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMockPickle } from './mock-pickle.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(fn, { timeout = 8000, step = 120, label = '조건' } = {}) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(step);
  }
  throw new Error(`${label} 대기 시간 초과: ${last && last.message ? last.message : JSON.stringify(last)}`);
}

async function startApp({ home, port, baseUrl, seedSession, extraEnv }) {
  if (seedSession) {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'session.json'), JSON.stringify(seedSession), 'utf8');
  }
  const child = spawn(process.execPath, [path.join(APP, 'server.mjs')], {
    cwd: APP,
    env: {
      ...process.env,
      LARATALK_HOME: home,
      LARATALK_PORT: String(port),
      LARATALK_BASE_URL: baseUrl,
      LARATALK_NO_BROWSER: '1',
      LARATALK_VERBOSE: '1',
      CODEX_HOME: path.join(home, 'codex-home'),
      OPENAI_API_KEY: '', CODEX_API_KEY: '',
      ...(extraEnv || {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d.toString()));
  child.stderr.on('data', (d) => (out += d.toString()));
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));

  const actual = await waitFor(
    async () => {
      for (let p = port; p < port + 6; p++) {
        try {
          const res = await fetch(`http://127.0.0.1:${p}/api/health`, { signal: AbortSignal.timeout(400) });
          if (res.ok) {
            const json = await res.json();
            if (json.app === 'raratalk-pc') return p;
          }
        } catch {}
      }
      return 0;
    },
    { timeout: 10000, label: '서버 기동' },
  );

  return {
    child,
    port: actual,
    base: `http://127.0.0.1:${actual}`,
    log: () => out,
    exited,
    async stop() {
      if (child.exitCode !== null) return;
      try {
        await fetch(`http://127.0.0.1:${actual}/api/local/shutdown`, { method: 'POST', headers: { 'x-laratalk': '1' } });
      } catch {}
      const code = await Promise.race([exited, sleep(3000).then(() => 'timeout')]);
      if (code === 'timeout') {
        child.kill('SIGKILL');
        return 'killed';
      }
      return code;
    },
  };
}

async function getJson(base, p, init) {
  const res = await fetch(base + p, init);
  let data = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, data };
}

/** 로컬 SSE 를 읽어 원하는 이벤트가 올 때까지 기다린다. */
async function readLocalEvents(base, wanted, timeoutMs = 4000) {
  const ctl = new AbortController();
  const res = await fetch(base + '/api/local/events', { signal: ctl.signal });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const seen = [];
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch {
        break;
      }
      const { done, value } = chunk;
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop();
      for (const part of parts) {
        const ev = /^event: (.+)$/m.exec(part);
        const data = /^data: (.+)$/m.exec(part);
        if (!ev) continue;
        const item = { event: ev[1], data: data ? JSON.parse(data[1]) : null };
        seen.push(item);
        if (wanted(item)) {
          try {
            await reader.cancel();
          } catch {}
          return { events: seen, match: item };
        }
      }
    }
    return { events: seen, match: null };
  } finally {
    try {
      await reader.cancel();
    } catch {}
    ctl.abort();
  }
}

test('로그인 세션 유지 → 자동 갱신 → 대화방 연결 → 기록 로드', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-e2e-'));
  const app = await startApp({
    home,
    port: 48900,
    baseUrl: mock.baseUrl,
    seedSession: { login_session_token: 'ls_mock_1', room_id: 'mock-room', user_id: 'user-live-test' },
  });
  try {
    const state = await waitFor(
      async () => {
        const r = await getJson(app.base, '/api/local/state');
        return r.data && r.data.phase === 'connected' ? r.data : null;
      },
      { label: '연결' },
    );
    assert.equal(state.room.id, 'mock-room');
    assert.equal(state.me.display_name, '김민수');
    assert.equal(mock.state.refreshes, 1, '시작할 때 세션을 한 번 갱신해야 한다');
    assert.equal(mock.state.token, 'ls_mock_2');

    const saved = JSON.parse(fs.readFileSync(path.join(home, 'session.json'), 'utf8'));
    assert.equal(saved.login_session_token, 'ls_mock_2', '갱신된 리프레시 토큰을 즉시 저장해야 한다');
    assert.ok(!JSON.stringify(state).includes('eyJ'), '화면으로 가는 상태에 토큰이 없어야 한다');

    const hist = await getJson(app.base, '/api/local/history');
    assert.equal(hist.status, 200);
    assert.ok(hist.data.messages.length >= 3);
    assert.equal(hist.data.messages[0].role, 'user');
    assert.ok(hist.data.messages.some((m) => m.role === 'agent_request'));
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('실시간 수신(SSE 중계) · 메시지 전송 · 카드 답변', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-e2e-'));
  const app = await startApp({
    home,
    port: 48910,
    baseUrl: mock.baseUrl,
    seedSession: { login_session_token: 'ls_mock_1', room_id: 'mock-room' },
  });
  try {
    await waitFor(async () => (await getJson(app.base, '/api/local/state')).data.phase === 'connected', { label: '연결' });

    // 1) 라라 쪽에서 새 메시지가 생기면 로컬 SSE 로 1초 안쪽에 와야 한다
    const listening = readLocalEvents(app.base, (e) => e.event === 'chat' && e.data && e.data.kind === 'assistant' && /실시간/.test(e.data.text || ''), 5000);
    await sleep(300);
    const t0 = Date.now();
    await fetch(mock.baseUrl + '/__mock/emit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'assistant', id: 'live-1', text: '<bubble>실시간으로 도착한 답장이에요.</bubble>' }),
    });
    const got = await listening;
    const elapsed = Date.now() - t0;
    assert.ok(got.match, '로컬 SSE 로 chat 이벤트가 와야 한다: ' + JSON.stringify(got.events.map((e) => e.event)));
    assert.ok(elapsed < 2000, `체감 실시간(2초 이내) 이어야 한다 (실제 ${elapsed}ms)`);

    // 2) 보내기
    const sent = await getJson(app.base, '/api/local/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-laratalk': '1' },
      body: JSON.stringify({ text: '내일 오전 상담 일정 잡아 줘', client_msg_id: 'c-1' }),
    });
    assert.equal(sent.status, 200);
    assert.equal(sent.data.ok, true);
    assert.equal(mock.state.sent.length, 1);
    assert.equal(mock.state.sent[0].text, '내일 오전 상담 일정 잡아 줘');
    assert.equal(mock.state.sent[0].client_msg_id, 'c-1');

    // 3) 카드 답변
    const ans = await getJson(app.base, '/api/local/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-laratalk': '1' },
      body: JSON.stringify({ request_id: 'req-choice-1', action: 'answered', option_id: 'opt-1' }),
    });
    assert.equal(ans.status, 200);
    assert.equal(ans.data.ok, true);
    assert.equal(mock.state.answers.length, 1);
    assert.equal(mock.state.answers[0].body.option_id, 'opt-1');
    assert.equal(mock.state.answers[0].body.in_call, false);

    // 4) 첨부 중계
    const img = await fetch(app.base + '/api/local/attachment?path=' + encodeURIComponent('attachments/2026-12-09/a.png'));
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.ok((await img.arrayBuffer()).byteLength > 10);
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('첨부 중계: downloads/·work/·browser/·sheets/ 그림도 보내고 폴더 밖은 400', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-att-'));
  const app = await startApp({
    home,
    port: 48935,
    baseUrl: mock.baseUrl,
    seedSession: { login_session_token: 'ls_mock_1', room_id: 'mock-room', user_id: 'user-live-test' },
  });
  try {
    await waitFor(
      async () => {
        const r = await getJson(app.base, '/api/local/state');
        return r.data && r.data.phase === 'connected' ? r.data : null;
      },
      { label: '연결' },
    );

    // 라라가 만든 그림은 attachments/ 밖(downloads · work · browser · sheets)에 있다.
    const ok = [
      'attachments/2026-12-10/a.png',
      'downloads/lao-baby-tiger-2026-12-10.png',
      'work/laratalk-pc/스크린샷.png',
      'browser/2026-12-10/화면.png',
      'sheets/견적표.csv',
    ];
    for (const p of ok) {
      const res = await fetch(app.base + '/api/local/attachment?path=' + encodeURIComponent(p));
      assert.equal(res.status, 200, `허용해야 한다: ${p}`);
      assert.equal(res.headers.get('content-type'), 'image/png');
      assert.ok((await res.arrayBuffer()).byteLength > 10);
    }
    // 피클 서버로는 적힌 경로 그대로 나간다
    assert.deepEqual(
      mock.state.attachmentPaths.slice(-ok.length),
      ok.map((p) => p.split('/').map((seg) => encodeURIComponent(seg)).join('/')),
      '경로가 조각마다 인코딩되어 그대로 중계된다',
    );

    // 폴더 밖 · 절대경로 · 다른 스킴 · 허용 밖 폴더는 서버에서 막는다
    const bad = [
      '',
      '../secret.png',
      'downloads/../../etc/passwd',
      '/etc/passwd',
      'C:\\Windows\\win.ini',
      'http://evil.test/a.png',
      'memory/SOUL.md',
      'handoffs/x/plan.md',
    ];
    const before = mock.state.attachmentPaths.length;
    for (const p of bad) {
      const r = await getJson(app.base, '/api/local/attachment?path=' + encodeURIComponent(p));
      assert.equal(r.status, 400, `막아야 한다: ${JSON.stringify(p)}`);
      assert.equal(r.data.error, 'bad path');
    }
    assert.equal(mock.state.attachmentPaths.length, before, '막힌 경로는 피클로 나가지 않는다');
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('라라 답장의 inline_images·inline_files 표가 화면까지 그대로 온다', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-inline-'));
  const app = await startApp({
    home,
    port: 48937,
    baseUrl: mock.baseUrl,
    seedSession: { login_session_token: 'ls_mock_1', room_id: 'mock-room', user_id: 'user-live-test' },
  });
  try {
    await waitFor(
      async () => {
        const r = await getJson(app.base, '/api/local/state');
        return r.data && r.data.phase === 'connected' ? r.data : null;
      },
      { label: '연결' },
    );
    // 라라가 downloads/ 그림을 말풍선에 적으면 피클이 첨부로 저장하고 표를 붙여 준다.
    await fetch(mock.baseUrl + '/__mock/emit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        role: 'assistant',
        id: 'inline-1',
        text: '<bubble>![아기맹수 라오](downloads/lao-baby-tiger-2026-12-10.png)</bubble>',
        inline_images: { 'downloads/lao-baby-tiger-2026-12-10.png': 'attachments/2026-12-10/lao-baby-tiger-8a1f.png' },
      }),
    });
    const got = await waitFor(
      async () => {
        const r = await getJson(app.base, '/api/local/history');
        const items = (r.data && r.data.messages) || [];
        return items.find((x) => x.id === 'inline-1') || null;
      },
      { label: '기록 반영' },
    );
    assert.deepEqual(got.inline_images, {
      'downloads/lao-baby-tiger-2026-12-10.png': 'attachments/2026-12-10/lao-baby-tiger-8a1f.png',
    });
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('첨부 중계: 25MB가 넘는 동영상도 팝업 재생용으로 끝까지 흘려보낸다', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-vid-'));
  const app = await startApp({
    home,
    port: 48937,
    baseUrl: mock.baseUrl,
    seedSession: { login_session_token: 'ls_mock_1', room_id: 'mock-room', user_id: 'user-live-test' },
  });
  try {
    await waitFor(
      async () => {
        const r = await getJson(app.base, '/api/local/state');
        return r.data && r.data.phase === 'connected' ? r.data : null;
      },
      { label: '연결' },
    );
    const path = 'attachments/2026-12-11/92458-fd37881759b747879d40b05330aa8ba7.mp4';
    const res = await fetch(app.base + '/api/local/attachment?path=' + encodeURIComponent(path));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'video/mp4');
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(body.length, 26 * 1024 * 1024, '25MB 를 넘어도 잘리지 않고 전부 온다');
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('세션이 죽으면 로그아웃 상태로 되돌리고 저장된 세션을 지운다', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-e2e-'));
  const app = await startApp({
    home,
    port: 48920,
    baseUrl: mock.baseUrl,
    seedSession: { login_session_token: 'ls_dead', room_id: 'mock-room' },
  });
  try {
    const state = await waitFor(
      async () => {
        const r = await getJson(app.base, '/api/local/state');
        return r.data && r.data.phase === 'signed_out' ? r.data : null;
      },
      { label: '로그아웃 상태' },
    );
    assert.match(state.error || '', /로그인 세션이 끝났어요/);
    assert.equal(fs.existsSync(path.join(home, 'session.json')), false);
    const send = await getJson(app.base, '/api/local/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-laratalk': '1' },
      body: JSON.stringify({ text: '안녕' }),
    });
    assert.equal(send.status, 409);
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('로그인 전: 연결 필요 상태 · 카카오 로그인 시작 · 잘못된 붙여넣기 거부', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-e2e-'));
  const app = await startApp({ home, port: 48930, baseUrl: mock.baseUrl });
  try {
    const state = await waitFor(
      async () => {
        const r = await getJson(app.base, '/api/local/state');
        return r.data && r.data.phase === 'signed_out' ? r.data : null;
      },
      { label: '로그인 필요' },
    );
    assert.equal(state.has_session, false);
    assert.equal(state.room, null);

    const started = await getJson(app.base, '/api/auth/kakao/start', {
      method: 'POST',
      headers: { 'x-laratalk': '1' },
    });
    assert.equal(started.status, 200);
    assert.match(started.data.url, /^https:\/\/kauth\.kakao\.com\/oauth\/authorize\?/);
    assert.ok(started.data.url.includes('code_challenge_method=S256'));

    const waiting = await getJson(app.base, '/api/auth/status');
    assert.equal(waiting.data.auth_waiting, true);

    const bad = await getJson(app.base, '/api/auth/kakao/paste', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-laratalk': '1' },
      body: JSON.stringify({ text: 'https://example.com?code=x' }),
    });
    assert.equal(bad.status, 502);
    assert.match(bad.data.error, /리다이렉트 주소/);

    const after = await getJson(app.base, '/api/local/state');
    assert.match(after.data.error, /리다이렉트 주소/);
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('로컬 서버 경계: 다른 이름의 호스트·다른 출처·헤더 없는 POST 는 거부', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-e2e-'));
  const app = await startApp({ home, port: 48940, baseUrl: mock.baseUrl });
  try {
    await waitFor(async () => (await getJson(app.base, '/api/local/state')).data.phase, { label: '기동' });

    // Host 가 다르면(DNS 재바인딩) 거부
    const badHost = await new Promise((resolve) => {
      const req = http.request(
        { host: '127.0.0.1', port: app.port, path: '/api/local/state', headers: { host: 'evil.example.com' } },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on('error', () => resolve(0));
      req.end();
    });
    assert.equal(badHost, 403);

    // 다른 사이트에서 보낸 것처럼 Origin 이 붙으면 거부
    const badOrigin = await fetch(app.base + '/api/local/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-laratalk': '1', origin: 'https://evil.example.com' },
      body: JSON.stringify({ text: 'x' }),
    });
    assert.equal(badOrigin.status, 403);

    // 화면 밖(다른 사이트의 폼)에서 온 POST 는 x-laratalk 헤더가 없어 거부
    const noHeader = await fetch(app.base + '/api/local/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(noHeader.status, 403);
    assert.equal((await getJson(app.base, '/api/health')).data.app, 'raratalk-pc');
    for (const name of ['x-raratalk', 'x-laratalk']) {
      const accepted = await fetch(app.base + '/api/auth/logout', { method: 'POST', headers: { [name]: '1' } });
      assert.equal(accepted.status, 200, `${name} 단독 요청도 허용`);
      const invalid = await fetch(app.base + '/api/auth/logout', { method: 'POST', headers: { [name]: '0' } });
      assert.equal(invalid.status, 403, `${name} 값 검증 유지`);
      const crossOrigin = await fetch(app.base + '/api/auth/logout', { method: 'POST', headers: { [name]: '1', origin: 'https://evil.example.com' } });
      assert.equal(crossOrigin.status, 403, `${name} 에도 출처 검증 유지`);
    }
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('이벤트 줄기가 끊겨도 스스로 다시 연결하고 놓친 메시지를 채운다', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-e2e-'));
  const app = await startApp({
    home,
    port: 48915,
    baseUrl: mock.baseUrl,
    seedSession: { login_session_token: 'ls_mock_1', room_id: 'mock-room' },
  });
  try {
    await waitFor(async () => (await getJson(app.base, '/api/local/state')).data.phase === 'connected', { label: '연결' });
    await waitFor(async () => mock.state.sseClients.size > 0, { label: '이벤트 줄기' });

    // 줄기를 끊고, 그 사이에 생긴 메시지는 delta 로 채워져야 한다
    await fetch(mock.baseUrl + '/__mock/drop', { method: 'POST' });
    await sleep(200);
    await fetch(mock.baseUrl + '/__mock/emit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'assistant', id: 'missed-1', text: '<bubble>끊긴 사이에 도착한 글</bubble>' }),
    });

    const listening = readLocalEvents(app.base, (e) => e.event === 'items' && (e.data.items || []).some((it) => /끊긴 사이에 도착한 글/.test(it.text || '')), 8000);
    const got = await listening;
    assert.ok(got.match, '다시 연결하면서 놓친 메시지를 보내야 한다: ' + JSON.stringify(got.events.map((e) => e.event)));

    const state = await waitFor(
      async () => {
        const r = await getJson(app.base, '/api/local/state');
        return r.data && r.data.stream === 'open' ? mock.state.sseClients.size : 0;
      },
      { timeout: 10000, label: '재연결' },
    );
    assert.ok(state > 0);
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('포트가 사용 중이면 다음 빈 포트로 옮겨 간다', async () => {
  const blocker = http.createServer((req, res) => {
    res.writeHead(200);
    res.end('not-laratalk');
  });
  await new Promise((r) => blocker.listen(48980, '127.0.0.1', r));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-port-'));
  const app = await startApp({ home, port: 48980 });
  try {
    assert.notEqual(app.port, 48980, '이미 쓰는 포트를 그대로 쓰면 안 된다');
    const rt = JSON.parse(fs.readFileSync(path.join(home, 'runtime.json'), 'utf8'));
    assert.equal(Number(rt.port), app.port, '실제 포트를 기록해 둬야 launch/종료가 찾는다');
  } finally {
    await app.stop();
    await new Promise((r) => blocker.close(r));
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('카카오 콜백이 URL 스킴 프로세스에서 로컬 서버로 전달된다', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-cb-'));
  const app = await startApp({ home, port: 48985, baseUrl: mock.baseUrl });
  try {
    await waitFor(async () => (await getJson(app.base, '/api/local/state')).data.phase === 'signed_out', { label: '기동' });
    await getJson(app.base, '/api/auth/kakao/start', { method: 'POST', headers: { 'x-laratalk': '1' } });

    // 레지스트리에 등록되는 명령과 같은 모양으로 콜백 프로세스를 실행한다
    const child = spawn(process.execPath, [path.join(APP, 'callback.mjs'), '--scheme-forward', String(app.port), 'https://example.com/?code=x'], {
      cwd: APP,
    });
    const code = await new Promise((r) => child.on('exit', r));
    assert.equal(code, 0);

    const after = await waitFor(
      async () => {
        const r = await getJson(app.base, '/api/local/state');
        return (r.data && /리다이렉트 주소/.test(r.data.error || '')) ? r.data : null;
      },
      { label: '콜백 처리' },
    );
    assert.equal(after.auth_waiting, true, '잘못된 콜백 뒤에도 붙여넣기로 다시 마칠 수 있게 기다림 상태를 남긴다');
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('종료 요청으로 서버가 스스로 끝난다', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-e2e-'));
  const app = await startApp({ home, port: 48950 });
  const code = await app.stop();
  assert.notEqual(code, 'killed');
  fs.rmSync(home, { recursive: true, force: true });
});

/* ── 첨부·요약판 ────────────────────────────────────────────────────────── */

test('아이콘: /favicon.ico · /icon.png 를 assets 의 가족 일러스트로 보낸다', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-icon-'));
  const app = await startApp({ home, port: 48960 });
  try {
    const ico = path.join(APP, 'assets', 'laratalk.ico');
    const cases = [
      ['/favicon.ico', 'image/x-icon', ico],
      ['/icon.png', 'image/png', path.join(APP, 'assets', 'laratalk-icon.png')],
      ['/icon-512.png', 'image/png', path.join(APP, 'assets', 'laratalk-icon.png')],
      ['/icon-192.png', 'image/png', path.join(APP, 'assets', 'laratalk-icon-192.png')],
      ['/apple-touch-icon.png', 'image/png', path.join(APP, 'assets', 'laratalk-icon-180.png')],
      ['/assets/laratalk.ico', 'image/x-icon', ico],
    ];
    for (const [p, type, file] of cases) {
      const res = await fetch(app.base + p);
      assert.equal(res.status, 200, p);
      assert.equal(res.headers.get('content-type'), type, p);
      const got = Buffer.from(await res.arrayBuffer());
      assert.ok(got.equals(fs.readFileSync(file)), `${p} 는 ${path.basename(file)} 과 같은 파일`);
    }

    // 화면(HTML)도 아이콘을 가리킨다 — Edge/Chrome --app 창의 탭·창 아이콘이 이걸 쓴다
    const html = await (await fetch(app.base + '/')).text();
    assert.ok(html.includes('href="/favicon.ico"'));
    assert.ok(html.includes('href="/apple-touch-icon.png"'));

    // 없거나 폴더 밖을 가리키면 그대로 막힌다
    assert.equal((await fetch(app.base + '/icon-999.png')).status, 404);
    assert.equal((await fetch(app.base + '/assets/%2e%2e/server.mjs')).status, 404);
    assert.equal((await fetch(app.base + '/assets/none.ico')).status, 404);
  } finally {
    await app.stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAJUlEQVR42mP8z8Dwn4GBgYGJgYGBgYGBgYGBgYGBgYGBgYEBAG9RA/8AAAAASUVORK5CYII=',
  'base64',
);

test('첨부: 올리기 → 입력창 대기 → 전송 직전 풀기 · 형식·크기 거부', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-att-'));
  const app = await startApp({
    home,
    port: 48995,
    baseUrl: mock.baseUrl,
    seedSession: { login_session_token: 'ls_mock_1', room_id: 'mock-room' },
  });
  const H = { 'x-laratalk': '1' };
  try {
    await waitFor(async () => (await getJson(app.base, '/api/local/state')).data.phase === 'connected', { label: '연결' });

    // 1) 그림 올리기
    const up = await fetch(app.base + '/api/local/upload?filename=' + encodeURIComponent('견적서 메모.png'), {
      method: 'POST',
      headers: { ...H, 'content-type': 'image/png' },
      body: TINY_PNG,
    });
    const upJson = await up.json();
    assert.equal(up.status, 200, JSON.stringify(upJson));
    assert.equal(upJson.ok, true);
    assert.match(upJson.ref, /^attachments\/.+\.png$/);
    assert.ok(upJson.upload_id, 'upload_id 를 돌려준다');
    assert.equal(upJson.size, TINY_PNG.length);
    assert.equal(upJson.kind, 'image');
    assert.equal(mock.state.uploads.length, 1);
    assert.equal(mock.state.uploads[0].bytes, TINY_PNG.length, '파일 본문이 그대로 올라가야 한다');
    assert.equal(mock.state.uploads[0].app_headers, false, '업로드는 앱 식별 헤더 없이 토큰만');
    assert.equal(mock.state.pending.size, 1, '입력창 대기로 등록된다');

    // 2) 받지 않는 형식·빈 파일
    const mov = await fetch(app.base + '/api/local/upload?filename=clip.mov', { method: 'POST', headers: { ...H, 'content-type': 'video/quicktime' }, body: TINY_PNG });
    assert.equal(mov.status, 415);
    const empty = await fetch(app.base + '/api/local/upload?filename=blank.png', { method: 'POST', headers: { ...H, 'content-type': 'image/png' }, body: Buffer.alloc(0) });
    assert.equal(empty.status, 400);
    assert.equal(mock.state.uploads.length, 1, '거부된 파일은 서버로 가지 않는다');

    // 3) 화면 밖에서 보낸 POST 는 헤더가 없어 거부
    const noHeader = await fetch(app.base + '/api/local/upload?filename=a.png', { method: 'POST', headers: { 'content-type': 'image/png' }, body: TINY_PNG });
    assert.equal(noHeader.status, 403);

    // 3b) 압축(zip)·코드(py) 파일도 올릴 수 있다
    const zipUp = await fetch(app.base + '/api/local/upload?filename=' + encodeURIComponent('견적모음.zip'), {
      method: 'POST',
      headers: { ...H, 'content-type': 'application/zip' },
      body: Buffer.from('PK\u0003\u0004zip'),
    });
    const zipJson = await zipUp.json();
    assert.equal(zipUp.status, 200, JSON.stringify(zipJson));
    assert.equal(zipJson.mime, 'application/zip');
    assert.equal(zipJson.kind, 'file');
    const pyUp = await fetch(app.base + '/api/local/upload?filename=crawler.py', {
      method: 'POST',
      headers: { ...H, 'content-type': 'text/plain' },
      body: Buffer.from('print(1)\n'),
    });
    const pyJson = await pyUp.json();
    assert.equal(pyUp.status, 200, JSON.stringify(pyJson));
    assert.equal(pyJson.mime, 'text/plain');
    assert.match(pyJson.ref, /^attachments\/.+\.py$/);
    assert.equal(mock.state.uploads.length, 3, '압축·코드도 서버까지 올라간다');
    for (const id of [zipJson.upload_id, pyJson.upload_id]) {
      await getJson(app.base, '/api/local/upload/release', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...H },
        body: JSON.stringify({ upload_id: id }),
      });
    }
    assert.equal(mock.state.pending.size, 1, '대기 줄은 원래 한 개로 돌아온다');

    // 4) 첨부만 있는 메시지 전송
    const sent = await getJson(app.base, '/api/local/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...H },
      body: JSON.stringify({ text: '', client_msg_id: 'c-att-1', attachments: [{ ref: upJson.ref, upload_id: upJson.upload_id }] }),
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    assert.equal(mock.state.sent.length, 1);
    assert.deepEqual(mock.state.sent[0].attachments, [upJson.ref], '첨부 경로가 메시지에 실린다');
    assert.equal(mock.state.pending.size, 0, '보내기 직전에 입력창 대기를 풀어야 한다');
    assert.equal(mock.state.released[mock.state.released.length - 1], upJson.upload_id, '보낸 첨부의 대기를 풀어야 한다');

    // 5) 잘못된 경로·빈 메시지
    const badRef = await getJson(app.base, '/api/local/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...H },
      body: JSON.stringify({ text: '', attachments: ['../../etc/passwd'] }),
    });
    assert.equal(badRef.status, 400);
    const nothing = await getJson(app.base, '/api/local/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...H },
      body: JSON.stringify({ text: '   ' }),
    });
    assert.equal(nothing.status, 400);

    // 6) 첨부를 빼면 대기도 풀린다
    const up2 = (await (await fetch(app.base + '/api/local/upload?filename=cancel.png', { method: 'POST', headers: { ...H, 'content-type': 'image/png' }, body: TINY_PNG })).json());
    assert.equal(mock.state.pending.size, 1);
    const rel = await getJson(app.base, '/api/local/upload/release', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...H },
      body: JSON.stringify({ upload_id: up2.upload_id }),
    });
    assert.equal(rel.status, 200);
    assert.equal(mock.state.pending.size, 0);
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('요약판: 빈 채로 시작 → 채우면 저장 → 새로 읽어도 유지 · SSE 로도 알린다', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-dash-'));
  const app = await startApp({ home, port: 48996, baseUrl: mock.baseUrl });
  const H = { 'content-type': 'application/json', 'x-laratalk': '1' };
  const d0 = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const today = `${d0.getFullYear()}-${pad(d0.getMonth() + 1)}-${pad(d0.getDate())}`;
  try {
    const first = await getJson(app.base, '/api/local/dashboard');
    assert.equal(first.status, 200);
    const doc = first.data.dashboard;
    assert.deepEqual(doc.events, [], '처음에는 개인 일정이 없다');
    assert.deepEqual(doc.tasks, []);
    assert.deepEqual(doc.leads, []);
    assert.equal(first.data.summary.next, null);
    assert.equal(fs.existsSync(path.join(home, 'dashboard.json')), true, '파일로 남긴다');

    // 화면에서 직접 적은 것처럼 오늘 일정·할 일·리드를 채운다
    const filled = await getJson(app.base, '/api/local/dashboard', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        events: [{ date: today, time: '17:00', title: '차량 인도' }],
        tasks: [{ text: '서류 챙기기', due: today }],
        leads: [{ handle: '@sample_lead', note: '답장 대기' }],
      }),
    });
    assert.equal(filled.status, 200);
    assert.equal(filled.data.dashboard.events.length, 1);
    assert.equal(filled.data.dashboard.tasks.length, 1);
    assert.equal(filled.data.dashboard.leads[0].handle, '@sample_lead');

    // 다른 곳(라라·다른 창)이 바뀌면 SSE 로 알린다
    const listening = readLocalEvents(app.base, (e) => e.event === 'dashboard' && (e.data.tasks || []).some((t) => t.done), 5000);
    await sleep(250);
    const tasks = filled.data.dashboard.tasks.map((t) => ({ ...t, done: true }));
    const posted = await getJson(app.base, '/api/local/dashboard', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ dashboard: { tasks } }),
    });
    assert.equal(posted.status, 200);
    assert.equal(posted.data.dashboard.tasks[0].done, true);
    assert.equal(posted.data.dashboard.events.length, 1, '일부만 보내도 나머지는 그대로');
    const got = await listening;
    assert.ok(got.match, 'SSE dashboard 이벤트가 와야 한다: ' + JSON.stringify(got.events.map((e) => e.event)));

    // 메모만 갱신
    await getJson(app.base, '/api/local/dashboard', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ note: '오후 5시 인도 전 세차 확인' }),
    });
    // 외부 프로그램이 통째로 밀어 넣기
    const replaced = await getJson(app.base, '/api/local/dashboard', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        replace: true,
        dashboard: {
          events: [{ date: '2026-12-10', time: '18:00', title: '지인 상담' }],
          tasks: [],
          leads: [{ handle: '@sample_lead', note: 'DM 회신 대기' }],
          note: '외부에서 갱신',
        },
      }),
    });
    assert.equal(replaced.status, 200);

    // 서버를 다시 읽어도 파일에서 그대로
    const again = await getJson(app.base, '/api/local/dashboard');
    assert.equal(again.data.dashboard.events.length, 1);
    assert.equal(again.data.dashboard.note, '외부에서 갱신');
    const onDisk = JSON.parse(fs.readFileSync(path.join(home, 'dashboard.json'), 'utf8'));
    assert.equal(onDisk.events.length, 1);
    assert.equal(onDisk.leads[0].note, 'DM 회신 대기');
    assert.equal(onDisk.tasks.length, 0);

    // 화면 밖 POST 는 거부
    const noHeader = await fetch(app.base + '/api/local/dashboard', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ note: '남의 요청' }),
    });
    assert.equal(noHeader.status, 403);
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/* =====================================================================
   🛠️ PC 작업(코덱스) — 이 PC의 codex CLI 를 불러 일을 시키는 흐름
   진짜 코덱스는 부르지 않는다. 시험용 가짜 `codex` 스크립트를 만들어
   설치 확인 · 실행 · 로그 수집 · 중지 · 보안 경계를 검증한다.
   ===================================================================== */

const FAKE_CODEX = `#!${process.execPath}
const args = process.argv.slice(2);
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
if (args[0] === '--version') { console.log('codex-cli 9.9.9'); process.exit(0); }
if (args[0] === 'exec' && args.includes('--help')) {
  console.log('Usage: codex exec [OPTIONS] [PROMPT]\\n  --json  --cd  --sandbox  --skip-git-repo-check');
  process.exit(0);
}
if (args[0] === 'exec') {
  let input = '';
  process.stdin.on('data', (d) => (input += d));
  process.stdin.on('end', () => {
    if (input.includes('느리게')) {
      // 중지 시험: 결과를 내지 않고 기다린다.
      setTimeout(() => { say({ type: 'turn.completed' }); process.exit(0); }, 60000);
      return;
    }
    if (input.includes('실패해')) {
      say({ type: 'turn.failed', error: { message: '일부러 실패' } });
      process.exit(3);
    }
    say({ type: 'thread.started' });
    say({ type: 'turn.started' });
    say({ type: 'item.started', item: { type: 'command_execution', command: 'ls' } });
    say({ type: 'item.completed', item: { type: 'command_execution', command: 'ls', aggregated_output: 'a.txt', exit_code: 0 } });
    say({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'a.txt' }] } });
    say({ type: 'item.completed', item: { type: 'agent_message', text: '받은 지시: ' + input.trim() } });
    say({ type: 'turn.completed', usage: { input_tokens: 120, output_tokens: 7 } });
    setTimeout(() => process.exit(0), 20);
  });
  return;
}
process.exit(2);
`;

async function startFakeCodex(dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(dir, 'codex.cjs'), FAKE_CODEX, 'utf8');
    const file = path.join(dir, 'codex.cmd');
    fs.writeFileSync(file, `@echo off\r\n"${process.execPath}" "%~dp0\\codex.cjs" %*\r\n`, 'utf8');
    return file;
  }
  const file = path.join(dir, 'codex');
  fs.writeFileSync(file, FAKE_CODEX, 'utf8');
  fs.chmodSync(file, 0o755);
  return file;
}

test('PC 작업(코덱스): 설치 확인 → 실행 → 로그·결과 → 최근 폴더', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-cx-'));
  const fake = await startFakeCodex(path.join(base, 'bin'));
  const work = path.join(base, 'project');
  fs.mkdirSync(work, { recursive: true });
  const home = path.join(base, 'lt');
  // PATH 끝에 두어 나중에 지워도 다른 테스트에 영향이 없게(가짜 codex 가 진짜보다 앞서지 않게)
  const app = await startApp({ home, port: 49300, extraEnv: { LARATALK_CODEX_PATH: fake } });
  const H = { 'x-laratalk': '1', 'content-type': 'application/json' };
  try {
    // ① 설치 확인
    const st = await getJson(app.base, '/api/codex/status?refresh=1');
    assert.equal(st.status, 200);
    assert.equal(st.data.installed, true, '가짜 codex 를 찾아야 한다');
    assert.equal(st.data.version, 'codex-cli 9.9.9');
    assert.equal(st.data.path, fake);
    assert.equal(st.data.exec.json, true, '--json 지원 여부를 --help 로 확인한다');
    assert.equal(st.data.auth.state, 'missing', 'auth.json 이 없으면 로그인이 필요하다고 알린다');
    assert.ok(Array.isArray(st.data.folders), '빠른 선택 폴더');

    // ② 폴더가 없으면 실행하지 않는다
    const noFolder = await getJson(app.base, '/api/codex/run', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ folder: path.join(base, 'nope'), prompt: '안녕' }),
    });
    assert.equal(noFolder.status, 400);
    assert.ok(noFolder.data.error.includes('찾지 못했어요'));

    // ③ 지시가 비면 실행하지 않는다
    const noPrompt = await getJson(app.base, '/api/codex/run', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ folder: work, prompt: '   ' }),
    });
    assert.equal(noPrompt.status, 400);

    // ④ 화면 밖(헤더 없는) 실행 요구는 막는다
    const noHeader = await fetch(app.base + '/api/codex/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ folder: work, prompt: '안녕' }),
    });
    assert.equal(noHeader.status, 403);

    // ⑤ SSE 로 진행 로그가 흐르는지 먼저 듣고, 실행한다
    const listening = readLocalEvents(app.base, (e) => e.event === 'codex-log' && (e.data.lines || []).some((l) => l.kind === 'msg'), 8000);
    await sleep(200);
    const ran = await getJson(app.base, '/api/codex/run', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ folder: work, prompt: '파일 개수 알려 줘', mode: 'edit' }),
    });
    assert.equal(ran.status, 200, JSON.stringify(ran.data));
    assert.equal(ran.data.ok, true);
    assert.equal(ran.data.job.state, 'running');
    assert.equal(ran.data.job.folder, work);
    assert.equal(ran.data.job.mode, 'edit');

    const done = await waitFor(
      async () => {
        const j = await getJson(app.base, '/api/codex/job?since=0');
        return j.data.job && j.data.job.state !== 'running' ? j.data : null;
      },
      { timeout: 15000, label: '코덱스 작업 종료' },
    );
    assert.equal(done.job.state, 'done');
    assert.equal(done.job.exit_code, 0);
    assert.equal(done.job.final, '받은 지시: 파일 개수 알려 줘', '지시는 stdin 으로 전달된다');
    const kinds = done.lines.map((l) => l.kind);
    assert.ok(kinds.includes('cmd'), '실행한 명령을 보여 준다');
    assert.ok(kinds.includes('file'), '고친 파일을 보여 준다');
    assert.ok(kinds.includes('msg'), '코덱스 답변을 보여 준다');
    assert.ok(done.lines.some((l) => l.text.includes('작업 폴더: ' + work)), '어느 폴더에서 일했는지 남긴다');
    assert.ok(done.job.summary.includes('파일 개수 알려 줘'), '라라에게 전달할 요약이 있다');
    assert.ok(done.job.summary.includes('완료'));

    const sse = await listening;
    assert.ok(sse.match, 'SSE codex-log 이 와야 한다: ' + JSON.stringify(sse.events.map((e) => e.event)));

    // ⑥ 최근 폴더에 남는다
    const st2 = await getJson(app.base, '/api/codex/status');
    assert.ok((st2.data.recents || []).includes(work), '최근에 쓴 폴더를 기억한다');
    assert.ok(st2.data.job && st2.data.job.state === 'done', '마지막 작업 상태를 함께 준다');
  } finally {
    await app.stop();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('PC 작업(코덱스): 실패·중지 — 상태와 이유를 남긴다', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-cx2-'));
  const fake = await startFakeCodex(path.join(base, 'bin'));
  const work = path.join(base, 'project');
  fs.mkdirSync(work, { recursive: true });
  const home = path.join(base, 'lt');
  const app = await startApp({ home, port: 49400, extraEnv: { LARATALK_CODEX_PATH: fake } });
  const H = { 'x-laratalk': '1', 'content-type': 'application/json' };
  try {
    // 실패는 실패로 남고, 코덱스가 한 말을 그대로 보여 준다
    await getJson(app.base, '/api/codex/run', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ folder: work, prompt: '일부러 실패해 줘', mode: 'read' }),
    });
    const failed = await waitFor(
      async () => {
        const j = await getJson(app.base, '/api/codex/job?since=0');
        return j.data.job && j.data.job.state !== 'running' ? j.data.job : null;
      },
      { timeout: 15000, label: '실패 종료' },
    );
    assert.equal(failed.state, 'failed');
    assert.equal(failed.exit_code, 3);
    assert.equal(failed.mode, 'read', '읽기만 모드는 그대로 전달된다');
    assert.ok(String(failed.error || '').includes('3'), '종료 코드를 알려 준다');

    // 오래 걸리는 작업은 [중지]로 끝낸다
    const running = await getJson(app.base, '/api/codex/run', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ folder: work, prompt: '느리게 해 줘' }),
    });
    assert.equal(running.status, 200);
    await sleep(400);
    const stopped = await getJson(app.base, '/api/codex/stop', { method: 'POST', headers: H, body: '{}' });
    assert.equal(stopped.status, 200);
    assert.equal(stopped.data.stopped, true);
    const after = await waitFor(
      async () => {
        const j = await getJson(app.base, '/api/codex/job?since=0');
        return j.data.job && j.data.job.id === running.data.job.id && j.data.job.state === 'stopped' ? j.data.job : null;
      },
      { timeout: 10000, label: '중지 반영' },
    );
    assert.equal(after.state, 'stopped');
    // 중지 뒤에는 새 작업을 받는다
    const again = await getJson(app.base, '/api/codex/run', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ folder: work, prompt: '다시 해 줘' }),
    });
    assert.equal(again.status, 200);
  } finally {
    await app.stop();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('PC 작업(코덱스): 미설치면 실행하지 않고 설치 안내를 준다', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-cx3-'));
  const work = path.join(base, 'project');
  fs.mkdirSync(work, { recursive: true });
  const home = path.join(base, 'lt');
  // PATH 와 전역 설치 자리를 모두 비운다(이 컨테이너에 codex 가 있어도 못 찾게)
  const app = await startApp({
    home,
    port: 49500,
    extraEnv: {
      PATH: path.join(base, 'empty'), Path: path.join(base, 'empty'),
      HOME: path.join(base, 'emptyhome'), USERPROFILE: path.join(base, 'emptyhome'),
      APPDATA: path.join(base, 'emptyhome', 'roaming'), LOCALAPPDATA: path.join(base, 'emptyhome', 'local'),
      LARATALK_CODEX_PATH: '',
    },
  });
  const H = { 'x-laratalk': '1', 'content-type': 'application/json' };
  try {
    const st = await getJson(app.base, '/api/codex/status?refresh=1');
    assert.equal(st.data.installed, false);
    assert.ok(st.data.guide.some((g) => g.includes('npm i -g @openai/codex')));
    assert.ok(st.data.guide.some((g) => g.includes('codex login')));
    const ran = await getJson(app.base, '/api/codex/run', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ folder: work, prompt: '해 줘' }),
    });
    assert.equal(ran.status, 409);
    assert.equal(ran.data.installed, false);
  } finally {
    await app.stop();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('고객관리센터: DB 가 없어도 서버는 살아 있고 "DB가 이 PC에 없습니다" 안내만 돌려준다', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-care-none-'));
  const app = await startApp({
    home,
    port: 48970,
    baseUrl: mock.baseUrl,
    extraEnv: { RARATALK_CUSTOMER_DB: path.join(home, '없는폴더', 'customer.db') },
  });
  try {
    const out = await getJson(app.base, '/api/care/today?days=3');
    assert.equal(out.status, 200, '오류 코드가 아니라 안내를 돌려준다');
    assert.equal(out.data.ok, false);
    assert.equal(out.data.code, 'db_missing');
    assert.match(out.data.error, /고객관리센터 DB가 이 PC에 없습니다 \(경로 확인\)/);
    assert.deepEqual(out.data.plans, []);

    const search = await getJson(app.base, '/api/customers/search?q=' + encodeURIComponent('김'));
    assert.equal(search.status, 200);
    assert.equal(search.data.ok, false);
    assert.deepEqual(search.data.customers, []);

    // 서버·다른 탭은 그대로 살아 있다
    const health = await getJson(app.base, '/api/health');
    assert.equal(health.status, 200);
    const dash = await getJson(app.base, '/api/local/dashboard');
    assert.equal(dash.status, 200);
    assert.equal(fs.existsSync(path.join(home, '없는폴더', 'customer.db')), false, 'DB 파일을 만들지 않는다');
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('고객관리센터: 오늘의 안부 명단·개인 문구·고객 검색을 읽기 전용으로 돌려준다', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const crypto = await import('node:crypto');
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-care-db-'));
  const dbDir = path.join(home, '고객관리센터_데이터');
  fs.mkdirSync(dbDir, { recursive: true });
  const dbFile = path.join(dbDir, 'customer.db');
  const seed = new DatabaseSync(dbFile);
  seed.exec(`
    CREATE TABLE customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL,
      vehicle_model TEXT NOT NULL DEFAULT '', delivery_date TEXT NULL,
      message_consent TEXT NOT NULL DEFAULT '미확인', last_message_date TEXT NULL, deleted_at TEXT NULL
    );
    CREATE TABLE care_rules (key TEXT PRIMARY KEY, name TEXT NOT NULL, template TEXT NOT NULL, enabled INTEGER NOT NULL);
    CREATE TABLE care_plans (key TEXT PRIMARY KEY, rule TEXT NOT NULL, name TEXT NOT NULL, day TEXT NOT NULL, template TEXT NOT NULL, state TEXT NOT NULL DEFAULT '검토 대기', schedule_id INTEGER);
    CREATE TABLE care_plan_sends (plan TEXT NOT NULL, phone TEXT NOT NULL, customer_id INTEGER NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL, mid TEXT NOT NULL DEFAULT '', created TEXT NOT NULL, PRIMARY KEY(plan,phone));
  `);
  // 오늘(이 PC 날짜)로부터 7일 뒤가 출고 후 1개월인 고객 — days=10 이면 반드시 창에 들어온다
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const planDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
  // 이전 달에 29~31일이 없어도 출고일이 다음 달로 넘치지 않게 한다.
  planDay.setDate(Math.min(planDay.getDate(), 28));
  const delivery = new Date(planDay.getFullYear(), planDay.getMonth() - 1, planDay.getDate());
  seed.prepare('INSERT INTO customers(name,phone,vehicle_model,delivery_date,message_consent) VALUES(?,?,?,?,?)').run(
    '홍길동', '010-1111-2222', '그랜저', dayOf(delivery), '동의');
  seed.prepare('INSERT INTO customers(name,phone,vehicle_model,message_consent) VALUES(?,?,?,?)').run(
    '미동의고객', '010-2222-3333', '투싼', '미확인');
  seed.prepare('INSERT INTO care_rules(key,name,template,enabled) VALUES(?,?,?,1)').run(
    'm1', '출고 후 1개월', '{고객명} 고객님, 첫 한 달 어떠셨나요? {담당자} 드림');
  seed.prepare('INSERT INTO care_plans(key,rule,name,day,template,state) VALUES(?,?,?,?,?,?)').run(
    'm1:' + dayOf(planDay), 'm1', '출고 후 1개월', dayOf(planDay), '{고객명} 고객님, 첫 한 달 어떠셨나요? {담당자} 드림', '검토 대기');
  seed.close();
  const before = crypto.createHash('sha256').update(fs.readFileSync(dbFile)).digest('hex');

  const app = await startApp({
    home,
    port: 48971,
    baseUrl: mock.baseUrl,
    extraEnv: { RARATALK_CUSTOMER_DB: dbFile },
  });
  try {
    const out = await getJson(app.base, '/api/care/today?days=10');
    assert.equal(out.status, 200, JSON.stringify(out.data));
    assert.equal(out.data.ok, true);
    assert.equal(out.data.dbPath, dbFile);
    assert.equal(out.data.totalCustomers, 2);
    const plan = out.data.plans.find((p) => p.key === 'm1:' + dayOf(planDay));
    assert.ok(plan, '다가오는 m1 계획이 보여야 한다: ' + JSON.stringify(out.data.plans));
    assert.equal(plan.day, dayOf(planDay));
    assert.equal(plan.totalCount, 1);
    assert.equal(plan.readyCount, 1);
    assert.equal(plan.recipients[0].name, '홍길동');
    assert.equal(plan.recipients[0].phone, '01011112222');
    assert.equal(plan.recipients[0].vehicleModel, '그랜저');
    assert.equal(plan.recipients[0].ready, true);
    assert.match(plan.recipients[0].body, /홍길동 고객님, 첫 한 달 어떠셨나요\? 김성빈 드림/);

    const search = await getJson(app.base, '/api/customers/search?q=' + encodeURIComponent('그랜저'));
    assert.equal(search.status, 200);
    assert.equal(search.data.ok, true);
    assert.equal(search.data.customers.length, 1);
    assert.equal(search.data.customers[0].name, '홍길동');

    const byPhone = await getJson(app.base, '/api/customers/search?q=6279');
    assert.equal(byPhone.data.ok, true);
    assert.equal(byPhone.data.customers.length, 0, '그런 번호는 없다');

    const after = crypto.createHash('sha256').update(fs.readFileSync(dbFile)).digest('hex');
    assert.equal(after, before, '서버는 customer.db 에 아무것도 쓰지 않는다');
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('지휘소 설정: 저장·공유·SSE·다시 읽기, 잘못된 실행 위치 거부', async () => {
  const mock=await startMockPickle();
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'raratalk-command-'));
  const app=await startApp({home,port:48998,baseUrl:mock.baseUrl});
  const headers={'x-laratalk':'1','content-type':'application/json'};
  const put=body=>getJson(app.base,'/api/local/command-settings',{method:'PUT',headers,body:JSON.stringify(body)});
  try {
    const initial=await getJson(app.base,'/api/local/command-settings');
    assert.equal(initial.data.settings.profile.name,'김성빈');
    const listening=readLocalEvents(app.base,e=>e.event==='command-settings' && e.data.provider==='gemini');
    await sleep(100);
    const saved=await put({provider:'gemini',profile:{role:'검증 마스터'},tools:[{id:'evwork',target:'https://example.com/ev'}]});
    assert.equal(saved.status,200);
    assert.ok((await listening).match);
    const updated=await put({threadHandle:'@test.rara'});
    assert.equal(updated.data.settings.provider,'gemini');
    assert.equal(updated.data.settings.tools[3].target,'https://example.com/ev');
    assert.equal(updated.data.settings.threadHandle,'test.rara');
    const reread=await getJson(app.base,'/api/local/command-settings');
    assert.deepEqual(reread.data.settings,JSON.parse(fs.readFileSync(path.join(home,'command-settings.json'),'utf8')));
    const invalid=await put({tools:[{id:'customers',target:'javascript:alert(1)'}]});
    assert.equal(invalid.status,400);
    assert.equal((await getJson(app.base,'/api/local/command-settings')).data.settings.tools[0].target,'');
    const unconfigured=await getJson(app.base,'/api/local/tools/open',{method:'POST',headers,body:JSON.stringify({id:'customers'})});
    assert.equal(unconfigured.status,400);
    const web=await getJson(app.base,'/api/local/tools/open',{method:'POST',headers,body:JSON.stringify({id:'evwork'})});
    assert.equal(web.data.url,'https://example.com/ev');
    const denied=await getJson(app.base,'/api/local/command-settings',{method:'PUT',headers:{'content-type':'application/json'},body:'{}'});
    assert.equal(denied.status,403);
    const otherOrigin=await getJson(app.base,'/api/local/tools/open',{method:'POST',headers:{...headers,origin:'https://example.com'},body:'{}'});
    assert.equal(otherOrigin.status,403);
  } finally {await app.stop();await mock.close();fs.rmSync(home,{recursive:true,force:true});}
});

test('작업 보관함: 담기 → 파일로 유지 · 중복 방지 · 고치기 · 지우기 · SSE 로도 알린다', async () => {
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-arch-'));
  const app = await startApp({ home, port: 48997, baseUrl: mock.baseUrl });
  const H = { 'content-type': 'application/json', 'x-laratalk': '1' };
  try {
    const first = await getJson(app.base, '/api/archive');
    assert.equal(first.status, 200);
    assert.deepEqual(first.data.archive.items, [], '처음에는 비어 있다');
    assert.equal(fs.existsSync(path.join(home, 'work-archive.json')), true, '데이터 폴더에 파일로 남긴다');

    // 라라 말풍선의 [📌 보관] — 첫 줄이 제목이 된다
    const listening = readLocalEvents(app.base, (e) => e.event === 'archive' && (e.data.items || []).some((i) => i.title === '그랜저 무이자 멘트'), 5000);
    await sleep(250);
    const posted = await getJson(app.base, '/api/archive', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ body: '## 그랜저 무이자 멘트\n- 36개월 무이자\n- 선수금 10%\n자세한 건 상담 때', source: 'bubble' }),
    });
    assert.equal(posted.status, 200);
    assert.equal(posted.data.item.title, '그랜저 무이자 멘트');
    assert.equal(posted.data.item.source, 'bubble');
    assert.equal(posted.data.archive.items.length, 1);
    const got = await listening;
    assert.ok(got.match, 'SSE archive 이벤트가 와야 한다: ' + JSON.stringify(got.events.map((e) => e.event)));

    // 같은 본문을 두 번 눌러도 하나만 남는다
    const again = await getJson(app.base, '/api/archive', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ body: '## 그랜저 무이자 멘트\n- 36개월 무이자\n- 선수금 10%\n자세한 건 상담 때', source: 'bubble' }),
    });
    assert.equal(again.status, 200);
    assert.equal(again.data.duplicate, true);
    assert.equal(again.data.archive.items.length, 1);

    // 제목·본문 고치기
    const id = posted.data.item.id;
    const edited = await getJson(app.base, '/api/archive/' + encodeURIComponent(id), {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({ title: '그랜저 12월 멘트', body: '## 그랜저 12월 멘트\n36개월 무이자로 다시 정리' }),
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.item.title, '그랜저 12월 멘트');
    assert.equal(edited.data.archive.items.length, 1, '고쳐도 개수는 그대로');

    // 사이드바 [+ 새 작업] — 직접 쓴 글은 맨 위
    await getJson(app.base, '/api/archive', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ title: '전단지 배포 순서', body: '1. 어등대리점 앞\n2. 광산구청 사거리', source: 'manual' }),
    });
    const onDisk = JSON.parse(fs.readFileSync(path.join(home, 'work-archive.json'), 'utf8'));
    assert.equal(onDisk.items.length, 2);
    assert.equal(onDisk.items[0].title, '전단지 배포 순서', '새 작업이 맨 위');

    // 다른 브라우저 창(서버가 파일에서 읽는다)에서도 그대로
    const reread = await getJson(app.base, '/api/archive');
    assert.equal(reread.data.archive.items.length, 2);
    assert.equal(reread.data.archive.items[0].body, '1. 어등대리점 앞\n2. 광산구청 사거리');

    // 빈 작업은 거부
    const empty = await getJson(app.base, '/api/archive', { method: 'POST', headers: H, body: JSON.stringify({ body: '   ' }) });
    assert.equal(empty.status, 400);

    // 지우기 — 없는 id 는 404
    const del = await getJson(app.base, '/api/archive/' + encodeURIComponent(id), { method: 'DELETE', headers: H });
    assert.equal(del.status, 200);
    assert.equal(del.data.archive.items.length, 1);
    const gone = await getJson(app.base, '/api/archive/' + encodeURIComponent(id), { method: 'DELETE', headers: H });
    assert.equal(gone.status, 404);
    const missing = await getJson(app.base, '/api/archive/ar-nope', { method: 'PUT', headers: H, body: JSON.stringify({ title: 'x' }) });
    assert.equal(missing.status, 404);

    // 화면 밖(헤더 없는) 요청은 거부 — 남의 창에서 담거나 지울 수 없다
    const noHeader = await fetch(app.base + '/api/archive', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: '남의 작업' }),
    });
    assert.equal(noHeader.status, 403);
    const noHeaderDel = await fetch(app.base + '/api/archive/ar-anything', { method: 'DELETE' });
    assert.equal(noHeaderDel.status, 403);
  } finally {
    await app.stop();
    await mock.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/* =====================================================================
   🛠️ PC 작업(제미나이) — 도우미를 고르면 gemini CLI 로 같은 흐름이 돈다
   가짜 `gemini` 스크립트로 설치 확인 · 실행(-p) · 로그/결과 · 도우미별 상태 분리 · 미설치 안내를 검증한다.
   ===================================================================== */

const FAKE_GEMINI = `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('0.71.1'); process.exit(0); }
if (args.includes('--help')) { console.log('Usage: gemini [options]\\n  -p, --prompt  --approval-mode  --skip-trust  --yolo  --output-format'); process.exit(0); }
const i = args.indexOf('-p');
const prompt = i >= 0 ? args[i + 1] : '';
if (prompt.includes('실패해')) { console.error('일부러 실패'); process.exit(4); }
console.log('\\u001b[32m제미나이 시작\\u001b[0m');
if (prompt.includes('느리게')) {
  setTimeout(() => { console.log('받은 지시: ' + prompt); process.exit(0); }, 60000);
} else {
  console.log('받은 지시: ' + prompt);
  console.log('폴더: ' + process.cwd());
  setTimeout(() => process.exit(0), 20);
}
`;

async function startFakeGemini(dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(dir, 'gemini.cjs'), FAKE_GEMINI, 'utf8');
    const file = path.join(dir, 'gemini.cmd');
    fs.writeFileSync(file, `@echo off\r\n"${process.execPath}" "%~dp0\\gemini.cjs" %*\r\n`, 'utf8');
    return file;
  }
  const file = path.join(dir, 'gemini');
  fs.writeFileSync(file, FAKE_GEMINI, 'utf8');
  fs.chmodSync(file, 0o755);
  return file;
}

test('PC 작업(제미나이): 도우미를 바꾸면 gemini CLI 로 실행·로그·결과가 같은 흐름으로 흐른다', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-gm-'));
  const fake = await startFakeGemini(path.join(base, 'bin'));
  const work = path.join(base, 'project');
  fs.mkdirSync(work, { recursive: true });
  const home = path.join(base, 'lt');
  const app = await startApp({ home, port: 49600, extraEnv: { LARATALK_GEMINI_PATH: fake, LARATALK_CODEX_PATH: '' } });
  const H = { 'x-laratalk': '1', 'content-type': 'application/json' };
  try {
    const st = await getJson(app.base, '/api/codex/status?provider=gemini&refresh=1');
    assert.equal(st.status, 200);
    assert.equal(st.data.provider, 'gemini');
    assert.equal(st.data.installed, true, '가짜 gemini 를 찾아야 한다');
    assert.equal(st.data.version, '0.71.1');
    assert.equal(st.data.path, fake);
    assert.equal(st.data.exec.approvalMode, true);
    assert.equal(st.data.exec.skipTrust, true);

    // 실제 PC에 코덱스가 설치돼 있어도 제미나이 대역의 경로가 섞이지 않는다.
    const codex = await getJson(app.base, '/api/codex/status?refresh=1');
    assert.equal(codex.data.provider, 'codex');
    assert.notEqual(codex.data.path, fake);

    const ran = await getJson(app.base, '/api/codex/run', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ folder: work, prompt: '이 폴더 설명해 줘', mode: 'read', provider: 'gemini' }),
    });
    assert.equal(ran.status, 200, JSON.stringify(ran.data));
    assert.equal(ran.data.job.provider, 'gemini');
    const done = await waitFor(
      async () => {
        const j = await getJson(app.base, '/api/codex/job?since=0');
        return j.data.job && j.data.job.state !== 'running' ? j.data : null;
      },
      { timeout: 15000, label: '제미나이 작업 종료' },
    );
    assert.equal(done.job.state, 'done');
    assert.equal(done.job.provider, 'gemini');
    assert.equal(done.job.mode, 'read');
    assert.ok(done.job.final.includes('받은 지시: 이 폴더 설명해 줘'), '지시가 -p 인자로 전달된다: ' + done.job.final);
    assert.ok(done.job.final.includes('폴더: ' + fs.realpathSync(work)) || done.job.final.includes('폴더: ' + work), '작업 폴더에서 실행된다: ' + done.job.final);
    assert.ok(!/\u001b\[/.test(done.job.final), 'ANSI 색 제어 문자는 결과에서 지운다');
    assert.ok(done.lines.some((l) => l.text.includes('작업 도우미: 제미나이')));
    assert.ok(done.job.summary.includes('PC 작업(제미나이)'));

    // 실패한 종료 코드도 이유와 함께 남는다
    await getJson(app.base, '/api/codex/run', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ folder: work, prompt: '일부러 실패해', mode: 'edit', provider: 'gemini' }),
    });
    const failed = await waitFor(
      async () => {
        const j = await getJson(app.base, '/api/codex/job?since=0');
        return j.data.job && j.data.job.state === 'failed' ? j.data.job : null;
      },
      { timeout: 15000, label: '제미나이 실패 종료' },
    );
    assert.equal(failed.exit_code, 4);
    assert.ok(String(failed.error || '').includes('4'));
    assert.ok(String(failed.error || '').includes('제미나이'));
  } finally {
    await app.stop();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('PC 작업(제미나이): 미설치면 실행하지 않고 npm i -g @google/gemini-cli 설치 안내를 준다', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-gm2-'));
  const work = path.join(base, 'project');
  fs.mkdirSync(work, { recursive: true });
  const home = path.join(base, 'lt');
  const app = await startApp({
    home,
    port: 49610,
    extraEnv: {
      PATH: path.join(base, 'empty'), Path: path.join(base, 'empty'),
      HOME: path.join(base, 'emptyhome'), USERPROFILE: path.join(base, 'emptyhome'),
      APPDATA: path.join(base, 'emptyhome', 'roaming'), LOCALAPPDATA: path.join(base, 'emptyhome', 'local'),
      LARATALK_GEMINI_PATH: '',
    },
  });
  const H = { 'x-laratalk': '1', 'content-type': 'application/json' };
  try {
    const st = await getJson(app.base, '/api/codex/status?provider=gemini&refresh=1');
    assert.equal(st.data.installed, false);
    assert.ok(st.data.guide.some((g) => g.includes('npm i -g @google/gemini-cli')));
    const ran = await getJson(app.base, '/api/codex/run', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ folder: work, prompt: '해 줘', provider: 'gemini' }),
    });
    assert.equal(ran.status, 409);
    assert.equal(ran.data.installed, false);
  } finally {
    await app.stop();
    fs.rmSync(base, { recursive: true, force: true });
  }
});


test('PC 작업(멀티 AI): 코덱스·제미나이를 독립 슬롯으로 동시 실행하고 한쪽만 중지한다', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-multi-'));
  const fakeCodex = await startFakeCodex(path.join(base, 'codex-bin'));
  const fakeGemini = await startFakeGemini(path.join(base, 'gemini-bin'));
  const work = path.join(base, 'project');
  fs.mkdirSync(work, { recursive: true });
  const home = path.join(base, 'lt');
  const app = await startApp({
    home,
    port: 49650,
    extraEnv: { LARATALK_CODEX_PATH: fakeCodex, LARATALK_GEMINI_PATH: fakeGemini },
  });
  const H = { 'x-laratalk': '1', 'content-type': 'application/json' };
  const post = (p, body) => getJson(app.base, p, { method: 'POST', headers: H, body: JSON.stringify(body) });
  try {
    // 두 도우미를 동시에 실행한다(각자 오래 걸리는 지시).
    const c1 = await post('/api/codex/run', { folder: work, prompt: '느리게 코덱스 대기', mode: 'read', provider: 'codex' });
    const g1 = await post('/api/codex/run', { folder: work, prompt: '느리게 제미나이 대기', mode: 'read', provider: 'gemini' });
    assert.equal(c1.status, 200, JSON.stringify(c1.data));
    assert.equal(g1.status, 200, JSON.stringify(g1.data));
    assert.equal(c1.data.job.provider, 'codex');
    assert.equal(g1.data.job.provider, 'gemini');
    assert.notEqual(c1.data.job.id, g1.data.job.id, '독립 작업 ID 를 쓴다');
    assert.equal(c1.data.job.state, 'running');
    assert.equal(g1.data.job.state, 'running');

    // 같은 도우미의 슬롯만 막고, 다른 도우미는 계속 받는다.
    const dupCodex = await post('/api/codex/run', { folder: work, prompt: '또 실행', provider: 'codex' });
    assert.equal(dupCodex.status, 409, '코덱스 슬롯이 실행 중이면 코덱스만 막는다');

    const stC = await getJson(app.base, '/api/codex/status?provider=codex');
    const stG = await getJson(app.base, '/api/codex/status?provider=gemini');
    assert.equal(stC.data.job.id, c1.data.job.id);
    assert.equal(stG.data.job.id, g1.data.job.id);
    assert.equal(stC.data.job.state, 'running');
    assert.equal(stG.data.job.state, 'running');
    assert.equal(stC.data.jobs.codex.id, c1.data.job.id, '상태 응답이 두 슬롯을 함께 알려 준다');
    assert.equal(stC.data.jobs.gemini.id, g1.data.job.id);

    const jobC = await getJson(app.base, '/api/codex/job?provider=codex&since=0');
    const jobG = await getJson(app.base, '/api/codex/job?provider=gemini&since=0');
    assert.equal(jobC.data.job.id, c1.data.job.id);
    assert.equal(jobG.data.job.id, g1.data.job.id);
    assert.ok(jobC.data.lines.some((l) => l.text.includes('작업 도우미: 코덱스')));
    assert.ok(jobG.data.lines.some((l) => l.text.includes('작업 도우미: 제미나이')));
    assert.ok(!jobC.data.lines.some((l) => l.text.includes('제미나이')), '코덱스 로그에 제미나이 안내가 섞이지 않는다');

    // 제미나이만 중지 → 코덱스는 계속 실행 중이어야 한다.
    const stopG = await post('/api/codex/stop', { provider: 'gemini' });
    assert.equal(stopG.data.stopped, true);
    assert.equal(stopG.data.job.provider, 'gemini');
    assert.equal(stopG.data.job.state, 'stopped');
    const afterG = await getJson(app.base, '/api/codex/status?provider=gemini');
    const afterC = await getJson(app.base, '/api/codex/status?provider=codex');
    assert.equal(afterG.data.job.state, 'stopped');
    assert.equal(afterC.data.job.state, 'running', '제미나이를 멈춰도 코덱스는 계속 실행 중');
    assert.equal(afterC.data.job.id, c1.data.job.id);

    // 코덱스도 중지하고, 이번엔 둘 다 빨리 끝나는 작업을 실행해 각자 결과가 남는지 본다.
    const stopC = await post('/api/codex/stop', { provider: 'codex' });
    assert.equal(stopC.data.stopped, true);
    const c2 = await post('/api/codex/run', { folder: work, prompt: '코덱스 동시 결과', mode: 'read', provider: 'codex' });
    const g2 = await post('/api/codex/run', { folder: work, prompt: '제미나이 동시 결과', mode: 'read', provider: 'gemini' });
    assert.equal(c2.status, 200);
    assert.equal(g2.status, 200);
    const doneC = await waitFor(async () => {
      const j = await getJson(app.base, '/api/codex/job?provider=codex&since=0');
      return j.data.job && j.data.job.id === c2.data.job.id && j.data.job.state !== 'running' ? j.data.job : null;
    }, { timeout: 15000, label: '코덱스 동시 작업 완료' });
    const doneG = await waitFor(async () => {
      const j = await getJson(app.base, '/api/codex/job?provider=gemini&since=0');
      return j.data.job && j.data.job.id === g2.data.job.id && j.data.job.state !== 'running' ? j.data.job : null;
    }, { timeout: 15000, label: '제미나이 동시 작업 완료' });
    assert.equal(doneC.state, 'done');
    assert.equal(doneG.state, 'done');
    assert.ok(doneC.final.includes('코덱스 동시 결과'));
    assert.ok(!doneC.final.includes('제미나이'));
    assert.ok(doneG.final.includes('제미나이 동시 결과'));
    assert.ok(doneG.summary.includes('PC 작업(제미나이)'));
  } finally {
    await app.stop();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
