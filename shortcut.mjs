// 라라톡 PC — 바탕화면 바로가기(.lnk)에 라라랜드 가족 일러스트 아이콘을 입힌다.
//
//   node shortcut.mjs --create   … 바로가기가 있으면 아이콘만 새로 입히고, 없으면 하나 만든다
//   node shortcut.mjs --refresh  … 이미 있는 바로가기의 아이콘만 새로 입힌다
//   node shortcut.mjs --print    … 바꾸지 않고, 무엇이 있는지만 보여 준다
//   node shortcut.mjs --sync     … 라라톡PC.bat 이 시작할 때 조용히 부른다(실패해도 그냥 넘어감)
//
// 지키는 것
//   · 바로가기의 대상(무엇을 여는지)·이름은 건드리지 않는다. 바꾸는 것은 아이콘 하나다.
//   · 이미 있는 '내 바로가기'를 지우거나 덮어쓰지 않는다. 없을 때만 '라라톡 PC' 하나를 새로 만든다.
//   · 한 번 만들어 둔 바로가기를 사용자가 지우면 다시 만들지 않는다(지운 뜻을 존중한다).
//   · 윈도우가 아니면(리눅스·맥) 아무 일도 하지 않는다.
//   · PowerShell 스크립트(lib/shortcut.ps1)는 윈도우에 기본으로 있는 것만 쓴다 — 추가 설치 없음.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import * as store from './lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PS_SCRIPT = path.join(HERE, 'lib', 'shortcut.ps1');

/** 아이콘 파일(저장소 안, 자동 업데이트가 같이 내려받는다). */
export const ICON_REL = path.join('assets', 'laratalk.ico');
/** 없는 폴더에 만들 때 쓰는 바로가기 이름(확장자 제외). */
export const SHORTCUT_BASENAME = '라라톡 PC';
/** 이 이름의 실행 파일을 가리키면 라라톡 바로가기로 본다(포터블 판 포함). */
export const LAUNCHER_NAMES = ['라라톡PC.bat', '라라톡_실행.bat'];
/** 만든 바로가기의 설명(탐색기에서 마우스를 올리면 보인다). */
export const SHORTCUT_DESC = '라라톡 PC — 라라 대화 + 견적 도구';

