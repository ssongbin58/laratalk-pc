// 자동 업데이터 검증: tar.gz 해석 · 안전한 덮어쓰기 · GitHub 모의 서버로 확인/받기/실패
//   node --test test/update.test.mjs
//
// 진짜 GitHub 에는 붙지 않는다. 로컬에 작은 HTTP 서버를 띄워 커밋·타르볼을 흉내 낸다.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';

// store.log 가 테스트 폴더에만 쓰도록 (import 전에 정한다)
const LOG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-upd-log-'));
process.env.LARATALK_HOME = LOG_HOME;

const update = await import('../update.mjs');

/* ── 도우미: tar.gz 만들기 ────────────────────────────────────────────── */

function tarHeader(name, size, type = '0') {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8');
  h.write('0000644\0', 100, 8, 'utf8');
  h.write('0000000\0', 108, 8, 'utf8');
  h.write('0000000\0', 116, 8, 'utf8');
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'utf8');
  h.write('00000000000\0', 136, 12, 'utf8');
  h.write('        ', 148, 8, 'utf8');
  h.write(type, 156, 1, 'utf8');
  h.write('ustar\0', 257, 6, 'utf8');
  h.write('00', 263, 2, 'utf8');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'utf8');
  return h;
}

function makeTarGz(entries, root = 'ssongbin58-laratalk-pc-abcdef1') {
  const chunks = [];
  for (const [rel, body] of entries) {
    const data = Buffer.from(body, 'utf8');
    const name = root ? `${root}/${rel}` : rel;
    chunks.push(tarHeader(name, data.length));
    chunks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(chunks));
}

const TAR = makeTarGz([
  ['server.mjs', '// 새 서버\nconsole.log("v2")\n'],
  ['public/index.html', '<!doctype html><title>새 화면</title>\n'],
  ['lib/dashboard.mjs', 'export const x = 2;\n'],
  ['update.mjs', '// 새 업데이터\n'],
  ['라라톡PC.bat', '@echo off\r\nrem new\r\n'],
  ['README.txt', '새 설명\n'],
  ['test/unit.test.mjs', '// 개발용 — PC 폴더에는 넣지 않는다\n'],
  ['tools/partial-chat.js', '// 개발용\n'],
  ['.github/workflows/ci.yml', 'name: ci\n'],
]);

/* ── 도우미: 가짜 GitHub ─────────────────────────────────────────────── */

async function mockGitHub({ sha = 'a'.repeat(40), etag = 'W/"v1"', tarball = TAR, hang = false } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, inm: req.headers['if-none-match'] || '' });
    if (hang) return; // 응답하지 않는다(시간 초과 확인용)
    if (req.url.startsWith('/commits/main')) {
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', etag });
      res.end(JSON.stringify({ sha, commit: { message: 'test' } }));
      return;
    }
    if (req.url.startsWith('/tar.gz')) {
      res.writeHead(200, { 'content-type': 'application/gzip' });
      res.end(tarball);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    seen,
    api: base + '/commits/main',
    tarball: base + '/tar.gz',
    close: () => new Promise((r) => server.close(r)),
  };
}

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/* ── 검사 ─────────────────────────────────────────────────────────────── */

test('tar.gz: 최상위 폴더를 떼고 파일만 꺼낸다', () => {
  const files = update.parseTarGz(TAR);
  const names = files.map((f) => f.path);
  assert.ok(names.includes('ssongbin58-laratalk-pc-abcdef1/server.mjs'));
  const server = files.find((f) => f.path.endsWith('/server.mjs'));
  assert.equal(server.data.toString('utf8'), '// 새 서버\nconsole.log("v2")\n');
});

