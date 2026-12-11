// 바로가기 아이콘 검증: 어떤 .lnk 이 라라톡 것인지 · 무엇을 바꿀지 정하는 규칙 · 실제 PowerShell 없이 흉내 낸 실행
//   node --test test/shortcut.test.mjs
//
// PowerShell 은 윈도우에만 있으므로 여기서는 '대신 답하는 함수(run)'로 바꿔 끼워
// 판단·저장·계획서 작성까지를 검사하고, lib/shortcut.ps1 은 글자 그대로의 규칙만 검사한다.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ICON_REL,
  LAUNCHER_NAMES,
  SHORTCUT_BASENAME,
  isLaratalkShortcut,
  parseJsonOutput,
  pickLauncher,
  planShortcutWork,
  syncDesktopShortcut,
} from '../shortcut.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 아이콘 파일이 있는 가짜 프로그램 폴더(윈도우 모양 경로 대신 실제 폴더를 쓴다). */
function fakeRoot(withLauncher = true) {
  const root = tmp('laratalk-shortcut-root-');
  fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(root, ICON_REL), Buffer.from([0, 0, 1, 0, 1, 0]));
  if (withLauncher) fs.writeFileSync(path.join(root, LAUNCHER_NAMES[0]), '@echo off\r\n');
  return root;
}

function scanOf(shortcuts, desktop = 'C:\\Users\\me\\Desktop') {
  return { ok: true, desktop, desktops: [desktop], shortcuts };
}

/* ── 어떤 바로가기가 라라톡 것인가 ─────────────────────────────────────── */

