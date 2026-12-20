// 실행 도우미 검증: 전용 창(--app)을 열 브라우저는 Chrome 먼저, Edge 는 fallback
//   node --test test/

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { browserCandidates, findBrowser } from '../lib/browser.mjs';
import { openWindow } from '../launch.mjs';
import { EventEmitter } from 'node:events';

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

test('Chrome 전용 창: 공백이 있는 데이터 경로에 프로필을 만들고 다음 실행에서도 재사용', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'raratalk app '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const profile = path.join(home, 'chrome-app-profile');
  const calls = [];
  const options = {
    home, env: {}, browser: () => 'C:\\Chrome\\chrome.exe',
    spawnProcess(exe, args, opts) {
      calls.push({ exe, args, opts });
      return Object.assign(new EventEmitter(), { unref() {} });
    },
    openFallback() { assert.fail('정상 실행은 기본 브라우저로 넘기지 않는다'); },
  };
  assert.equal(openWindow(48700, options), true);
  assert.ok(fs.statSync(profile).isDirectory());
  fs.writeFileSync(path.join(profile, 'keep.txt'), 'profile');
  assert.equal(openWindow(48701, options), true);
  assert.equal(fs.readFileSync(path.join(profile, 'keep.txt'), 'utf8'), 'profile');
  assert.ok(calls[0].args.includes('--app=http://127.0.0.1:48700/'));
  assert.ok(calls[1].args.includes('--app=http://127.0.0.1:48701/'));
  for (const call of calls) {
    assert.ok(call.args.includes(`--user-data-dir=${profile}`));
    assert.ok(call.args.includes('--disable-extensions'));
    assert.ok(call.args.includes('--disable-sync'));
    assert.equal(call.opts.detached, true);
    assert.equal(call.opts.stdio, 'ignore');
  }
});

test('전용 창: 기존 프로필을 명시하면 실행 인자를 유지', () => {
  for (const [exe, env] of [['C:\\Edge\\msedge.exe', { LARATALK_USE_DEFAULT_PROFILE: '1' }], ['C:\\Chrome\\chrome.exe', { LARATALK_USE_DEFAULT_PROFILE: '1' }]]) {
    assert.equal(openWindow(48700, {
      env, browser: () => exe,
      spawnProcess(_, args) {
        assert.deepEqual(args, ['--app=http://127.0.0.1:48700/', '--window-size=1280,900', '--no-first-run', '--no-default-browser-check']);
        return Object.assign(new EventEmitter(), { unref() {} });
      },
    }), true);
  }
});

test('브라우저 없는 검증 모드에서는 검색·프로필 생성·실행을 하지 않는다', () => {
  assert.equal(openWindow(48700, {
    env: { LARATALK_NO_BROWSER: '1' },
    browser() { assert.fail('브라우저 검색 금지'); },
    spawnProcess() { assert.fail('실행 금지'); },
    openFallback() { assert.fail('대체 실행 금지'); },
  }), false);
});

test('Edge 전용 창: 명시한 선택을 우선하고 별도 프로필을 재사용한다', t => {
  const pc=fakePc(); const edge=pc.install(pc.env.ProgramFiles,EDGE_REST); pc.install(pc.env.ProgramFiles,CHROME_REST);
  t.after(()=>fs.rmSync(pc.root,{recursive:true,force:true}));
  assert.equal(findBrowser({...pc.env,RARATALK_BROWSER:'edge'}),edge);
  const argsList=[];
  for(let i=0;i<2;i++) openWindow(48700,{home:pc.root,env:{},browser:()=>edge,spawnProcess(_,args){argsList.push(args);return Object.assign(new EventEmitter(),{unref(){}});}});
  assert.ok(argsList.every(args=>args.includes('--user-data-dir='+path.join(pc.root,'edge-app-profile'))));
  assert.ok(fs.statSync(path.join(pc.root,'edge-app-profile')).isDirectory());
});

test('전용 창: 브라우저 없음·프로필 생성 실패·비동기 실행 실패 시 기본 브라우저로 대체', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'raratalk-profile-fail-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  let fallbacks = 0;
  const openFallback = (url) => { assert.equal(url, 'http://127.0.0.1:48700/'); fallbacks++; return true; };
  assert.equal(openWindow(48700, { env: {}, browser: () => '', openFallback }), true);
  fs.writeFileSync(path.join(home, 'chrome-app-profile'), 'not a directory');
  assert.equal(openWindow(48700, { home, env: {}, browser: () => 'chrome.exe', openFallback, spawnProcess() { assert.fail('프로필 생성 실패'); } }), true);
  const child = Object.assign(new EventEmitter(), { unref() {} });
  assert.equal(openWindow(48700, { home, env: {}, browser: () => 'msedge.exe', openFallback, spawnProcess: () => child }), true);
  child.emit('error', new Error('spawn failed'));
  assert.equal(fallbacks, 3);
});
