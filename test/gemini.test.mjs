// 제미나이 CLI(Gemini CLI) 연동 단위 검증 — 찾기 · 실행 인자 · 로그 다듬기 · 설치 확인
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as gemini from '../lib/gemini.mjs';

const WIN_ENV = {
  APPDATA: 'C:\\Users\\tester\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
  USERPROFILE: 'C:\\Users\\tester',
  PATH: 'C:\\Windows\\System32',
};

test('제미나이: 윈도우 %APPDATA%\\npm\\gemini.cmd 를 찾고, PATH 순서를 따른다', () => {
  const cmd = 'C:\\Users\\tester\\AppData\\Roaming\\npm\\gemini.cmd';
  const found = gemini.findOnPath({
    env: WIN_ENV,
    platform: 'win32',
    isFile: (p) => p.toLowerCase() === cmd.toLowerCase(),
  });
  assert.equal(found.path, cmd);
  assert.equal(found.kind, 'cmd');

  const exe = 'D:\\Tools\\gemini.exe';
  const picked = gemini.findOnPath({
    env: { ...WIN_ENV, PATH: 'D:\\Tools;C:\\Windows\\System32' },
    platform: 'win32',
    isFile: (p) => p.toLowerCase() === exe.toLowerCase() || p.toLowerCase() === cmd.toLowerCase(),
  });
  assert.equal(picked.path, exe, 'PATH 앞쪽의 exe 를 우선한다');
  assert.equal(gemini.findOnPath({ env: WIN_ENV, platform: 'win32', isFile: () => false }), null);
});

test('제미나이: POSIX 는 PATH 의 gemini 실행 파일을 찾는다', () => {
  const found = gemini.findOnPath({
    env: { HOME: '/home/tester', PATH: '/home/tester/.npm-global/bin:/usr/bin' },
    platform: 'linux',
    isFile: (p) => p === '/home/tester/.npm-global/bin/gemini',
  });
  assert.equal(found.path, '/home/tester/.npm-global/bin/gemini');
  assert.equal(found.kind, 'bin');
});

test('제미나이: 실행 인자 — 수정은 yolo, 읽기만은 default 승인 모드로 돌린다', () => {
  const edit = gemini.buildExecArgs({ prompt: '파일 고쳐 줘', mode: 'edit', features: { approvalMode: true, skipTrust: true } });
  assert.deepEqual(edit, ['--skip-trust', '--approval-mode', 'yolo', '-p', '파일 고쳐 줘']);
  const read = gemini.buildExecArgs({ prompt: '설명만 해 줘', mode: 'read', features: { approvalMode: true, skipTrust: true } });
  assert.deepEqual(read, ['--skip-trust', '--approval-mode', 'default', '-p', '설명만 해 줘']);
  const old = gemini.buildExecArgs({ prompt: '옛 버전', mode: 'edit', features: { approvalMode: false, skipTrust: false, yolo: true } });
  assert.deepEqual(old, ['--yolo', '-p', '옛 버전']);
  const oldRead = gemini.buildExecArgs({ prompt: '읽기', mode: 'read', features: { approvalMode: false, skipTrust: false, yolo: true } });
  assert.deepEqual(oldRead, ['-p', '읽기'], '읽기만일 때 옛 버전에는 자동 승인을 붙이지 않는다');
});

test('제미나이: 터미널 색 제어 문자(ANSI)를 지운다', () => {
  assert.equal(gemini.stripAnsi('\u001b[32m완료\u001b[0m\r\n다음 줄'), '완료\n다음 줄');
  assert.equal(gemini.stripAnsi('평문 그대로'), '평문 그대로');
});

test('제미나이: 로그인(oauth_creds.json·GEMINI_API_KEY) 상태를 파일로 본다', () => {
  const env = { HOME: '/home/tester' };
  assert.equal(gemini.authStatus({ env, platform: 'linux', fileExists: () => false }).state, 'missing');
  assert.equal(gemini.authStatus({ env: { ...env, GEMINI_API_KEY: 'k' }, platform: 'linux', fileExists: () => false }).state, 'ok');
  const oauth = '/home/tester/.gemini/oauth_creds.json';
  const ok = gemini.authStatus({
    env,
    platform: 'linux',
    fileExists: (p) => p === oauth,
    readFile: () => JSON.stringify({ access_token: 'a', refresh_token: 'r' }),
  });
  assert.equal(ok.state, 'ok');
  assert.equal(ok.path, oauth);
});

test('제미나이: 설치 확인 — 버전·옵션을 읽고, 미설치면 설치 안내에 npm i -g @google/gemini-cli 를 준다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raratalk-gemini-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const missing = await gemini.detect({
    env: { HOME: home, PATH: path.join(dir, 'empty') },
    platform: process.platform,
  });
  assert.equal(missing.installed, false);
  assert.ok(missing.guide.some((g) => g.includes('npm i -g @google/gemini-cli')), JSON.stringify(missing.guide));
  assert.ok(missing.guide.some((g) => g.includes('gemini')));

  // 실제로 실행되는 가짜 gemini 를 PATH 앞에 둔다(리눅스·맥 검증 환경).
  if (process.platform !== 'win32') {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    const file = path.join(bin, 'gemini');
    fs.writeFileSync(
      file,
      `#!${process.execPath}\n` +
        "const args = process.argv.slice(2);\n" +
        "if (args.includes('--version')) { console.log('0.71.1'); process.exit(0); }\n" +
        "if (args.includes('--help')) { console.log('Usage: gemini [options]\\n  -p, --prompt  --approval-mode  --skip-trust  --yolo'); process.exit(0); }\n" +
        "process.exit(0);\n",
      'utf8',
    );
    fs.chmodSync(file, 0o755);
    const found = await gemini.detect({ env: { HOME: home, PATH: bin + ':/usr/bin:/bin' }, platform: process.platform });
    assert.equal(found.installed, true);
    assert.equal(found.runnable, true);
    assert.equal(found.provider, 'gemini');
    assert.equal(found.version, '0.71.1');
    assert.equal(found.path, file);
    assert.equal(found.exec.approvalMode, true);
    assert.equal(found.exec.skipTrust, true);
    assert.ok(found.guide.some((g) => g.includes('로그인')), '로그인 안내를 준다');
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