test('바로가기 판별: 라라톡 실행 단추·프로그램 폴더·이 PC 주소를 가리키면 라라톡 것', () => {
  const root = 'C:\\Users\\me\\laratalk-pc';
  const yes = [
    { target: 'D:\\raratalk-pc\\runtime\\node.exe', args: '"D:\\raratalk-pc\\launch.mjs"' },
    { target: 'C:\\Users\\me\\laratalk-pc\\라라톡PC.bat' },
    { target: 'D:\\USB\\라라톡_실행.bat' }, // 다른 폴더에 있어도 실행 단추 이름이면 라라톡
    { target: 'C:\\Users\\me\\laratalk-pc\\runtime\\node.exe', args: '"C:\\Users\\me\\laratalk-pc\\launch.mjs"' },
    { target: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', args: '--app=http://127.0.0.1:48700/' },
    { target: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', args: '--app=http://localhost:48702/' },
  ];
  const no = [
    { target: 'C:\\Program Files\\Kakao\\KakaoTalk.exe' },
    { target: 'C:\\Users\\me\\Desktop\\견적서.xlsx' },
    { target: 'C:\\Windows\\System32\\notepad.exe', args: 'C:\\Users\\me\\Desktop\\메모.txt' },
    { target: '', args: '' },
    {},
  ];
  for (const sc of yes) assert.equal(isLaratalkShortcut(sc, { root }), true, JSON.stringify(sc));
  for (const sc of no) assert.equal(isLaratalkShortcut(sc, { root }), false, JSON.stringify(sc));
});

test('바로가기 판별: 브라우저에 앱으로 설치한 바로가기(--app-id)는 건드리지 않는다', () => {
  const root = 'C:\\Users\\me\\laratalk-pc';
  const pwa = {
    target: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge_proxy.exe',
    args: '--profile-directory=Default --app-id=abcdefghijklmnop --app-url=http://127.0.0.1:48700/',
  };
  assert.equal(isLaratalkShortcut(pwa, { root }), false, '앱 설치 바로가기는 아이콘을 브라우저가 관리한다');
});

test('바로가기 판별: 다른 프로그램 폴더는 라라톡 것으로 보지 않는다', () => {
  const root = 'C:\\Users\\me\\laratalk-pc';
  const other = { target: 'C:\\Users\\me\\estimate-studio\\실행.bat' };
  assert.equal(isLaratalkShortcut(other, { root }), false);
});

/* ── 무엇을 바꿀지 정하기 ─────────────────────────────────────────────── */

test('계획: 아이콘이 다른 라라톡 바로가기만 골라 바꾼다(다른 바로가기는 건드리지 않는다)', () => {
  const root = 'C:\\Users\\me\\laratalk-pc';
  const icon = path.join(root, ICON_REL);
  const scan = scanOf([
    { path: 'C:\\Users\\me\\Desktop\\라라톡 PC.lnk', name: '라라톡 PC.lnk', target: 'C:\\Users\\me\\laratalk-pc\\라라톡PC.bat', icon: 'C:\\Windows\\System32\\cmd.exe,0' },
    { path: 'C:\\Users\\me\\Desktop\\라라톡(예전).lnk', name: '라라톡(예전).lnk', target: 'C:\\Users\\me\\laratalk-pc\\라라톡PC.bat', icon: `${icon},0` },
    { path: 'C:\\Users\\me\\Desktop\\카톡.lnk', name: '카톡.lnk', target: 'C:\\Program Files\\Kakao\\KakaoTalk.exe', icon: '' },
  ]);
  const plan = planShortcutWork(scan, { root, icon });
  assert.deepEqual(plan.update, ['C:\\Users\\me\\Desktop\\라라톡 PC.lnk'], '아이콘이 이미 같은 것은 다시 쓰지 않는다');
  assert.equal(plan.create, null, '이미 바로가기가 있으면 새로 만들지 않는다');
});

test('계획: 라라톡 바로가기가 없으면 라라톡PC.bat 을 여는 바로가기를 만든다', () => {
  const root = fakeRoot();
  const desktop = tmp('laratalk-shortcut-desktop-');
  const icon = path.join(root, ICON_REL);
  const plan = planShortcutWork(scanOf([], desktop), { root, icon });
  assert.deepEqual(plan.update, []);
  assert.ok(plan.create, '만들 계획이 있어야 한다');
  assert.equal(path.basename(plan.create.path), `${SHORTCUT_BASENAME}.lnk`);
  assert.equal(path.dirname(plan.create.path), desktop, '바탕화면에 만든다');
  assert.equal(plan.create.target, path.join(root, LAUNCHER_NAMES[0]));
  assert.equal(plan.create.workingDirectory, root);
  assert.match(plan.create.description, /라라톡 PC/);
});

test('계획: 포터블 판(라라톡PC.bat 이 없고 라라톡_실행.bat 만 있음)도 그 단추로 만든다', () => {
  const root = fakeRoot(false);
  fs.writeFileSync(path.join(root, LAUNCHER_NAMES[1]), '@echo off\r\n');
  const plan = planShortcutWork(scanOf([]), { root, icon: path.join(root, ICON_REL) });
  assert.equal(plan.create.target, path.join(root, LAUNCHER_NAMES[1]));
});

test('계획: 사용자가 지운 바로가기는 다시 만들지 않는다', () => {
  const root = fakeRoot();
  const desktop = tmp('laratalk-shortcut-desktop2-');
  const plan = planShortcutWork(scanOf([], desktop), {
    root,
    icon: path.join(root, ICON_REL),
    remembered: { created_at: '2026-12-10T01:00:00.000Z', shortcut: 'C:\\Users\\me\\Desktop\\라라톡 PC.lnk' },
  });
  assert.equal(plan.create, null);
  assert.ok(plan.notes.some((n) => n.includes('다시 만들지')));
});

test('계획: 같은 이름의 다른 바로가기가 있으면 덮어쓰지 않는다', () => {
  const root = fakeRoot();
  const desktop = tmp('laratalk-shortcut-desktop3-');
  const taken = path.join(desktop, SHORTCUT_BASENAME + '.lnk');
  const plan = planShortcutWork(
    scanOf([{ path: taken, name: path.basename(taken), target: 'C:\\Program Files\\Kakao\\KakaoTalk.exe' }], desktop),
    { root, icon: path.join(root, ICON_REL) },
  );
  assert.equal(plan.create, null);
  assert.equal(plan.update.length, 0);
});

test('계획: 실행 단추가 없으면(지워졌으면) 새로 만들지 않고 아이콘만 다룰 수 있다', () => {
  const root = fakeRoot(false);
  const plan = planShortcutWork(scanOf([]), { root, icon: path.join(root, ICON_REL) });
  assert.equal(plan.create, null);
  assert.ok(plan.notes.some((n) => n.includes('라라톡PC.bat')));
  assert.equal(pickLauncher(root), '');
});

/* ── 실제 실행 흐름(PowerShell 대신 가짜 함수) ────────────────────────── */

test('실행: 바로가기가 없으면 만들고, 만든 사실을 개인 폴더에 적어 둔다', async () => {
  const root = fakeRoot();
  const home = tmp('laratalk-shortcut-home-');
  const desktop = tmp('laratalk-shortcut-desktop-');
  const calls = [];
  let sent = null;
  const run = async (args) => {
    calls.push(args);
    if (args[0] === '-Scan') return scanOf([], desktop);
    if (args[0] === '-Plan') {
      sent = JSON.parse(fs.readFileSync(args[1], 'utf8'));
      assert.equal(fs.existsSync(args[1]), true, '계획서 파일이 있어야 한다');
      return { ok: true, updated: sent.update, created: sent.create.path, failed: [] };
    }
    throw new Error('예상 밖 호출: ' + args.join(' '));
  };
  const r = await syncDesktopShortcut({ root, home, run, platform: 'win32', log: () => {} });
  assert.equal(r.status, 'created');
  assert.deepEqual(calls.map((c) => c[0]), ['-Scan', '-Plan']);
  assert.equal(sent.icon, path.join(root, ICON_REL));
  assert.equal(sent.create.target, path.join(root, LAUNCHER_NAMES[0]));
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'desktop-shortcut.json'), 'utf8'));
  assert.equal(saved.shortcut, sent.create.path);
  assert.ok(saved.created_at);

  // 계획서 임시 파일은 남기지 않는다
  assert.equal(fs.existsSync(calls[1][1]), false);
});