test('덮어쓰기: 개발용(test/·tools/)은 건너뛰고, 개인 데이터 폴더는 건드리지 않는다', () => {
  const root = tmpDir('laratalk-upd-root-');
  const home = path.join(root, '.laratalk-pc'); // 일부러 프로그램 폴더 안에 둔다
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'dashboard.json'), '{"note":"내 일정"}', 'utf8');
  fs.writeFileSync(path.join(root, 'session.json'), '{"keep":true}', 'utf8'); // 저장소에 없는 파일
  fs.writeFileSync(path.join(root, 'server.mjs'), '// 옛 서버\n', 'utf8');

  const files = update.parseTarGz(TAR);
  files.push({ path: 'ssongbin58-laratalk-pc-abcdef1/.laratalk-pc/dashboard.json', data: Buffer.from('{"note":"덮어쓰면 안 됨"}') });
  files.push({ path: 'ssongbin58-laratalk-pc-abcdef1/../evil.txt', data: Buffer.from('밖으로 나가면 안 됨') });

  const res = update.applyArchive(files, { root, home });
  assert.ok(res.written.includes('server.mjs'));
  assert.equal(fs.readFileSync(path.join(root, 'server.mjs'), 'utf8'), '// 새 서버\nconsole.log("v2")\n');
  assert.equal(fs.existsSync(path.join(root, 'test')), false, 'test/ 는 PC 폴더에 넣지 않는다');
  assert.equal(fs.existsSync(path.join(root, 'tools')), false, 'tools/ 도 넣지 않는다');
  assert.equal(fs.existsSync(path.join(root, '.github')), false, '.github 도 넣지 않는다');
  assert.equal(fs.readFileSync(path.join(root, 'session.json'), 'utf8'), '{"keep":true}', '저장소에 없는 파일은 그대로');
  assert.equal(fs.readFileSync(path.join(home, 'dashboard.json'), 'utf8'), '{"note":"내 일정"}', '개인 데이터는 그대로');
  assert.equal(fs.existsSync(path.join(os.tmpdir(), 'evil.txt')), false, '폴더 밖으로 쓰지 않는다');
  assert.equal(fs.existsSync(path.join(root, '..', 'evil.txt')), false);
});

