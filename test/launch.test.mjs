// 실행 도우미 검증: 전용 창(--app)을 열 브라우저는 Chrome 먼저, Edge 는 fallback
//   node --test test/

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { browserCandidates, findBrowser } from '../lib/browser.mjs';

const CHROME_REST = 'Google\\Chrome\\Application\\chrome.exe';
const EDGE_REST = 'Microsoft\\Edge\\Application\\msedge.exe';

function fakePc() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-browser-pick-'));
  const env = {
    ProgramFiles: path.join(root, 'PF'),
    'ProgramFiles(x86)': path.join(root, 'PF86'),
    LOCALAPPDATA: path.join(root, 'LAD'),
  };
  const install = (base, rest) => {
    const p = path.join(base, rest);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, '');
    return p;
  };
  return { root, env, install };
}

test('브라우저 후보: chrome.exe 3곳이 msedge.exe 3곳보다 앞선다', () => {
  const { env } = fakePc();
  const list = browserCandidates(env);
  assert.equal(list.length, 6);
  assert.deepEqual(
    list.slice(0, 3).map((p) => p.endsWith(CHROME_REST)),
    [true, true, true],
  );
  assert.deepEqual(
    list.slice(3).map((p) => p.endsWith(EDGE_REST)),
    [true, true, true],
  );
  // 설치 위치 순서: ProgramFiles → ProgramFiles(x86) → LOCALAPPDATA
  // (윈도우 경로 구분자 \ 는 리눅스에서 파일 이름 일부라 startsWith 로 본다)
  const bases = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA];
  assert.deepEqual(
    list.slice(0, 3).map((p, i) => p.startsWith(bases[i] + path.sep) || p.startsWith(bases[i])),
    [true, true, true],
  );
});

test('브라우저 찾기: Edge 가 ProgramFiles 에 있어도 Chrome 을 고른다', () => {
  const { env, install } = fakePc();
  install(env.ProgramFiles, EDGE_REST); // 그 PC 는 Edge 가 기본 설치
  const chrome = install(env.LOCALAPPDATA, CHROME_REST); // Chrome 은 사용자 설치
  assert.equal(findBrowser(env), chrome);
});

test('브라우저 찾기: Chrome 이 없으면 Edge 로 넘어간다', () => {
  const { env, install } = fakePc();
  const edge = install(env['ProgramFiles(x86)'], EDGE_REST);
  assert.equal(findBrowser(env), edge);
});

test('브라우저 찾기: 설치 경로가 하나도 없으면 빈 문자열', () => {
  const { env, root } = fakePc();
  assert.deepEqual(browserCandidates(env).length, 6);
  assert.equal(findBrowser(env), '');
  assert.equal(findBrowser({}), '');
  fs.rmSync(root, { recursive: true, force: true });
});