const norm = (s) => String(s || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

/** PowerShell 은 항목이 하나면 배열 대신 값 하나를 보낼 수 있다 — 항상 목록으로 받는다. */
const toList = (v) => (v === null || v === undefined || v === '' ? [] : Array.isArray(v) ? v : [v]);

/** 이 폴더의 실행 단추(라라톡PC.bat → 없으면 라라톡_실행.bat). */
export function pickLauncher(root) {
  for (const name of LAUNCHER_NAMES) {
    const p = path.join(root, name);
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return '';
}

/**
 * 이 바로가기가 라라톡 것인가.
 *  · 라라톡PC.bat / 라라톡_실행.bat 을 가리키거나
 *  · 이 프로그램 폴더 안의 파일을 가리키거나
 *  · 주소에 laratalk / 이 PC의 라라톡 주소(127.0.0.1:487xx)가 들어 있으면 그렇다.
 */
export function isLaratalkShortcut(sc, { root = HERE, launchers = LAUNCHER_NAMES } = {}) {
  const target = norm(sc && sc.target);
  const args = norm(sc && sc.args);
  const blob = `${target} ${args}`.trim();
  if (!blob) return false;
  // 브라우저에 '앱으로 설치'한 바로가기(--app-id=)는 그 앱의 아이콘을 브라우저가 관리한다.
  // 여기서 손대면 앱 연결이 어깨질 수 있으므로 건드리지 않는다(그 아이콘도 이미 같은 가족 그림).
  if (args.includes('--app-id=')) return false;
  for (const name of launchers) {
    if (target.endsWith('\\' + name.toLowerCase())) return true;
  }
  const base = norm(root);
  if (base && (target === base || target.startsWith(base + '\\') || blob.includes(base + '\\'))) return true;
  if (blob.includes('raratalk') || blob.includes('laratalk')) return true;
  if (/127\.0\.0\.1:487\d\d/.test(blob) || /localhost:487\d\d/.test(blob)) return true;
  return false;
}

/**
 * 무엇을 할지 정한다(바꾸기만 하고 실행은 PowerShell 이 한다).
 * @returns {{update: string[], create: null|{path:string,target:string,workingDirectory:string,description:string}, notes: string[]}}
 */
export function planShortcutWork(scan, { root = HERE, icon, kind = 'create', remembered = null } = {}) {
  const notes = [];
  const plan = { update: [], create: null, notes };
  if (!scan || scan.ok !== true) {
    notes.push('바탕화면을 읽지 못했어요');
    return plan;
  }
  const iconNorm = norm(icon);
  const list = toList(scan.shortcuts);
  const matches = list.filter((sc) => isLaratalkShortcut(sc, { root }));

  for (const sc of matches) {
    const have = norm(sc.icon).replace(/,\d+$/, '');
    if (have !== iconNorm) plan.update.push(sc.path);
  }
  if (matches.length) {
    notes.push(`${SHORTCUT_BASENAME} 바로가기 ${matches.length}개를 찾았어요`);
  }

  if (kind !== 'create') return plan;
  if (matches.length) return plan;
  if (remembered && remembered.created_at) {
    // 예전에 만들어 준 바로가기가 사라졌다 — 사용자가 지운 것으로 보고 다시 만들지 않는다
    notes.push('예전에 만든 바로가기가 지워져 있어 다시 만들지 않았어요');
    return plan;
  }
  const launcher = pickLauncher(root);
  if (!launcher) {
    notes.push('라라톡PC.bat 을 찾지 못해 바로가기를 만들지 못했어요');
    return plan;
  }
  if (!scan.desktop) {
    notes.push('바탕화면 폴더를 찾지 못했어요');
    return plan;
  }
  const wanted = path.join(scan.desktop, SHORTCUT_BASENAME + '.lnk');
  if (list.some((sc) => norm(sc.path) === norm(wanted))) {
    // 같은 이름의 다른 바로가기가 이미 있다 — 덮어쓰지 않는다
    notes.push(`바탕화면에 '${SHORTCUT_BASENAME}.lnk' 가 이미 있어 그대로 두었어요`);
    return plan;
  }
  plan.create = { path: wanted, target: launcher, workingDirectory: root, description: SHORTCUT_DESC };
  notes.push(`바탕화면에 '${SHORTCUT_BASENAME}' 바로가기를 만들 예정입니다`);
  return plan;
}

/* ── PowerShell 다루기 ──────────────────────────────────────────────────── */

function powershellPath() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const full = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    if (fs.existsSync(full)) return full;
  } catch {}
  return 'powershell.exe';
}

/** lib/shortcut.ps1 을 부르고 JSON 결과를 돌려준다(기본 실행기). */
export function runPowerShell(args, { timeout = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      powershellPath(),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PS_SCRIPT, ...args],
      { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const e = new Error(`powershell 실패: ${(stderr || err.message || '').toString().trim().slice(0, 300)}`);
          e.code = err.code;
          reject(e);
          return;
        }
        resolve(parseJsonOutput(stdout));
      },
    );
  });
}

/** PowerShell 이 뱉은 JSON 을 읽는다(앞뒤에 섞인 잡음·BOM 은 걸러 낸다). */
export function parseJsonOutput(text) {
  const s = String(text || '').replace(/^\uFEFF/, '').trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a === -1 || b <= a) throw new Error('powershell 결과를 읽지 못했습니다');
  return JSON.parse(s.slice(a, b + 1));
}

/**
 * 바탕화면 바로가기를 살펴보고 아이콘을 입힌다(필요할 때만 바로가기를 만든다).
 * @returns {{status:string, updated?:string[], created?:string, notes?:string[]}}
 */