test('덮어쓰기: 무설치 판의 실행 엔진(runtime/)·데이터(data/)는 건드리지 않는다', () => {
  const root = tmpDir('laratalk-portable-root-');
  const home = path.join(root, 'data'); // 무설치 판은 개인 데이터를 프로그램 폴더 안 data\ 에 둔다
  fs.mkdirSync(path.join(root, 'runtime'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(root, 'runtime', 'node.exe'), 'MZ-실행엔진', 'utf8');
  fs.writeFileSync(path.join(root, 'runtime', 'node-version.txt'), 'v22.0.0 win-x64\n', 'utf8');
  fs.writeFileSync(path.join(home, 'session.json'), '{"kakao":"내 로그인"}', 'utf8');
  fs.writeFileSync(path.join(root, 'server.mjs'), '// 옛 서버\n', 'utf8');

  const files = update.parseTarGz(TAR);
  // 저장소에 runtime/ 이나 data/ 가 잘못 올라가도 실행 엔진·개인 데이터를 덮지 않는다
  files.push({ path: 'ssongbin58-laratalk-pc-abcdef1/runtime/node.exe', data: Buffer.from('다른 엔진') });
  files.push({ path: 'ssongbin58-laratalk-pc-abcdef1/data/session.json', data: Buffer.from('{"kakao":"남의 로그인"}') });

  const res = update.applyArchive(files, { root, home });
  assert.ok(res.written.includes('server.mjs'));
  assert.equal(fs.readFileSync(path.join(root, 'runtime', 'node.exe'), 'utf8'), 'MZ-실행엔진');
  assert.equal(fs.readFileSync(path.join(home, 'session.json'), 'utf8'), '{"kakao":"내 로그인"}');
  assert.ok(res.skipped.includes('runtime/node.exe'));
  assert.ok(res.skipped.includes('data/session.json'));
});

test('업데이트: 아이콘(assets)·바로가기 단추·경로 규칙 파일도 빠짐없이 내려받는다', () => {
  const root = tmpDir('laratalk-upd-icons-');
  const tar = makeTarGz([
    ['server.mjs', '// 새 서버\n'],
    ['assets/laratalk.ico', 'ICO-가짜바이트'],
    ['assets/laratalk-icon.png', 'PNG-가짜바이트'],
    ['lib/shortcut.ps1', '# just a stand-in\n'],
    ['shortcut.mjs', '// 바로가기 도우미\n'],
    ['바탕화면_바로가기_만들기.bat', '@echo off\r\n'],
    ['public/lara-paths.js', '// 경로 규칙\n'],
    ['public/md.js', '// 마크다운\n'],
  ]);
  const res = update.applyArchive(update.parseTarGz(tar), { root });
  const want = {
    'assets/laratalk.ico': 'ICO-가짜바이트',
    'assets/laratalk-icon.png': 'PNG-가짜바이트',
    'lib/shortcut.ps1': '# just a stand-in\n',
    'shortcut.mjs': '// 바로가기 도우미\n',
    '바탕화면_바로가기_만들기.bat': '@echo off\r\n',
    // server.mjs 가 import 하는 화면 파일 — 이게 없으면 새 서버가 뜨지 않는다
    'public/lara-paths.js': '// 경로 규칙\n',
    'public/md.js': '// 마크다운\n',
  };
  for (const [rel, body] of Object.entries(want)) {
    assert.ok(res.written.includes(rel), `${rel} 를 내려받아야 한다`);
    assert.equal(fs.readFileSync(path.join(root, rel), 'utf8'), body, rel);
  }
});

test('업데이트: 새 커밋을 받아 덮어쓰고 version.txt 를 남긴다 → 다음엔 304 로 조용히 넘어간다', async () => {
  const root = tmpDir('laratalk-upd-app-');
  const home = tmpDir('laratalk-upd-home-');
  fs.writeFileSync(path.join(root, 'server.mjs'), '// 옛 서버\n', 'utf8');
  fs.writeFileSync(path.join(home, 'dashboard.json'), '{"note":"내 일정"}', 'utf8');
  const gh = await mockGitHub();
  try {
    const first = await update.runUpdate({ root, home, api: gh.api, tarball: gh.tarball, quiet: true, force: true });
    assert.equal(first.status, 'updated');
    assert.equal(first.written > 0, true);
    assert.equal(fs.readFileSync(path.join(root, 'server.mjs'), 'utf8'), '// 새 서버\nconsole.log("v2")\n');
    assert.equal(fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8'), '<!doctype html><title>새 화면</title>\n');
    assert.equal(fs.existsSync(path.join(root, 'update.mjs')), true, '업데이터 자신도 새 버전으로');
    assert.equal(fs.readFileSync(update.versionFile(home), 'utf8').trim(), 'a'.repeat(40));
    assert.equal(fs.readFileSync(path.join(home, 'dashboard.json'), 'utf8'), '{"note":"내 일정"}');
    const state = JSON.parse(fs.readFileSync(update.stateFile(home), 'utf8'));
    assert.equal(state.etag, 'W/"v1"');

    // 두 번째: ETag 로 물으면 304 → 'current' (GitHub 확인 횟수도 아낀다)
    const second = await update.runUpdate({ root, home, api: gh.api, tarball: gh.tarball, quiet: true, force: true });
    assert.equal(second.status, 'current');
    assert.equal(gh.seen[gh.seen.length - 1].inm, 'W/"v1"', 'If-None-Match 를 보낸다');

    // 확인 주기 안에서는 아예 묻지 않는다
    const throttled = await update.runUpdate({ root, home, api: gh.api, tarball: gh.tarball, quiet: true });
    assert.equal(throttled.status, 'skipped');
  } finally {
    await gh.close();
  }
});

test('업데이트: 이미 같은 버전이면 내려받지 않는다', async () => {
  const root = tmpDir('laratalk-upd-app2-');
  const home = tmpDir('laratalk-upd-home2-');
  const gh = await mockGitHub({ etag: 'W/"v9"' });
  try {
    fs.writeFileSync(update.versionFile(home), 'a'.repeat(40) + '\n', 'utf8');
    const r = await update.runUpdate({ root, home, api: gh.api, tarball: gh.tarball, quiet: true, force: true });
    assert.equal(r.status, 'current');
    assert.equal(gh.seen.some((s) => s.url.startsWith('/tar.gz')), false, '타르볼을 받지 않는다');
    assert.equal(fs.existsSync(path.join(root, 'server.mjs')), false);
  } finally {
    await gh.close();
  }
});

test('업데이트: GitHub 에 닿지 않으면 조용히 지금 버전으로 (파일 그대로)', async () => {
  const root = tmpDir('laratalk-upd-app3-');
  const home = tmpDir('laratalk-upd-home3-');
  fs.writeFileSync(path.join(root, 'server.mjs'), '// 옛 서버\n', 'utf8');
  fs.writeFileSync(update.versionFile(home), 'b'.repeat(40) + '\n', 'utf8');
  const r = await update.runUpdate({
    root,
    home,
    api: 'http://127.0.0.1:9/commits/main', // 아무도 듣지 않는 포트
    tarball: 'http://127.0.0.1:9/tar.gz',
    quiet: true,
    force: true,
    timeout: 500,
  });
  assert.equal(r.status, 'offline');
  assert.equal(fs.readFileSync(path.join(root, 'server.mjs'), 'utf8'), '// 옛 서버\n');
  assert.equal(fs.readFileSync(update.versionFile(home), 'utf8').trim(), 'b'.repeat(40));
});

test('업데이트: 응답이 없으면 3초(설정값) 안에 포기한다', async () => {
  const root = tmpDir('laratalk-upd-app4-');
  const home = tmpDir('laratalk-upd-home4-');
  const gh = await mockGitHub({ hang: true });
  try {
    const t0 = Date.now();
    const r = await update.runUpdate({ root, home, api: gh.api, tarball: gh.tarball, quiet: true, force: true, timeout: 400 });
    const took = Date.now() - t0;
    assert.equal(r.status, 'offline');
    assert.ok(took < 3000, `시간 초과로 끝났다 (${took}ms)`);
  } finally {
    await gh.close();
  }
});

test('업데이트: GitHub 이 403(한도 초과)이면 rate_limited 로 조용히 넘어간다', async () => {
  const root = tmpDir('laratalk-upd-app5-');
  const home = tmpDir('laratalk-upd-home5-');
  const server = http.createServer((req, res) => {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end('{"message":"API rate limit exceeded"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const r = await update.runUpdate({ root, home, api: base + '/commits/main', tarball: base + '/tar.gz', quiet: true, force: true });
    assert.equal(r.status, 'rate_limited');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('업데이트: 저장소 주소가 README·코드와 같은 곳을 가리킨다', () => {
  assert.equal(update.REPO, 'ssongbin58/laratalk-pc');
  assert.match(update.API_URL, /^https:\/\/api\.github\.com\/repos\/ssongbin58\/laratalk-pc\/commits\/main$/);
  assert.match(update.TARBALL_URL, /^https:\/\/codeload\.github\.com\/ssongbin58\/laratalk-pc\/tar\.gz\/refs\/heads\/main$/);
});

test('업데이트: 실제 변경 파일로 서버 재시작 필요 여부를 구분한다', () => {
  assert.equal(update.needsServerRestart(['public/index.html', 'public/md.js', 'assets/laratalk.ico']), false);
  for (const rel of ['server.mjs', 'update.mjs', 'lib/store.mjs', 'public/lara-paths.js']) {
    assert.equal(update.needsServerRestart([rel]), true, rel);
  }
});

test('업데이트: 파일 쓰기 실패 시 앞서 쓴 파일도 원본으로 복구한다', () => {
  const root = tmpDir('laratalk-upd-rollback-');
  fs.writeFileSync(path.join(root, 'server.mjs'), '// original');
  fs.mkdirSync(path.join(root, 'blocked'));
  try {
    const applied = update.applyArchive([
      { path: 'repo/server.mjs', data: Buffer.from('// new') },
      { path: 'repo/added.mjs', data: Buffer.from('// added') },
      { path: 'repo/blocked', data: Buffer.from('cannot replace directory') },
    ], { root });
    assert.deepEqual(applied.failed, ['blocked']);
    assert.deepEqual(applied.written, []);
    assert.equal(fs.readFileSync(path.join(root, 'server.mjs'), 'utf8'), '// original');
    assert.equal(fs.existsSync(path.join(root, 'added.mjs')), false);
    assert.equal(fs.statSync(path.join(root, 'blocked')).isDirectory(), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('업데이트: 다운로드 본문이 멈춰도 시간 제한으로 끝나고 버전은 바뀌지 않는다', async () => {
  const root = tmpDir('laratalk-upd-stalled-');
  const home = path.join(root, 'data');
  fs.mkdirSync(home);
  const server = http.createServer((req, res) => {
    if (req.url === '/commits') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ sha: 'c'.repeat(40) }));
    } else {
      res.writeHead(200, { 'content-type': 'application/gzip' });
      res.flushHeaders();
      // Headers arrive; the body never finishes.
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const started = Date.now();
    const result = await update.runUpdate({ root, home, api: base + '/commits', tarball: base + '/archive', force: true, quiet: true, downloadTimeout: 250 });
    assert.equal(result.status, 'offline');
    assert.ok(Date.now() - started < 3000);
    assert.equal(update.readVersion(home), '');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