test('실행: 이미 있는 바로가기는 아이콘만 바꾸고, 새로 만들거나 기록하지 않는다', async () => {
  const root = fakeRoot();
  const home = tmp('laratalk-shortcut-home2-');
  const desktop = tmp('laratalk-shortcut-desktop2-');
  const lnk = path.join(desktop, '라라톡.lnk');
  fs.writeFileSync(lnk, '');
  let sent = null;
  const run = async (args) => {
    if (args[0] === '-Scan') {
      return scanOf([
        { path: lnk, name: '라라톡.lnk', target: path.join(root, LAUNCHER_NAMES[0]), icon: 'C:\\Windows\\System32\\cmd.exe,0' },
      ], desktop);
    }
    sent = JSON.parse(fs.readFileSync(args[1], 'utf8'));
    return { ok: true, updated: sent.update, created: '', failed: [] };
  };
  const r = await syncDesktopShortcut({ root, home, run, platform: 'win32', log: () => {} });
  assert.equal(r.status, 'updated');
  assert.deepEqual(sent.update, [lnk]);
  assert.equal(sent.create, null);
  assert.equal(fs.existsSync(path.join(home, 'desktop-shortcut.json')), false);
});

test('실행: 아이콘이 이미 같으면 PowerShell 을 부르지 않는다', async () => {
  const root = fakeRoot();
  const home = tmp('laratalk-shortcut-home3-');
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    return scanOf([
      { path: 'C:\\Users\\me\\Desktop\\라라톡 PC.lnk', name: '라라톡 PC.lnk', target: path.join(root, LAUNCHER_NAMES[0]), icon: `${path.join(root, ICON_REL)},0` },
    ]);
  };
  const r = await syncDesktopShortcut({ root, home, run, platform: 'win32', log: () => {} });
  assert.equal(r.status, 'nothing');
  assert.deepEqual(calls, [['-Scan']]);
});

test('실행: 윈도우가 아니면 아무것도 하지 않는다', async () => {
  const root = fakeRoot();
  const home = tmp('laratalk-shortcut-home4-');
  const run = async () => {
    throw new Error('불리면 안 된다');
  };
  const r = await syncDesktopShortcut({ root, home, run, platform: 'linux', log: () => {} });
  assert.equal(r.status, 'unsupported');
});

test('실행: 아이콘 파일이 없으면 PowerShell 을 부르지 않고 알린다', async () => {
  const root = tmp('laratalk-shortcut-noroot-');
  const home = tmp('laratalk-shortcut-home5-');
  const run = async () => {
    throw new Error('불리면 안 된다');
  };
  const r = await syncDesktopShortcut({ root, home, run, platform: 'win32', log: () => {} });
  assert.equal(r.status, 'no-icon');
});

/* ── PowerShell 결과 읽기 · 스크립트 규칙 ─────────────────────────────── */

test('PowerShell 결과: BOM·앞뒤 잡음이 있어도 JSON 을 읽는다', () => {
  assert.deepEqual(parseJsonOutput('\uFEFF{"ok":true}\r\n'), { ok: true });
  assert.deepEqual(parseJsonOutput('경고: 뭔가\n{"ok":true,"updated":["a"]}\n'), { ok: true, updated: ['a'] });
  assert.throws(() => parseJsonOutput('아무것도 없음'));
});

test('PowerShell 스크립트: 윈도우 PowerShell 이 읽을 수 있게 ASCII 만 쓴다(한글 주석 금지)', () => {
  const ps = fs.readFileSync(path.join(APP, 'lib', 'shortcut.ps1'), 'utf8');
  // BOM 없는 .ps1 은 Windows PowerShell 이 ANSI 로 읽는다 — 한글이 있으면 글자가 깨진다.
  assert.ok(!/[^\x00-\x7F]/.test(ps), 'lib/shortcut.ps1 에 ASCII 밖 글자가 있다');
  assert.match(ps, /\[switch\]\$Scan/);
  assert.match(ps, /IconLocation/);
  assert.match(ps, /SHChangeNotify/);
});

test('아이콘 파일: .ico 하나에 16·32·48·64·128·256 여섯 크기가 들어 있다', () => {
  const ico = fs.readFileSync(path.join(APP, ICON_REL));
  assert.equal(ico.readUInt16LE(0), 0, 'ICO 예약 바이트');
  assert.equal(ico.readUInt16LE(2), 1, 'ICO 형식(type=1)');
  const count = ico.readUInt16LE(4);
  const sizes = [];
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16;
    sizes.push((ico[at] === 0 ? 256 : ico[at]) + 'x' + (ico[at + 1] === 0 ? 256 : ico[at + 1]));
  }
  assert.deepEqual(sizes.sort(), ['128x128', '16x16', '256x256', '32x32', '48x48', '64x64']);
  assert.ok(fs.statSync(path.join(APP, ICON_REL)).size > 1000, '.ico 가 비어 있으면 안 된다');
  for (const rel of ['assets/laratalk-icon.png', 'assets/laratalk-icon-192.png', 'assets/laratalk-icon-180.png']) {
    const p = path.join(APP, rel);
    assert.ok(fs.existsSync(p), rel);
    assert.ok(fs.statSync(p).size > 1000, rel);
  }
});