export async function syncDesktopShortcut({
  root = HERE,
  home = store.homeDir(),
  kind = 'create',
  run = runPowerShell,
  log = store.log,
  platform = process.platform,
  dryRun = false,
} = {}) {
  if (platform !== 'win32') return { status: 'unsupported', notes: ['윈도우가 아니라 바로가기를 다루지 않았어요'] };
  const icon = path.join(root, ICON_REL);
  if (!fs.existsSync(icon)) return { status: 'no-icon', notes: [`.ico 파일이 없어요 (${ICON_REL})`] };

  let scan;
  try {
    scan = await run(['-Scan']);
  } catch (e) {
    log('[shortcut] 바탕화면을 읽지 못했어요:', e && e.message ? e.message : String(e));
    return { status: 'error', notes: ['바탕화면을 읽지 못했어요'] };
  }

  const stateFile = path.join(home, 'desktop-shortcut.json');
  const remembered = store.readJson(stateFile);
  const plan = planShortcutWork(scan, { root, icon, kind, remembered });
  if (dryRun || (!plan.update.length && !plan.create)) {
    return { status: dryRun ? 'dry-run' : 'nothing', notes: plan.notes, scan };
  }

  const planFile = path.join(os.tmpdir(), `laratalk-shortcut-${process.pid}-${Date.now()}.json`);
  try {
    fs.writeFileSync(
      planFile,
      JSON.stringify({ icon, update: plan.update, create: plan.create }, null, 2),
      'utf8',
    );
    const res = await run(['-Plan', planFile]);
    if (plan.create && res && res.created) {
      store.writeJson(stateFile, {
        created_at: new Date().toISOString(),
        shortcut: plan.create.path,
        icon,
      });
    }
    return {
      status: plan.create && res && res.created ? 'created' : plan.update.length ? 'updated' : 'nothing',
      updated: toList(res && res.updated),
      created: (res && res.created) || '',
      failed: toList(res && res.failed),
      notes: plan.notes,
    };
  } catch (e) {
    log('[shortcut] 아이콘을 바꾸지 못했어요:', e && e.message ? e.message : String(e));
    return { status: 'error', notes: ['아이콘을 바꾸지 못했어요'] };
  } finally {
    try {
      fs.unlinkSync(planFile);
    } catch {}
  }
}

/** 실행을 막지 않도록 따로 띄운다(라라톡PC.bat 이 창을 열기 전에 부른다). */
export function spawnShortcutSync({ root = HERE, home = store.homeDir() } = {}) {
  if (process.platform !== 'win32') return false;
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--sync'], {
      cwd: root,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, LARATALK_HOME: home, LARATALK_SHORTCUT_ROOT: root },
    });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/* ── 실행 ────────────────────────────────────────────────────────────────── */

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const argv = process.argv.slice(2);
  const quiet = argv.includes('--sync');
  const dryRun = argv.includes('--print');
  const kind = dryRun || argv.includes('--refresh') ? 'refresh' : 'create';
  const root = process.env.LARATALK_SHORTCUT_ROOT || HERE;
  const say = (msg) => console.log(msg);

  syncDesktopShortcut({ root, kind, dryRun })
    .then((r) => {
      if (quiet) return;
      if (dryRun) {
        if (r.status === 'unsupported') return say('윈도우에서만 바로가기 아이콘을 다룹니다.');
        const scan = r.scan || { desktops: [], shortcuts: [] };
        say(`바탕화면: ${(scan.desktops || []).join(' · ') || '(찾지 못함)'}`);
        const list = toList(scan.shortcuts).filter((sc) => isLaratalkShortcut(sc, { root }));
        if (!list.length) {
          say('라라톡 바로가기: 없음');
        } else {
          say(`라라톡 바로가기 ${list.length}개:`);
          for (const sc of list) {
            const have = norm(sc.icon).replace(/,\d+$/, '') === norm(path.join(root, ICON_REL)) ? '가족 일러스트' : sc.icon || '(아이콘 없음)';
            say(`  · ${sc.name}  →  ${sc.target || '(대상 없음)'}   [${have}]`);
          }
        }
        return;
      }
      if (r.status === 'unsupported') return say('윈도우에서만 바로가기 아이콘을 다룹니다.');
      if (r.status === 'no-icon') return say(`아이콘 파일이 없어요: ${ICON_REL}`);
      if (r.status === 'error') return say((r.notes || []).join('\n') || '바로가기를 다루지 못했어요.');
      if (r.status === 'created') {
        say(`바탕화면에 '${SHORTCUT_BASENAME}' 바로가기를 만들고 가족 일러스트 아이콘을 입혔어요.`);
        say('   (탐색기 화면이 바로 바뀌지 않으면 바탕화면을 한 번 눌렀다 떼거나 F5 를 눌러 주세요.)');
        return;
      }
      if (r.status === 'updated') {
        say(`바로가기 ${r.updated.length}개의 아이콘을 가족 일러스트로 바꿨어요.`);
        for (const p of r.updated) say(`  · ${path.basename(p)}`);
        if ((r.failed || []).length) say(`  (바꾸지 못한 것 ${r.failed.length}개)`);
        return;
      }
      say('바꿀 바로가기가 없어요(이미 가족 일러스트 아이콘이거나, 라라톡 바로가기를 찾지 못했어요).');
      for (const n of r.notes || []) say(`  · ${n}`);
    })
    .catch((e) => {
      if (quiet) return;
      console.error('바로가기 처리 중 문제:', e && e.message ? e.message : e);
    })
    .finally(() => setTimeout(() => process.exit(0), 50));
}
