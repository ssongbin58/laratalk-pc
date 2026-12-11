// 브라우저 E2E 검증(Chromium headless)
//   3단(1440×900) · 2단(1024×768) · 좁은 창 6탭(760×800) · 실시간 수신 · 한글 IME Enter
//   · 카드 답변 · 첨부(파일 선택/붙여넣기/끌어놓기/전송) · 사이드바 오늘 일정 · 콘솔 오류 0건
//   node test/e2e.browser.mjs
// 실행 전에 서버·가짜 피클 서버를 스스로 띄운다.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMockPickle } from './mock-pickle.mjs';

// playwright-core 는 검증 환경에만 있는 도구다(배포본에는 필요 없다).
const PW_PATH = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const pwMod = await import(PW_PATH);
const chromium = pwMod.chromium || (pwMod.default && pwMod.default.chromium);
if (!chromium) throw new Error('playwright-core 를 불러오지 못했습니다: ' + PW_PATH);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');
const ART = path.join(HERE, 'artifacts');
const EXE = process.env.CHROMIUM_PATH || '/workspace/.toolchain/browsers/chromium_headless_shell-1148/chrome-linux/headless_shell';

let failures = 0;
function check(name, ok, detail) {
  if (ok) console.log('  ✓ ' + name);
  else {
    failures++;
    console.log('  ✗ ' + name + (detail ? ' — ' + detail : ''));
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 화면 확인용 진짜 그림(320×200 PNG)
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAADVklEQVR42u3TsQ0AMQwDsew/7ddfZYhUOtALEJBx53+47+G4XO67ewzN5QrY0FyugLlcroC5XAEbmssVsKG5XAFzuVwBc7kCNjSXK2AulytgLlfAhuZyBWxoLlfAXC5XwFyugA3N5QrYg7lcAXO5XAFzuZGAjcXl7roC5nIFbGguV8BcLlfAXK6ADc3lCtjQXK6AuVyugLlcARuayxUwl8sVMJcrYENzuQI2NJcrYC6XK2AuV8CG5nIF7MFcroC5XK6AudxKwMbicnddAXO5AjY0lytgLpcrYC5XwIbmcgVsaC5XwFwuV8BcroANzeUKmMvlCpjLFbChuVwBG5rLFTCXyxUwlytgQ3O5AvZgLlfAXC5XwFxuJWBjcbm7roC5XAEbmssVMJfLFTCXK2BDc7kCNjSXK2AulytgLlfAhuZyBczlcgXM5QrY0FyugA3N5QqYy+UKmMsVsKG5XAF7MJcrYC6XK2AutxKwsbjcXVfAXK6ADc3lCpjL5QqYyxWwoblcARuayxUwl8sVMJcrYENzuQLmcrkC5nIFbGguV8CG5nIFzOVyBczlCtjQXK6APZjLFTCXyxUwl1sJ2Fhc7q4rYC5XwIbmcgXM5XIFzOUK2NBcroANzeUKmMvlCpjLFbChuVwBc7lcAXO5AjY0lytgQ3O5AuZyuQLmcgVsaC5XwB7M5QqYy+UKmMutBGwsLnfXFTCXK2BDc7kC5nK5AuZyBWxoLlfAhuZyBczlcgXM5QrY0FyugLlcroC5XAEbmssVsKG5XAFzuVwBc7kCNjSXK2AP5nIFzOVyBczlVgI2Fpe76wqYyxWwoblcAXO5XAFzuQI2NJcrYENzuQLmcrkC5nIFbGguV8BcLlfAXK6ADc3lCtjQXK6AuVyugLlcARuayxWwB3O5AuZyuQLmcisBG4vL3XUFzOUK2NBcroC5XK6AuVwBG5rLFbChuVwBc7lcAXO5AjY0lytgLpcrYC5XwIbmcgVsaC5XwFwuV8BcroANzeUK2IO5XAFzuVwBc7mVgI3F5e66AuZyBWxoLlfAXC5XwFyugA3N5QrY0FyugLlcroC5XAEbmssVMJfLFTCXK2BDc7kCNjSXK2AulytgLlfAhuZyBezBXK6AuVyugLnciHsBtXvwBGBDumQAAAAASUVORK5CYII=';
const PNG = Buffer.from(PNG_B64, 'base64');

async function startApp({ home, port, baseUrl, seed, extraEnv }) {
  if (seed) {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'session.json'), JSON.stringify(seed), 'utf8');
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
      ...(extraEnv || {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    for (let p = port; p < port + 4; p++) {
      try {
        const res = await fetch(`http://127.0.0.1:${p}/api/health`, { signal: AbortSignal.timeout(300) });
        if (res.ok) return { port: p, base: `http://127.0.0.1:${p}`, child, log: () => log };
      } catch {}
    }
  }
  throw new Error('서버 기동 실패: ' + log.slice(-800));
}

async function stopApp(app) {
  try {
    await fetch(app.base + '/api/local/shutdown', { method: 'POST', headers: { 'x-laratalk': '1' } });
  } catch {}
  await sleep(300);
  try {
    app.child.kill('SIGKILL');
  } catch {}
}

async function watchErrors(page, list) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // 웹폰트(Pretendard) CDN 이 막힌 PC(오프라인)에서는 그 요청만 실패한다.
    // 화면은 맑은 고딕으로 정상이므로 이 소리만 걸러 낸다.
    const url = (m.location && m.location().url) || '';
    if (/cdn\.jsdelivr\.net/i.test(url)) return;
    list.push(m.text() + (url ? ' (' + url + ')' : ''));
  });
  page.on('pageerror', (e) => list.push('pageerror: ' + e.message));
}

async function main() {
  fs.mkdirSync(ART, { recursive: true });
  const samplePng = path.join(ART, 'attach-sample.png');
  fs.writeFileSync(samplePng, PNG);

  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-browser-'));
  // 🛠️ PC 작업(코덱스) 시험용 가짜 codex (진짜 코덱스는 부르지 않는다)
  const codexBin = path.join(home, 'fakebin');
  fs.mkdirSync(codexBin, { recursive: true });
  const codexFile = path.join(codexBin, 'codex');
  fs.writeFileSync(
    codexFile,
    `#!${process.execPath}\n` +
      "const args = process.argv.slice(2);\n" +
      "const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');\n" +
      "if (args[0] === '--version') { console.log('codex-cli 9.9.9'); process.exit(0); }\n" +
      "if (args[0] === 'exec' && args.includes('--help')) { console.log('  --json  --cd  --sandbox  --skip-git-repo-check'); process.exit(0); }\n" +
      "let input = '';\n" +
      "process.stdin.on('data', (d) => (input += d));\n" +
      "process.stdin.on('end', () => {\n" +
      "  say({ type: 'thread.started' });\n" +
      "  say({ type: 'item.started', item: { type: 'command_execution', command: 'dir' } });\n" +
      "  say({ type: 'item.completed', item: { type: 'command_execution', command: 'dir', aggregated_output: 'a.txt\\nb.txt', exit_code: 0 } });\n" +
      "  say({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'a.txt' }] } });\n" +
      "  say({ type: 'item.completed', item: { type: 'agent_message', text: '받은 지시: ' + input.trim() } });\n" +
      "  say({ type: 'turn.completed', usage: { input_tokens: 120, output_tokens: 7 } });\n" +
      "  setTimeout(() => process.exit(0), 20);\n" +
      "});\n",
    'utf8',
  );
  fs.chmodSync(codexFile, 0o755);
  const codexWork = path.join(home, 'codex-project');
  fs.mkdirSync(codexWork, { recursive: true });
  // 코덱스 로그인(auth.json)까지 갖춘 상태로 시험한다 — 실제 PC 와 같은 '준비됨'.
  const codexHome = path.join(home, 'codex-home');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'auth.json'), JSON.stringify({ tokens: { access_token: 'test' } }), 'utf8');
  const app = await startApp({
    home,
    port: 48960,
    baseUrl: mock.baseUrl,
    seed: { login_session_token: 'ls_mock_1', room_id: 'mock-room', user_id: 'user-live-test' },
    extraEnv: { LARATALK_CODEX_PATH: codexFile, CODEX_HOME: codexHome },
  });

  const browser = await chromium.launch({
    executablePath: EXE,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const consoleErrors = [];
  await watchErrors(page, consoleErrors);

  console.log('\n[1] 1440×900 — 사이드바 · 라라 대화 · 작업판 3단');
  await page.goto(app.base + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate((b64) => {
    window.__PNG_B64 = b64;
  }, PNG_B64);
  await page.waitForSelector('#chatBody', { timeout: 5000 });
  await page.waitForFunction(() => document.querySelectorAll('#chatBody .msg').length > 0, null, { timeout: 8000 });
  check('왼쪽 사이드바가 보인다', await page.locator('#sidebar').isVisible());
  const modalHost = await page.evaluate(() => {
    const el = document.getElementById('cardPanel');
    // 창(모달) 셋은 모두 body 바로 아래에 있어야 한다(토스트 안으로 들어가면 showToast 가 지운다).
    const strays = ['connPanel', 'cardPanel', 'archViewer'].filter((id) => {
      const m = document.getElementById(id);
      return !m || m.parentElement !== document.body;
    });
    return { has: !!el, inBody: !!el && el.parentElement === document.body, modals: document.querySelectorAll('.conn-modal').length, strays };
  });
  check('명함·보관함 창이 본문 바로 아래에 있다(토스트에 삼켜지지 않음)', modalHost.has && modalHost.inBody && modalHost.modals === 3 && modalHost.strays.length === 0, JSON.stringify(modalHost));
  check('가운데 대화와 오른쪽 작업판이 함께 보인다', (await page.locator('#chatView').isVisible()) && (await page.locator('#paneDoc').isVisible()));
  const cols = await page.evaluate(() => {
    const r = (id) => document.getElementById(id).getBoundingClientRect();
    return { ws: r('workspace').width, side: r('sidebar').width, chat: r('chatView'), doc: r('paneDoc') };
  });
  check('사이드바 폭이 250~275px', cols.side >= 250 && cols.side <= 275, String(cols.side));
  check('가운데:오른쪽이 28:72~58:42 안쪽', cols.chat.width / cols.ws > 0.28 && cols.chat.width / cols.ws < 0.58, `${Math.round((cols.chat.width / cols.ws) * 100)}%`);
  check('대화와 작업판이 겹치지 않는다', cols.doc.left >= cols.chat.right - 1, JSON.stringify({ chatRight: cols.chat.right, docLeft: cols.doc.left }));
  check('사이드바 머리에 라라톡 · 카마스터', (await page.locator('.sb-brand').innerText()).includes('라라톡') && (await page.locator('.sb-brand').innerText()).includes('카마스터'));
  check('노란 원형 아바타가 있다', (await page.locator('#sbAva').innerText()).trim().length > 0);
  check('사이드바 아래에 연결 배지·설정·로그아웃·소속', (await page.locator('.sb-foot').innerText()).includes('연결됨') && (await page.locator('.sb-foot').innerText()).includes('피클 연결') && (await page.locator('.sb-foot').innerText()).includes('로그아웃') && (await page.locator('.sb-foot').innerText()).includes('어등대리점'));
  check('연결 배지가 연결됨', (await page.locator('#connText').textContent()).includes('연결됨'));
  check('대화 머리에 💬 라라 실시간 대화', (await page.locator('#chatName').textContent()).includes('라라 실시간 대화'));
  check('대화 머리에 연결 배지·새로고침', (await page.locator('#chatConnBadge').isVisible()) && (await page.locator('#chatRefreshBtn').isVisible()));
  check('오른쪽은 기본이 📄 단일 안내', await page.locator('#singleView').isVisible());
  check('비교·답문의는 이때 숨는다', !(await page.locator('#compareView').isVisible()) && !(await page.locator('#replyView').isVisible()));
  check('작업판 탭 5개가 보인다', (await page.locator('.doc-tabs button').count()) === 5 && (await page.locator('#dtabSingle').isVisible()));
  check('위의 5개 탭은 넓은 창에서 숨는다', !(await page.locator('#tabSingle').isVisible()));
  check('가운데 폭 조절 손잡이가 있다', await page.locator('#paneResizer').isVisible());
  check('6개 탭이 DOM에는 그대로 있다(기존 기능 보존)', (await page.locator('.view-tabs button').count()) === 6);
  const seedText = await page.locator('#chatBody').innerText();
  check('불러온 대화가 보인다', seedText.includes('오후 2시에 상담'));
  check('마크다운 굵게가 렌더된다', (await page.locator('#chatBody .bubble strong').count()) >= 1);
  check('선택 카드가 그려진다', (await page.locator('.pcard-opt').count()) === 2);
  check('내 말풍선과 라라 말풍선이 구분된다', (await page.locator('.msg.me').count()) >= 1 && (await page.locator('.msg.her').count()) >= 2);
  const bubbleColor = await page.evaluate(() => {
    const me = document.querySelector('.msg.me .bubble');
    const her = document.querySelector('.msg.her .bubble');
    return { me: me ? getComputedStyle(me).backgroundColor : '', her: her ? getComputedStyle(her).backgroundColor : '' };
  });
  check('내 말풍선은 짙은 웜차콜', bubbleColor.me === 'rgb(44, 39, 33)', bubbleColor.me);
  check('라라 말풍선은 흰색', bubbleColor.her === 'rgb(255, 255, 255)', bubbleColor.her);
  const sideColor = await page.evaluate(() => getComputedStyle(document.getElementById('sidebar')).backgroundColor);
  check('사이드바는 웜 샌드/베이지', sideColor === 'rgb(239, 233, 219)', sideColor);
  const docColor = await page.evaluate(() => getComputedStyle(document.getElementById('paneDoc')).backgroundColor);
  check('작업판은 웜 크림/아이보리', docColor === 'rgb(251, 249, 244)', docColor);
  await page.screenshot({ path: path.join(ART, '01-wide-3col.png') });

  console.log('\n[1b] 사이드바 접기/열기');
  await page.click('#sideCollapseBtn');
  await sleep(350);
  check('접으면 사이드바가 숨는다', !(await page.locator('#sidebar').isVisible()));
  check('대화 머리에 여는 버튼이 생긴다', await page.locator('#sideOpenBtn').isVisible());
  check('접어도 대화·작업판은 그대로', (await page.locator('#chatView').isVisible()) && (await page.locator('#paneDoc').isVisible()));
  await page.click('#sideOpenBtn');
  await sleep(350);
  check('다시 열린다', await page.locator('#sidebar').isVisible());

  console.log('\n[1c] 가운데 폭 조절 손잡이');
  const chatW0 = await page.evaluate(() => Math.round(document.getElementById('chatView').getBoundingClientRect().width));
  const rz = await page.locator('#paneResizer').boundingBox();
  await page.mouse.move(rz.x + rz.width / 2, rz.y + 240);
  await page.mouse.down();
  await page.mouse.move(rz.x + rz.width / 2 + 90, rz.y + 240, { steps: 8 });
  await page.mouse.up();
  await sleep(350);
  const chatW1 = await page.evaluate(() => Math.round(document.getElementById('chatView').getBoundingClientRect().width));
  check('끌면 대화 칸 폭이 바뀐다', Math.abs(chatW1 - chatW0) > 40, `${chatW0} → ${chatW1}`);
  check('바꾼 폭이 이 PC에 저장된다', (await page.evaluate(() => localStorage.getItem('lara_split'))) !== null);
  const docStill = await page.locator('#paneDoc').isVisible();
  check('폭을 바꿔도 작업판은 그대로 보인다', docStill);
  await page.locator('#paneResizer').dblclick();
  await sleep(350);
  const chatW2 = await page.evaluate(() => Math.round(document.getElementById('chatView').getBoundingClientRect().width));
  check('두 번 누르면 기본 폭으로 돌아온다', Math.abs(chatW2 - chatW0) < 12, `${chatW2} vs ${chatW0}`);

  console.log('\n[2] 실시간 수신 (1초 안쪽)');
  const before = await page.locator('#chatBody .msg').count();
  const t0 = Date.now();
  await fetch(mock.baseUrl + '/__mock/emit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'assistant', id: 'live-browser-1', text: '<bubble>방금 도착한 실시간 답장입니다.</bubble>' }),
  });
  let live = false;
  for (let i = 0; i < 30; i++) {
    await sleep(100);
    const txt = await page.locator('#chatBody').innerText();
    if (txt.includes('방금 도착한 실시간 답장')) {
      live = true;
      break;
    }
  }
  check('새 메시지가 2초 안에 화면에 뜬다', live, `${Date.now() - t0}ms`);
  check('메시지 수가 늘었다', (await page.locator('#chatBody .msg').count()) > before);
  await page.screenshot({ path: path.join(ART, '02-live.png') });

  console.log('\n[2a] 라라가 downloads/ 에 만든 그림도 대화창에 뜬다');
  await fetch(mock.baseUrl + '/__mock/emit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      role: 'assistant',
      id: 'live-inline-img-1',
      text: '<bubble>![아기맹수 라오](downloads/lao-baby-tiger-2026-12-10.png)</bubble>',
      inline_images: { 'downloads/lao-baby-tiger-2026-12-10.png': 'attachments/2026-12-10/lao-baby-tiger-8a1f.png' },
    }),
  });
  let inlineSrc = '';
  for (let i = 0; i < 30; i++) {
    await sleep(100);
    inlineSrc = await page.evaluate(() => {
      const img = Array.from(document.querySelectorAll('#chatBody img')).find((el) => (el.getAttribute('alt') || '').includes('라오'));
      return img ? img.getAttribute('src') : '';
    });
    if (inlineSrc) break;
  }
  check(
    'downloads/ 그림이 첨부 주소로 바뀌어 그려진다',
    inlineSrc === '/api/local/attachment?path=attachments%2F2026-12-10%2Flao-baby-tiger-8a1f.png',
    inlineSrc || '그림 없음',
  );
  const inlineLoaded = await page.evaluate(async () => {
    const img = Array.from(document.querySelectorAll('#chatBody img')).find((el) => (el.getAttribute('alt') || '').includes('라오'));
    return img ? img.complete && img.naturalWidth > 0 : false;
  });
  check('그림이 실제로 받아졌다(깨지지 않음)', inlineLoaded);

  console.log('\n[2b] 줄기가 끊겼다가 다시 붙을 때 배지');
  await fetch(mock.baseUrl + '/__mock/drop', { method: 'POST' });
  let sawReconnect = false;
  for (let i = 0; i < 25; i++) {
    await sleep(120);
    const txt = await page.locator('#connText').textContent();
    if (txt.includes('재연결')) {
      sawReconnect = true;
      break;
    }
  }
  check('끊기면 재연결 중으로 표시', sawReconnect);
  let backOnline = false;
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    if ((await page.locator('#connText').textContent()).includes('연결됨')) {
      backOnline = true;
      break;
    }
  }
  check('다시 붙으면 연결됨으로 돌아온다', backOnline);

  console.log('\n[3] 한글 IME — 조합 중 Enter 한 번으로 전송');
  // 윈도우 크롬·엣지의 한글 IME 순서를 그대로 흉내 낸다:
  //   keydown(key=Enter, keyCode=229, isComposing) → 조합 확정(compositionend) → input
  await page.evaluate(() => {
    window.__imeKey = (ta, opts) => {
      const o = opts || {};
      const ev = new KeyboardEvent('keydown', {
        key: o.key || 'Enter',
        code: o.code || 'Enter',
        bubbles: true,
        cancelable: true,
        isComposing: !!o.isComposing,
        shiftKey: !!o.shiftKey,
      });
      Object.defineProperty(ev, 'keyCode', { get: () => (o.keyCode == null ? 13 : o.keyCode) });
      Object.defineProperty(ev, 'which', { get: () => (o.keyCode == null ? 13 : o.keyCode) });
      ta.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
  });
  const waitSent = async (n, ms = 4000) => {
    const started = Date.now();
    while (Date.now() - started < ms) {
      if (mock.state.sent.length >= n) return true;
      await sleep(50);
    }
    return false;
  };

  // ① 조합 중 Enter 한 번 (마지막 글자 '합' 이 아직 조합 안에 있는 상태)
  let sentBefore = mock.state.sent.length;
  await page.click('#chatInput');
  await page.fill('#chatInput', '');
  await page.evaluate(() => {
    const ta = document.getElementById('chatInput');
    ta.value = '한글조';
    ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '합' }));
    window.__imeKey(ta, { keyCode: 229, isComposing: true });
    // 브라우저(IME)가 조합을 확정한다 — Enter 의 기본 동작
    ta.value = '한글조합';
    ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '합' }));
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  let got = await waitSent(sentBefore + 1);
  check('조합 중 Enter 한 번이면 바로 전송된다', got, `보낸 수 ${mock.state.sent.length - sentBefore}`);
  check(
    '마지막 조합 글자까지 그대로 실려 간다',
    got && mock.state.sent[sentBefore].text === '한글조합',
    got ? JSON.stringify(mock.state.sent[sentBefore].text) : '',
  );
  check('보낸 뒤 입력창이 깨끗이 비워진다', (await page.inputValue('#chatInput')) === '');
  await sleep(400);
  check('Enter 한 번에 한 번만 전송된다', mock.state.sent.length === sentBefore + 1, `보낸 수 ${mock.state.sent.length - sentBefore}`);
  check('내 말풍선에 마지막 글자까지 보인다', (await page.locator('#chatBody').innerText()).includes('한글조합'));

  // ② 조합 중 Enter 연타 — 두 번 가면 안 된다
  sentBefore = mock.state.sent.length;
  await page.evaluate(() => {
    const ta = document.getElementById('chatInput');
    ta.focus();
    ta.value = '연타확인';
    ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '인' }));
    window.__imeKey(ta, { keyCode: 229, isComposing: true });
    window.__imeKey(ta, { keyCode: 229, isComposing: true });
    ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '인' }));
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  got = await waitSent(sentBefore + 1);
  await sleep(400);
  check('조합 중 Enter 를 연타해도 한 번만 간다', got && mock.state.sent.length === sentBefore + 1, `보낸 수 ${mock.state.sent.length - sentBefore}`);
  check('연타한 글도 그대로 전송된다', got && mock.state.sent[sentBefore].text === '연타확인', got ? JSON.stringify(mock.state.sent[sentBefore].text) : '');

  // ③ 조합이 먼저 끝나고 Enter 가 keyCode 229 로 오는 경로
  sentBefore = mock.state.sent.length;
  await page.evaluate(() => {
    const ta = document.getElementById('chatInput');
    ta.focus();
    ta.value = '확정먼저';
    ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '먼저' }));
    window.__imeKey(ta, { keyCode: 229 });
  });
  got = await waitSent(sentBefore + 1);
  check('keyCode 229 Enter 도 한 번에 전송한다', got, `보낸 수 ${mock.state.sent.length - sentBefore}`);
  check(
    '그때도 글자가 그대로다',
    got && mock.state.sent[sentBefore].text === '확정먼저',
    got ? JSON.stringify(mock.state.sent[sentBefore].text) : '',
  );
  check('입력창이 비워진다', (await page.inputValue('#chatInput')) === '');

  // ④ 조합 확정 뒤 Enter 가 남긴 줄바꿈은 지우고 보낸다
  sentBefore = mock.state.sent.length;
  await page.evaluate(() => {
    const ta = document.getElementById('chatInput');
    ta.focus();
    ta.value = '줄바꿈확인';
    ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '인' }));
    window.__imeKey(ta, { keyCode: 229, isComposing: true });
    ta.value = '줄바꿈확인\n';
    ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '인' }));
  });
  got = await waitSent(sentBefore + 1);
  check(
    '조합 확정 뒤 남은 줄바꿈은 지우고 보낸다',
    got && mock.state.sent[sentBefore].text === '줄바꿈확인',
    got ? JSON.stringify(mock.state.sent[sentBefore].text) : '',
  );
  check('그때도 입력창이 비워진다', (await page.inputValue('#chatInput')) === '');

  // ⑤ 조합 없는 일반 Enter
  sentBefore = mock.state.sent.length;
  await page.fill('#chatInput', '일반전송');
  await page.keyboard.press('Enter');
  got = await waitSent(sentBefore + 1);
  check('조합이 없는 Enter 도 한 번에 전송한다', got && mock.state.sent[sentBefore].text === '일반전송', `보낸 수 ${mock.state.sent.length - sentBefore}`);
  const afterSend = await page.locator('#chatBody').innerText();
  check('라라 답장이 도착한다', afterSend.includes('확인했어요'));

  // ⑥ 조합 중 Shift+Enter 는 전송하지 않고 줄바꿈
  sentBefore = mock.state.sent.length;
  await page.evaluate(() => {
    const ta = document.getElementById('chatInput');
    ta.focus();
    ta.value = '첫줄';
    ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '줄' }));
    window.__imeKey(ta, { keyCode: 229, isComposing: true, shiftKey: true });
    ta.value = '첫줄\n';
    ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '줄' }));
  });
  await sleep(700);
  const afterShift = await page.inputValue('#chatInput');
  check('조합 중 Shift+Enter 는 전송하지 않는다', mock.state.sent.length === sentBefore, `보낸 수 ${mock.state.sent.length - sentBefore}`);
  check('조합 중 Shift+Enter 는 줄바꿈으로 남는다', afterShift === '첫줄\n', JSON.stringify(afterShift));

  // ⑦ 조합을 마친 뒤의 Shift+Enter 도 줄바꿈
  await page.fill('#chatInput', '');
  await page.click('#chatInput');
  await page.keyboard.type('첫줄');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('둘째줄');
  const multi = await page.inputValue('#chatInput');
  check('Shift+Enter 는 줄바꿈', multi.includes('\n') && mock.state.sent.length === sentBefore, JSON.stringify(multi));
  await page.fill('#chatInput', '');
  await page.screenshot({ path: path.join(ART, '03-send.png') });

  // ⑧ 진짜 크로미움 IME 조합(CDP)으로도 확인 — 합성 이벤트가 아닌 브라우저 기본 동작
  console.log('  · 크로미움 IME 조합(CDP) 확인');
  try {
    const cdp = await page.context().newCDPSession(page);
    await page.click('#chatInput');
    await page.fill('#chatInput', '');
    sentBefore = mock.state.sent.length;
    await cdp.send('Input.imeSetComposition', { text: '조합확정', selectionStart: 4, selectionEnd: 4 });
    await sleep(150);
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'char', key: 'Enter', text: '\r', unmodifiedText: '\r', windowsVirtualKeyCode: 13 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
    got = await waitSent(sentBefore + 1, 3000);
    check('브라우저 IME 조합 중 Enter 한 번에 전송된다', got, `보낸 수 ${mock.state.sent.length - sentBefore}`);
    check(
      '조합하던 글자가 그대로 실린다',
      got && mock.state.sent[sentBefore].text === '조합확정',
      got ? JSON.stringify(mock.state.sent[sentBefore].text) : '',
    );
    check('브라우저 IME 경로도 입력창이 비워진다', (await page.inputValue('#chatInput')) === '');
    await sleep(300);
    check('브라우저 IME 경로도 한 번만 전송된다', mock.state.sent.length === sentBefore + 1, `보낸 수 ${mock.state.sent.length - sentBefore}`);
    // 이어서 타이핑해도 조합 잔여가 되살아나지 않는다
    sentBefore = mock.state.sent.length;
    await page.keyboard.type('이어쓰기');
    await page.keyboard.press('Enter');
    got = await waitSent(sentBefore + 1);
    check('전송 뒤 이어서 써도 깨끗하다', got && mock.state.sent[sentBefore].text === '이어쓰기', got ? JSON.stringify(mock.state.sent[sentBefore].text) : '');
    check('이어쓰기 뒤 입력창도 비워진다', (await page.inputValue('#chatInput')) === '');
    await cdp.detach().catch(() => {});
  } catch (e) {
    console.log('  · CDP IME 확인을 건너뛰었습니다: ' + (e && e.message ? e.message : e));
  }

  console.log('\n[4] 카드 답변');
  await page.locator('.pcard-opt').first().click();
  await sleep(600);
  check('카드 답변이 서버로 간다', mock.state.answers.length === 1);
  check('고른 항목이 option_id 로 간다', mock.state.answers[0] && mock.state.answers[0].body.option_id === 'opt-1');
  check('답한 카드는 다시 못 누른다', await page.locator('.pcard-opt').first().isDisabled());
  check('답변 표시가 남는다', (await page.locator('#chatBody').innerText()).includes('답변함'));

  console.log('\n[5] 오른쪽 작업판 3탭 (기존 기능·디자인)');
  await page.click('#dtabSingle');
  await sleep(300);
  check('단일 안내 화면이 보인다', await page.locator('#singleView').isVisible());
  check('단일 안내에서도 대화는 그대로 보인다', await page.locator('#chatView').isVisible());
  check('작업판 탭이 활성 표시된다', await page.locator('#dtabSingle').evaluate((el) => el.classList.contains('active')));
  check('차종 카드가 보인다', await page.locator('#carCard').isVisible());
  check('요약표에 줄이 있다', (await page.locator('#prevTable tbody tr').count()) >= 4);
  const msg1 = await page.locator('#singleMsgPreview').innerText();
  check('카톡 멘트가 만들어진다', msg1.includes('어등대리점') && msg1.includes('총 납입'));

  // 금액을 바꾸면 미리보기가 따라 바뀐다
  await page.fill('#fDiscount', '500000');
  await page.locator('#fDiscount').dispatchEvent('input');
  await sleep(250);
  const msg2 = await page.locator('#singleMsgPreview').innerText();
  check('입력하면 미리보기가 갱신된다', msg2 !== msg1 && msg2.includes('500,000원'));

  await page.click('#dtabCompare');
  await sleep(250);
  check('차종 비교 표가 그려진다', (await page.locator('#compareTable tbody tr').count()) >= 6);
  check('비교 멘트가 있다', (await page.locator('#compareMsgPreview').innerText()).includes('차종'));
  check('단일 안내는 숨는다', !(await page.locator('#singleView').isVisible()));
  check('비교에서도 대화는 보인다', await page.locator('#chatView').isVisible());
  await page.screenshot({ path: path.join(ART, '04-compare-3col.png') });

  await page.click('#dtabReply');
  await sleep(250);
  check('답문의 화면이 보인다', await page.locator('#replyView').isVisible());
  check('답문의는 차종 카드를 숨긴다', !(await page.locator('#carCard').isVisible()));
  check('답문의 중에도 대화는 보인다', await page.locator('#chatView').isVisible());
  await page.fill('#rName', '김철수');
  await page.locator('#rName').dispatchEvent('input');
  await page.locator('#rPathChips .chip').first().click();
  await page.locator('#rDetailChips .chip').first().click();
  await sleep(250);
  const reply = await page.locator('#replyMsgPreview').innerText();
  check('답문의 멘트가 고객 이름·경로를 반영한다', reply.includes('김철수') && reply.includes('방문'));
  await page.screenshot({ path: path.join(ART, '05-reply-3col.png') });

  console.log('\n[5a] 내 명함 (전화·이메일 → 안내표·답문의 서명)');
  await page.click('#cardBtn');
  await sleep(300);
  const cardState = await page.evaluate(() => {
    const el = document.getElementById('cardPanel');
    return { has: !!el, open: el ? el.classList.contains('open') : null, url: location.href, views: document.querySelectorAll('.conn-modal').length };
  });
  check('명함 창이 열린다', cardState.open === true, JSON.stringify(cardState));
  check('처음에는 전화번호가 비어 있다', (await page.inputValue('#cardPhone')) === '');
  await page.fill('#cardPhone', '010-1111-2222');
  await page.fill('#cardEmail', 'card@example.com');
  await page.locator('#cardPanel button.btn-primary').click();
  await sleep(400);
  const cardStore = await page.evaluate(() => localStorage.getItem('laratalk.card.v1'));
  check('명함은 이 PC 브라우저에만 저장된다', /010-1111-2222/.test(cardStore || ''), String(cardStore));
  await page.locator('#cardPanel .conn-x').click();
  await sleep(200);
  await page.click('#dtabReply');
  await sleep(400);
  const replyText = await page.locator('#replyMsgPreview').innerText();
  check('답문의 서명에 명함 전화번호가 들어간다', replyText.includes('010-1111-2222'), replyText.slice(-80));
  const footerLine = await page.evaluate(() => (window.LaraCard ? LaraCard.footer('현대자동차 어등대리점  |  김성빈 카마스터') : ''));
  check('안내표 아래 한 줄도 명함으로 만든다', footerLine.includes('010-1111-2222') && footerLine.includes('card@example.com'), footerLine);
  await page.evaluate(() => localStorage.removeItem('laratalk.card.v1'));
  await page.click('#dtabSingle');
  await sleep(300);

  console.log('\n[5b] 폰트 · 타이핑 렉 · ```card 말풍선');
  const style = await page.evaluate(() => {
    const link = [...document.querySelectorAll('link[rel="stylesheet"]')]
      .map((l) => l.getAttribute('href') || '')
      .find((h) => h.includes('pretendardvariable'));
    const head = document.querySelector('.sb-brand b');
    return {
      link: link || '',
      fam: getComputedStyle(document.body).fontFamily,
      weight: getComputedStyle(head).fontWeight,
      smooth: getComputedStyle(document.body).webkitFontSmoothing,
      chatContain: getComputedStyle(document.getElementById('chatBody')).contain,
      paneContain: getComputedStyle(document.getElementById('chatView')).contain,
      side: getComputedStyle(document.getElementById('sidebar')).contain,
    };
  });
  check('Pretendard 웹폰트를 불러온다', /pretendardvariable.*\.css/.test(style.link), style.link);
  check('본문 글꼴이 맑은 고딕부터(윈도우 ClearType)', /^"?Malgun Gothic/.test(style.fam), style.fam);
  check('굵기는 700 까지(맑은 고딕 뭉개짐 방지)', style.weight === '700', style.weight);
  check('글자 다듬기 강제 옵션을 끈다(ClearType 유지)', style.smooth !== 'antialiased', style.smooth);
  check('채팅 칸·작업판·사이드바 레이아웃 격리(contain)', style.chatContain.includes('layout') && style.paneContain.includes('layout') && style.side.includes('layout'), JSON.stringify({ c: style.chatContain, p: style.paneContain, s: style.side }));

  const grow = await page.evaluate(async () => {
    const ta = document.getElementById('chatInput');
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const set = (v) => {
      ta.value = v;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('한 줄');
    await frame();
    const one = ta.getBoundingClientRect().height;
    let writes = 0;
    const mo = new MutationObserver((recs) => {
      writes += recs.length;
    });
    mo.observe(ta, { attributes: true, attributeFilter: ['style'] });
    for (let i = 0; i < 6; i++) set(ta.value + '가');
    await frame();
    mo.disconnect();
    const typedWrites = writes;
    set('가\n나\n다\n라\n마\n바');
    await frame();
    const many = ta.getBoundingClientRect().height;
    set('');
    await frame();
    const back = ta.getBoundingClientRect().height;
    return { one, many, back, typedWrites };
  });
  check('한 줄은 42px', Math.abs(grow.one - 42) <= 1, String(grow.one));
  check('여러 줄이면 입력창이 늘어난다', grow.many > grow.one + 20, `${grow.one} → ${grow.many}`);
  check('지우면 다시 한 줄로 돌아온다', Math.abs(grow.back - 42) <= 1, String(grow.back));
  check('연속 입력은 한 프레임에 한 번만 계산한다', grow.typedWrites <= 2, `${grow.typedWrites}회`);

  const idleWrites = await page.evaluate(async () => {
    const body = document.getElementById('chatBody');
    let n = 0;
    const mo = new MutationObserver((recs) => {
      n += recs.length;
    });
    mo.observe(body, { childList: true, subtree: true });
    await new Promise((r) => setTimeout(r, 2500));
    mo.disconnect();
    return n;
  });
  check('가만히 있을 때는 대화창을 다시 그리지 않는다', idleWrites === 0, `${idleWrites}회`);

  // ```card 블록 — 코드 상자가 아니라 카드로
  await fetch(mock.baseUrl + '/__mock/emit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      role: 'assistant',
      id: 'card-msg-1',
      text: '```card\n## 🔎 로그 분석 결과\n### 538ms 까지는 요청입니다\n- **창 열린 시각** `16:11:16.532`\n- **결과** 9번 모두 너무 빠름\n\n> 한 번만 눌러 주세요\n\n[다시 분석](prompt: 로그 다시 분석해줘)\n```',
    }),
  });
  await page.waitForSelector('#chatBody .msg-card', { timeout: 5000 });
  check('```card 가 카드로 그려진다', (await page.locator('#chatBody .msg-card').count()) >= 1);
  check('카드에 마크다운 기호가 남지 않는다', !(await page.locator('#chatBody .msg-card').first().innerText()).includes('##'));
  check('카드에 검은 코드 상자가 없다', (await page.locator('#chatBody .msg-card pre').count()) === 0);
  check('카드 링크·라벨 행이 그려진다', (await page.locator('#chatBody .msg-card .mc-row').count()) >= 2);
  const cardWidth = await page.evaluate(() => {
    const card = document.querySelector('#chatBody .msg-card');
    const body = document.getElementById('chatBody');
    return { cw: card.scrollWidth, bw: body.clientWidth, ch: card.clientHeight };
  });
  check('카드가 가로로 넘치지 않는다', cardWidth.cw <= cardWidth.bw, JSON.stringify(cardWidth));
  await page.locator('#chatBody .msg-card .mc-btn').first().click();
  await sleep(250);
  check('카드 버튼이 입력창에 prompt 를 넣는다', (await page.inputValue('#chatInput')).includes('로그 다시 분석해줘'));
  await page.fill('#chatInput', '');
  await page.screenshot({ path: path.join(ART, '05b-card-font.png') });

  console.log('\n[5b-2] 📋 복사 · 🛠️ 코덱스로 전달 단추');
  await page.bringToFront();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.base });
  const copyBtns = page.locator('#chatBody .msg.her .msg-act[data-copy-msg]');
  const codexBtns = page.locator('#chatBody .msg.her .msg-act[data-codex-msg]');
  check('라라 말풍선마다 📋 복사 단추가 있다', (await copyBtns.count()) >= 2, String(await copyBtns.count()));
  check('라라 말풍선마다 🛠️ 코덱스로 전달 단추가 있다', (await codexBtns.count()) === (await copyBtns.count()), String(await codexBtns.count()));
  check('단추 글자가 📋 복사 · 🛠️ 코덱스로 전달', (await copyBtns.first().innerText()).includes('복사') && (await codexBtns.first().innerText()).includes('코덱스로 전달'));
  await copyBtns.first().click();
  await sleep(250);
  const copiedText = await page.evaluate(() => navigator.clipboard.readText());
  check('복사 단추가 말풍선 본문을 클립보드로 넣는다', copiedText === '오후 2시에 상담 한 건 있어요.', JSON.stringify(copiedText));
  check('복사 토스트가 뜬다', (await page.locator('#toast').innerText()).includes('복사했어요'), await page.locator('#toast').innerText());
  const cardActs = page.locator('#chatBody .pcard .msg-act');
  check('선택 카드에도 📋 복사·🛠️ 코덱스·📌 보관 단추가 있다', (await cardActs.count()) === 3, String(await cardActs.count()));
  const cardKeep = page.locator('#chatBody .pcard .msg-act[data-arch-card]');
  check('카드에 📌 보관 단추가 있다', (await cardKeep.count()) >= 1);
  await page.locator('#chatBody .pcard .msg-act[data-copy-card]').first().click();
  await sleep(250);
  const cardCopied = await page.evaluate(() => navigator.clipboard.readText());
  check('카드 복사는 질문 글자만 담는다(단추 라벨은 빼고)', cardCopied.includes('윙바디 안내문, 어떤 톤으로 보낼까요?') && !cardCopied.includes('복사') && !cardCopied.includes('정중한 안내문'), JSON.stringify(cardCopied));
  await page.screenshot({ path: path.join(ART, '05c-msg-acts.png') });

  console.log('\n[5b-2b] 📌 보관 · 📁 작업 보관함');
  const keepBtns = page.locator('#chatBody .msg.her .msg-act[data-arch-msg]');
  check('라라 말풍선마다 📌 보관 단추가 있다', (await keepBtns.count()) === (await copyBtns.count()), `${await keepBtns.count()} / ${await copyBtns.count()}`);
  check('보관 단추 글자가 📌 보관', (await keepBtns.first().innerText()).includes('보관'));
  const archFile = path.join(home, 'work-archive.json');
  const archTarget = page
    .locator('#chatBody .msg.her', { hasText: '오후 2시에 상담 한 건 있어요.' })
    .locator('.msg-act[data-arch-msg]')
    .first();
  await archTarget.click();
  await sleep(900);
  check('보관 토스트가 뜬다', (await page.locator('#toast').innerText()).includes('작업 보관함에 저장했어요'), await page.locator('#toast').innerText());
  check('work-archive.json 이 만들어진다(데이터 폴더)', fs.existsSync(archFile));
  const archSaved = JSON.parse(fs.readFileSync(archFile, 'utf8'));
  check('첫 줄이 제목이 된다', !!archSaved.items[0] && archSaved.items[0].title === '오후 2시에 상담 한 건 있어요.', JSON.stringify(archSaved.items[0] || null));
  check('사이드바 목록에 바로 뜬다', (await page.locator('#archList .arch-item').count()) === 1 && (await page.locator('#archList').innerText()).includes('오후 2시에 상담'), await page.locator('#archList').innerText());

  // 같은 말풍선을 또 보관해도 하나만 남는다
  await archTarget.click();
  await sleep(700);
  check('같은 글은 두 번 담기지 않는다', JSON.parse(fs.readFileSync(archFile, 'utf8')).items.length === 1, '중복 방지');

  // 항목을 누르면 크게 읽는 팝업
  await page.locator('#archList .arch-open').first().click();
  await sleep(400);
  check('항목을 누르면 크게 읽는 팝업이 열린다', await page.locator('#archViewer').isVisible());
  check(
    '팝업에 제목과 본문이 그대로 보인다',
    (await page.locator('#archViewTitle').innerText()).includes('오후 2시에 상담') && (await page.locator('#archViewBody').innerText()).includes('오후 2시에 상담 한 건 있어요.'),
  );
  check('팝업에 복사·고치기·지우기 단추가 있다', (await page.locator('#archViewer [data-act="arch-copy"]').count()) === 1 && (await page.locator('#archViewer [data-act="arch-edit"]').count()) === 1 && (await page.locator('#archViewer [data-act="arch-del-view"]').count()) === 1);
  const viewBodySize = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById('archViewBody')).fontSize));
  check('팝업 본문은 크게 읽을 수 있다(13px 이상)', viewBodySize >= 13, String(viewBodySize));
  await page.screenshot({ path: path.join(ART, '05f-archive-viewer.png') });

  // 제목 고치기
  await page.locator('#archViewer [data-act="arch-edit"]').click();
  await sleep(250);
  check('고치기: 제목·내용 칸이 열린다', (await page.locator('#archEditForm').isVisible()) && (await page.locator('#archEditTitle').inputValue()) === '오후 2시에 상담 한 건 있어요.');
  check('고치는 동안 복사·지우기 단추는 숨는다', await page.locator('#archViewActs').isHidden());
  await page.fill('#archEditTitle', '오후 상담 멘트');
  await page.locator('#archViewer [data-act="arch-save-edit"]').click();
  await sleep(800);
  const archEdited = JSON.parse(fs.readFileSync(archFile, 'utf8'));
  check('고친 제목이 파일에 저장된다', archEdited.items[0].title === '오후 상담 멘트', JSON.stringify(archEdited.items[0]));
  check('팝업 제목도 바뀐다', (await page.locator('#archViewTitle').innerText()).includes('오후 상담 멘트'));
  await page.locator('#archViewer [data-act="arch-close"]').first().click();
  await sleep(250);
  check('닫기: 팝업이 닫힌다', await page.locator('#archViewer').isHidden());

  // ＋ 새 작업으로 직접 적기
  await page.locator('#archNewBtn').click();
  await sleep(200);
  check('＋ 새 작업: 입력 칸이 열린다', await page.locator('#archForm').isVisible());
  await page.fill('#archTitle', '12월 전단지 배포 순서');
  await page.fill('#archBody', '1. 어등대리점 앞');
  await page.press('#archBody', 'Enter');
  await page.type('#archBody', '2. 광산구청 사거리');
  const archBodyVal = await page.inputValue('#archBody');
  check('내용칸 Enter 는 줄바꿈(저장은 Ctrl+Enter)', archBodyVal.split('\n').length === 2, JSON.stringify(archBodyVal));
  check('줄바꿈만으로는 보관하지 않는다', (await page.locator('#archForm').isVisible()) && JSON.parse(fs.readFileSync(archFile, 'utf8')).items.length === 1);
  await page.locator('#archForm [data-act="arch-save-new"]').click();
  await sleep(800);
  const archNew = JSON.parse(fs.readFileSync(archFile, 'utf8'));
  check('직접 쓴 작업이 맨 위에 담긴다', archNew.items.length === 2 && archNew.items[0].title === '12월 전단지 배포 순서', JSON.stringify(archNew.items.map((i) => i.title)));
  check('직접 쓴 내용의 줄바꿈이 그대로 남는다', archNew.items[0].body.includes('\n2. 광산구청'), JSON.stringify(archNew.items[0].body));
  check('보관하면 입력 칸이 접힌다', await page.locator('#archForm').isHidden());

  // ✕ 로 지우기(확인 창은 확인)
  const acceptDialog = (d) => d.accept();
  page.on('dialog', acceptDialog);
  await page.locator('#archList .arch-item').first().locator('.arch-del').click();
  await sleep(800);
  page.off('dialog', acceptDialog);
  const archDeleted = JSON.parse(fs.readFileSync(archFile, 'utf8'));
  check('✕ 로 보관함에서 지운다', archDeleted.items.length === 1 && archDeleted.items[0].title === '오후 상담 멘트', JSON.stringify(archDeleted.items.map((i) => i.title)));
  // 코덱스로 전달 — 지시칸에 이어 붙이고 포커스를 옮긴다(쓰던 글은 지우지 않는다)
  await page.click('#dtabCodex');
  await sleep(500);
  await page.fill('#cxPrompt', '이미 쓰던 지시');
  await page.click('#dtabSingle');
  await sleep(400);
  await codexBtns.first().click();
  await sleep(500);
  const handedPrompt = await page.inputValue('#cxPrompt');
  check(
    '코덱스 전달: 쓰던 지시는 지우지 않고 두 줄 띄워 잇는다',
    handedPrompt === '이미 쓰던 지시\n\n오후 2시에 상담 한 건 있어요.',
    JSON.stringify(handedPrompt),
  );
  check('코덱스 전달: PC 작업 탭이 열린다', await page.locator('#codexView').isVisible());
  check(
    '코덱스 전달: 지시칸에 포커스가 간다',
    await page.evaluate(() => !!document.activeElement && document.activeElement.id === 'cxPrompt'),
  );
  check('코덱스 전달 토스트가 뜬다', (await page.locator('#toast').innerText()).includes('PC 작업 지시칸'), await page.locator('#toast').innerText());
  check('코덱스 전달은 지시를 실행까지 하지 않는다', (await page.locator('#cxSaid').isHidden()) || (await page.locator('#cxSaidBody').innerText()).trim() === '', '아직 실행 안 함');
  await page.screenshot({ path: path.join(ART, '05d-codex-handoff.png') });
  await page.fill('#cxPrompt', '');
  await page.click('#dtabSingle');
  await sleep(400);

  console.log('\n[5b-3] 번호 목록 — 문단이 끼어도 2. 3. 으로 보인다');
  await fetch(mock.baseUrl + '/__mock/emit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      role: 'assistant',
      id: 'num-msg-1',
      text: '1. 서류 챙기기\n방문 전에 확인해 두세요\n\n2. 견적 다시 보기\n금리 조건도 함께\n\n3. 계약 일정 정하기',
    }),
  });
  await page.waitForSelector('#chatBody ol[start="2"]', { timeout: 5000 });
  const numLists = await page.evaluate(() => {
    const el = [...document.querySelectorAll('#chatBody .msg.her')].find((m) => m.textContent.includes('서류 챙기기'));
    if (!el) return null;
    return [...el.querySelectorAll('ol')].map((o) => ({ start: o.getAttribute('start'), first: (o.querySelector('li') || {}).textContent || '' }));
  });
  check(
    '번호 목록이 끊겨도 1 → 2 → 3 으로 이어진다',
    !!numLists && numLists.length === 3 && numLists[0].start === null && numLists[1].start === '2' && numLists[2].start === '3',
    JSON.stringify(numLists),
  );
  check('목록 항목 글자는 그대로다', !!numLists && numLists[1].first === '견적 다시 보기', JSON.stringify(numLists));
  await page.screenshot({ path: path.join(ART, '05e-numbered-list.png') });

  console.log('\n[5c] 🛠️ PC 작업(코덱스) — 작업판 네 번째 탭');
  await page.click('#dtabCodex');
  await sleep(600);
  check('PC 작업 화면이 열린다', await page.locator('#codexView').isVisible());
  check('단일 안내는 그때 숨는다', !(await page.locator('#docScroll').isVisible()) && !(await page.locator('#singleView').isVisible()));
  const badgeText = await page.locator('#cxBadge').innerText();
  check('상태 배지가 코덱스 버전을 보여 준다', badgeText.includes('9.9.9'), badgeText);
  check('설치 안내 상자는 뜨지 않는다', !(await page.locator('#cxGuide').isVisible()));
  check('작업 폴더·지시 입력칸이 있다', (await page.locator('#cxFolder').isVisible()) && (await page.locator('#cxPrompt').isVisible()));
  check('빠른 폴더 칩이 있다', (await page.locator('#cxQuick .cx-chip').count()) >= 1);
  check('고객 유형(법인/개인)·명함 단추는 숨는다', !(await page.locator('#paneDoc > .doc-head .mode-pill').isVisible()) && !(await page.locator('#cardBtn').isVisible()));
  await page.fill('#cxFolder', codexWork);
  await page.fill('#cxPrompt', '파일 개수 알려 줘');
  await page.press('#cxPrompt', 'Enter'); // Enter 한 번으로 실행(한글 조합 중 Enter 도 같은 길)
  await page.waitForSelector('#cxLogWrap:not(.hidden)', { timeout: 5000 });
  await page.waitForFunction(
    () => {
      const el = document.getElementById('cxResult');
      return !!el && !el.hasAttribute('hidden') && !el.classList.contains('hidden') && document.getElementById('cxResultBody').textContent.trim().length > 0;
    },
    null,
    { timeout: 20000 },
  );
  check('로그에 실행한 명령이 보인다', (await page.locator('#cxLog .cx-cmd').count()) >= 1);
  check('로그에 고친 파일이 보인다', (await page.locator('#cxLog .cx-file').count()) >= 1);
  const resultText = await page.locator('#cxResultBody').innerText();
  check('결과 카드에 코덱스 답변이 있다', resultText.includes('받은 지시'), resultText.slice(0, 80));
  check('상태 배지가 작업 완료로 바뀐다', (await page.locator('#cxBadge').innerText()).includes('완료'));
  const cxFit = await page.evaluate(() => {
    const body = document.getElementById('cxBody');
    const acts = document.querySelector('.cx-result-actions');
    const b = body.getBoundingClientRect();
    const a = acts.getBoundingClientRect();
    return { scrolled: body.scrollTop > 0, fits: a.bottom <= b.bottom + 1, a: Math.round(a.bottom), b: Math.round(b.bottom) };
  });
  check('끝나면 결과 카드가 화면 안에 들어온다', cxFit.fits, JSON.stringify(cxFit));
  await page.screenshot({ path: path.join(ART, '14-codex.png') });
  await page.click('.cx-result-actions .btn-primary');
  await sleep(300);
  const handed = await page.inputValue('#chatInput');
  check('➡️ 라라에게 전달 이 대화 입력창을 채운다', handed.includes('🛠️ PC 작업(코덱스)') && handed.includes('받은 지시'), handed.slice(0, 80));
  await page.screenshot({ path: path.join(ART, '15-codex-to-lara.png') });
  await page.fill('#chatInput', '');

  // [5d] 대화형 — 지시가 쌓이고 입력칸이 곧바로 비워져 다음 지시를 바로 쓸 수 있는가
  console.log('\n[5d] 🛠️ PC 작업 — 지시가 대화처럼 쌓이고 입력칸이 비워진다');
  const promptAfterRun = await page.inputValue('#cxPrompt');
  check('실행하면 지시 입력칸이 비워진다', promptAfterRun === '', JSON.stringify(promptAfterRun));
  await page.fill('#cxPrompt', '이번엔 README 첫 줄만 알려 줘');
  await page.press('#cxPrompt', 'Enter');
  await page.waitForFunction(
    () => {
      const t = document.getElementById('cxThread');
      const body = document.getElementById('cxResultBody');
      return !!t && t.childElementCount === 1 && !!body && body.textContent.includes('README 첫 줄');
    },
    null,
    { timeout: 20000 },
  );
  check('지난 지시-결과 턴이 위에 쌓인다', (await page.locator('#cxThread .cx-past').count()) === 1);
  const firstBubble = await page.locator('#cxThread .cx-past .cx-said-body').first().innerText();
  check('지난 턴 말풍선에 첫 지시가 남아 있다', firstBubble.includes('파일 개수 알려 줘'), firstBubble);
  const pastText = await page.locator('#cxThread .cx-past .cx-past-body').first().innerText();
  check('지난 턴 결과도 그대로 보인다', pastText.includes('받은 지시'), pastText.slice(0, 60));
  const pastLogOpen = await page.locator('#cxThread .cx-past details.cx-past-logwrap').first().getAttribute('open');
  check('지난 턴 진행 로그는 접힌 채로 남는다', (await page.locator('#cxThread .cx-past details.cx-past-logwrap').count()) === 1 && pastLogOpen === null);
  check('이번 턴 말풍선에 새 지시가 올라간다', (await page.locator('#cxTurn #cxSaidBody').innerText()).includes('README 첫 줄'));
  check('두 번째 실행 뒤에도 입력칸이 비어 있다', (await page.inputValue('#cxPrompt')) === '');
  check('이번 턴 로그는 새로 쌓인다', (await page.locator('#cxLog .cx-cmd').count()) >= 1);
  await page.screenshot({ path: path.join(ART, '14b-codex-thread.png') });

  await page.click('#dtabSingle');
  await sleep(400);
  check('PC 작업 뒤 단일 안내로 돌아온다', (await page.locator('#singleView').isVisible()) && !(await page.locator('#codexView').isVisible()));
  check('작업판 탭·고객 유형 단추가 돌아온다', (await page.locator('#paneDoc > .doc-head .mode-pill').isVisible()));

  console.log('\n[6] 첨부 — 파일 선택 · 붙여넣기 · 끌어놓기 · 전송');
  await page.setInputFiles('#attachInput', samplePng);
  await page.waitForFunction(() => {
    const chip = document.querySelector('.att-chip');
    return chip && !chip.querySelector('small').textContent.includes('올리는 중');
  }, null, { timeout: 8000 });
  check('첨부 버튼과 대기 줄이 있다', (await page.locator('#attachBtn').isVisible()) && (await page.locator('#attachTray').isVisible()));
  check('고른 파일이 대기 줄에 뜬다', (await page.locator('.att-chip').count()) === 1);
  check('미리보기 썸네일이 있다', (await page.locator('.att-chip .att-thumb img').count()) === 1);
  check('서버가 파일을 올렸다', mock.state.uploads.length === 1, JSON.stringify(mock.state.uploads));
  check('파일 이름·형식이 그대로 갔다', mock.state.uploads[0] && mock.state.uploads[0].filename === 'attach-sample.png' && mock.state.uploads[0].mime === 'image/png');
  check('업로드는 앱 식별 헤더 없이 토큰만 쓴다', mock.state.uploads[0] && mock.state.uploads[0].app_headers === false);
  check('입력창에 대기 등록됐다', mock.state.pending.size === 1);

  // 올리는 중 상태 표시 (천천히 올라오는 파일)
  const slow = await page.evaluate(() => {
    const chip = document.querySelector('.att-chip');
    return { status: chip ? chip.getAttribute('data-status') : '', text: chip ? chip.querySelector('small').textContent : '' };
  });
  check('첨부 칩이 상태를 들고 있다(올리는 중/준비됨)', ['ready', 'uploading'].includes(slow.status), JSON.stringify(slow));

  // 보내기 전 대기 줄 썸네일도 눌러서 크게 확인할 수 있다
  await page.locator('.att-chip .att-thumb').first().click();
  await page.waitForSelector('#laraLightbox:not([hidden])', { timeout: 4000 });
  check('보내기 전 썸네일도 눌러서 크게 본다', await page.locator('#laraLightbox .lb-img').isVisible());
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('laraLightbox').hidden, null, { timeout: 3000 });

  // Ctrl+V 붙여넣기 (클립보드 이미지)
  await page.evaluate((b64) => {
    const ta = document.getElementById('chatInput');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'clipboard.png', { type: 'image/png' }));
    ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG_B64);
  await page.waitForFunction(() => {
    const chips = document.querySelectorAll('.att-chip');
    return chips.length === 2 && !chips[1].querySelector('small').textContent.includes('올리는 중');
  }, null, { timeout: 8000 });
  check('Ctrl+V 로 붙인 그림도 첨부된다', (await page.locator('.att-chip').count()) === 2);
  check('붙여넣은 그림이 서버까지 갔다', mock.state.uploads.length === 2 && mock.state.uploads[1].filename.endsWith('.png'));

  // 끌어놓기
  await page.evaluate((b64) => {
    const shell = document.getElementById('chatShell');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
    shell.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
    shell.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    shell.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, PNG_B64);
  await page.waitForFunction(
    () => {
      const chips = [...document.querySelectorAll('.att-chip')];
      return chips.length === 3 && chips.every((c) => !c.querySelector('small').textContent.includes('올리는 중'));
    },
    null,
    { timeout: 8000 },
  );
  check('끌어놓은 파일도 첨부된다', (await page.locator('.att-chip').count()) === 3);
  check('세 파일 모두 서버에 올라갔다', mock.state.uploads.length === 3 && mock.state.pending.size === 3);

  // 하나는 X 로 빼기 → 서버 대기도 풀린다
  const pendingBefore = mock.state.pending.size;
  await page.locator('.att-chip [data-att-remove]').last().click();
  await sleep(600);
  check('X 로 첨부를 뺀다', (await page.locator('.att-chip').count()) === 2);
  check('뺀 첨부는 서버 대기에서도 풀린다', mock.state.pending.size === pendingBefore - 1 && mock.state.released.length >= 1, `${mock.state.pending.size} / ${mock.state.released.length}`);
  await page.screenshot({ path: path.join(ART, '06-attach.png') });

  // 그림만(글 없이) 전송
  const attSentBefore = mock.state.sent.length;
  await page.click('#chatSendBtn');
  await page.waitForFunction(() => document.querySelectorAll('#chatBody .msg.me .md-img').length > 0, null, { timeout: 8000 });
  let sentDone = false;
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    if (mock.state.sent.length >= attSentBefore + 1) {
      sentDone = true;
      break;
    }
  }
  check('글 없이 첨부만 보낼 수 있다', sentDone, `보낸 수 ${mock.state.sent.length - attSentBefore}`);
  check('첨부 전송은 한 번만 간다', mock.state.sent.length === attSentBefore + 1, `보낸 수 ${mock.state.sent.length - attSentBefore}`);
  const sentAtts = (mock.state.sent[attSentBefore] || {}).attachments || [];
  check('보낸 메시지에 첨부 경로가 실린다', sentAtts.length === 2 && sentAtts.every((a) => typeof a === 'string' ? /^attachments\//.test(a) : /^attachments\//.test(a.ref)), JSON.stringify(sentAtts));
  check('보내기 직전 대기 등록을 풀었다', mock.state.pending.size === 0, JSON.stringify([...mock.state.pending.keys()]));
  check('내 말풍선에 사진이 보인다', (await page.locator('#chatBody .msg.me .md-img').count()) >= 2);
  check('보낸 뒤 대기 줄이 비워진다', (await page.locator('.att-chip').count()) === 0);
  await page.screenshot({ path: path.join(ART, '07-attach-sent.png') });

  console.log('\n[6b] 압축·코드 파일 첨부');
  const zipPath = path.join(ART, 'code-sample.zip');
  const pyPath = path.join(ART, 'code-sample.py');
  const jsonlPath = path.join(ART, 'rc.jsonl');
  fs.writeFileSync(zipPath, Buffer.from('PK\u0003\u0004' + 'lara'.repeat(8)));
  fs.writeFileSync(pyPath, 'print("laratalk")\n', 'utf8');
  fs.writeFileSync(jsonlPath, '{"t":1,"ms":12}\n{"t":2,"ms":538}\n', 'utf8');
  const upBefore = mock.state.uploads.length;
  await page.setInputFiles('#attachInput', [zipPath, pyPath, jsonlPath]);
  await page.waitForFunction(
    () => {
      const chips = [...document.querySelectorAll('.att-chip')];
      return chips.length === 3 && chips.every((c) => !c.querySelector('small').textContent.includes('올리는 중'));
    },
    null,
    { timeout: 8000 },
  );
  check('zip·py·jsonl 파일이 대기 줄에 붙는다', (await page.locator('.att-chip').count()) === 3);
  check('압축·코드 파일도 서버까지 올라간다', mock.state.uploads.length === upBefore + 3, `${mock.state.uploads.length - upBefore}개`);
  const ups = mock.state.uploads.slice(upBefore);
  const upOf = (name) => ups.find((u) => String(u.filename || '').endsWith(name)) || {};
  const upZip = upOf('code-sample.zip');
  const upPy = upOf('code-sample.py');
  const upJsonl = upOf('rc.jsonl');
  check('zip 은 application/zip 으로 올라간다', upZip.mime === 'application/zip', String(upZip.mime));
  check('py 는 text/plain 으로 올라간다', upPy.mime === 'text/plain', String(upPy.mime));
  check('jsonl 로그는 text/plain 으로 올라간다', upJsonl.mime === 'text/plain', String(upJsonl.mime));
  check('코드 파일 칩이 파일로 표시된다', (await page.locator('.att-chip').nth(1).getAttribute('data-status')) === 'ready');
  for (let i = 0; i < 3; i++) {
    await page.locator('.att-chip [data-att-remove]').first().click();
    await sleep(300);
  }
  await sleep(500);
  check('압축·코드 첨부도 ✕ 로 뺄 수 있다', (await page.locator('.att-chip').count()) === 0);
  fs.rmSync(zipPath, { force: true });
  fs.rmSync(pyPath, { force: true });
  fs.rmSync(jsonlPath, { force: true });

  console.log('\n[6c] 사진·파일 확대 팝업(라이트박스)');
  const sentImg = page.locator('#chatBody .msg.me .md-img').first();
  await sentImg.click();
  await page.waitForSelector('#laraLightbox:not([hidden])', { timeout: 4000 });
  check('사진을 누르면 확대 팝업이 열린다', await page.locator('#laraLightbox .lb-img').isVisible());
  const imgBox = await page.locator('#laraLightbox .lb-img').boundingBox();
  check('사진이 크게 보인다(작은 썸네일이 아니라)', !!imgBox && imgBox.width > 300 && imgBox.height > 150, JSON.stringify(imgBox));
  check(
    '원본 비율을 지키며 자르지 않는다(object-fit: contain)',
    (await page.locator('#laraLightbox .lb-img').evaluate((el) => getComputedStyle(el).objectFit)) === 'contain',
  );
  check('팝업에 파일 이름이 보인다', (await page.locator('#laraLightbox #lbName').innerText()).includes('attach-sample.png'));
  await page.screenshot({ path: path.join(ART, '06c-lightbox-image.png') });
  await page.keyboard.press('Escape');
  check('Esc 로 닫힌다', await page.locator('#laraLightbox').isHidden());
  await sentImg.click();
  await page.waitForSelector('#laraLightbox:not([hidden])', { timeout: 4000 });
  await page.mouse.click(6, 6);
  await page.waitForFunction(() => document.getElementById('laraLightbox').hidden, null, { timeout: 3000 });
  check('어두운 바깥을 눌러도 닫힌다', await page.locator('#laraLightbox').isHidden());

  // 텍스트·코드 파일: 내용을 팝업에서 보여 주고 복사할 수 있다
  const py2 = path.join(ART, 'preview-sample.py');
  fs.writeFileSync(py2, 'print("hello laratalk")\n', 'utf8');
  await page.setInputFiles('#attachInput', py2);
  await page.waitForFunction(() => {
    const chip = document.querySelector('.att-chip');
    return chip && !chip.querySelector('small').textContent.includes('올리는 중');
  }, null, { timeout: 8000 });
  await page.click('#chatSendBtn');
  await page.waitForFunction(() => document.querySelectorAll('#chatBody .msg.me .file-chip').length > 0, null, { timeout: 8000 });
  await page.locator('#chatBody .msg.me .file-chip').last().click();
  await page.waitForSelector('#laraLightbox:not([hidden])', { timeout: 4000 });
  check('텍스트 파일을 누르면 내용 팝업이 뜬다', await page.locator('#laraLightbox .lb-text').isVisible());
  check('파일 이름이 팝업 제목에 뜬다', (await page.locator('#laraLightbox #lbName').innerText()).includes('preview-sample.py'));
  check('복사 단추가 있다', await page.locator('#laraLightbox #lbCopy').isVisible());
  check('원본 열기·다운로드 단추가 있다', (await page.locator('#laraLightbox #lbOpen').isVisible()) && (await page.locator('#laraLightbox #lbDown').isVisible()));
  await page.screenshot({ path: path.join(ART, '06c-lightbox-text.png') });
  await page.keyboard.press('Escape');
  fs.rmSync(py2, { force: true });

  console.log('\n[6d] 📸 새 견적서 사진 — prompt: 버튼이 라라톡 PC 에서도 동작');
  const EST_PROMPT = '새 견적서 사진 보낼게요. 라라톡에 추가하고 고객 안내 만들어 주세요.';
  const acceptBefore = await page.getAttribute('#attachInput', 'accept');
  const pickBtn = page.locator('#carCard a.btn-prompt[data-action="pick-estimate"]');
  check('차종 카드에 📸 새 견적서 사진 버튼이 있다', (await pickBtn.count()) === 1 && (await pickBtn.isVisible()));
  check('버튼은 피클 앱용 prompt: 주소 그대로다', (await pickBtn.getAttribute('href')) === 'prompt:' + EST_PROMPT, String(await pickBtn.getAttribute('href')));

  const [estimateChooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 6000 }), pickBtn.click()]);
  check('누르면 사진 고르기 창이 바로 열린다', !!estimateChooser);
  const upBeforeEst = mock.state.uploads.length;
  const acceptDuring = (await page.getAttribute('#attachInput', 'accept')) || '';
  check('고르는 동안은 사진 형식만 보인다', /^image\//.test(acceptDuring) && !/pdf|zip|text/.test(acceptDuring), acceptDuring || '없음');
  await estimateChooser.setFiles(samplePng);
  await page.waitForFunction((t) => document.getElementById('chatInput').value === t, EST_PROMPT, { timeout: 5000 });
  check('사진을 고르면 견적서 문구가 입력창에 채워진다', (await page.inputValue('#chatInput')) === EST_PROMPT);
  check('입력창에 포커스가 간다', await page.evaluate(() => !!document.activeElement && document.activeElement.id === 'chatInput'));
  check('사진을 고른 뒤에는 원래 파일 형식으로 돌아온다', (await page.getAttribute('#attachInput', 'accept')) === acceptBefore);
  await page.waitForFunction(
    () => {
      const chip = document.querySelector('.att-chip');
      return !!chip && !chip.querySelector('small').textContent.includes('올리는 중');
    },
    null,
    { timeout: 8000 },
  );
  const estUploads = mock.state.uploads.slice(upBeforeEst);
  check(
    '고른 견적서 사진이 서버에 올라간다',
    estUploads.length === 1 && String(estUploads[0].filename || '').includes('attach-sample'),
    JSON.stringify(estUploads),
  );

  const estSentBefore = mock.state.sent.length;
  const estImgBefore = await page.locator('#chatBody .msg.me .md-img').count();
  await page.press('#chatInput', 'Enter');
  let estSent = null;
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    if (mock.state.sent.length > estSentBefore) {
      estSent = mock.state.sent[estSentBefore];
      break;
    }
  }
  check(
    'Enter 한 번으로 견적서 문구와 사진이 함께 간다',
    !!estSent && estSent.text === EST_PROMPT && (estSent.attachments || []).length === 1,
    JSON.stringify(estSent && { text: estSent.text, att: estSent.attachments }),
  );
  check('보낸 견적서 사진이 내 말풍선에 보인다', (await page.locator('#chatBody .msg.me .md-img').count()) > estImgBefore);
  check('보낸 뒤 대기 줄이 비워진다', (await page.locator('.att-chip').count()) === 0);

  // 그 밖의 prompt: 링크도 입력창으로 받는다(브라우저가 모르는 주소로 넘어가지 않게)
  await page.evaluate(() => {
    const a = document.createElement('a');
    a.id = 'probePromptLink';
    a.className = 'btn-prompt';
    a.setAttribute('href', 'prompt:' + encodeURIComponent('이번 달 프로모션 조건 알려 줘'));
    a.textContent = '프로모션 문의';
    document.getElementById('carCard').appendChild(a);
  });
  const urlBefore = page.url();
  await page.fill('#chatInput', '초안');
  await page.click('#probePromptLink');
  await sleep(300);
  check(
    '일반 prompt: 링크는 그 문구를 입력창에 넣는다(쓰던 글은 지우지 않는다)',
    (await page.inputValue('#chatInput')) === '초안\n이번 달 프로모션 조건 알려 줘',
    await page.inputValue('#chatInput'),
  );
  check('prompt: 주소로 화면이 넘어가지 않는다', page.url() === urlBefore, page.url());
  check('포커스도 입력창으로 간다', await page.evaluate(() => !!document.activeElement && document.activeElement.id === 'chatInput'));
  await page.evaluate(() => {
    const a = document.getElementById('probePromptLink');
    if (a) a.remove();
    const ta = document.getElementById('chatInput');
    ta.value = '';
    if (typeof chatAutoGrow === 'function') chatAutoGrow(ta);
  });

  // 좁은 화면: 단일 안내 탭에서 눌러도 대화 탭으로 돌아와 입력창을 채운다
  await page.setViewportSize({ width: 760, height: 800 });
  await sleep(450);
  await page.click('#tabSingle');
  await sleep(350);
  check('좁은 화면: 단일 안내에서는 대화가 숨어 있다', (await page.locator('#singleView').isVisible()) && !(await page.locator('#chatView').isVisible()));
  const [narrowChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 6000 }),
    page.locator('#carCard a.btn-prompt[data-action="pick-estimate"]').click(),
  ]);
  await sleep(200);
  check('좁은 화면: 누르면 대화 탭으로 돌아온다', await page.locator('#chatView').isVisible());
  check('좁은 화면: 사진 고르기 창도 열린다', !!narrowChooser);
  await narrowChooser.setFiles(samplePng);
  await page.waitForFunction((t) => document.getElementById('chatInput').value === t, EST_PROMPT, { timeout: 5000 });
  check(
    '좁은 화면: 고른 뒤 문구가 채워지고 입력창이 보인다',
    (await page.inputValue('#chatInput')) === EST_PROMPT && (await page.locator('#chatInput').isVisible()),
  );
  await page.waitForFunction(
    () => {
      const chip = document.querySelector('.att-chip');
      return !!chip && !chip.querySelector('small').textContent.includes('올리는 중');
    },
    null,
    { timeout: 8000 },
  );
  const narrowSentBefore = mock.state.sent.length;
  await page.press('#chatInput', 'Enter');
  let narrowSent = false;
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    if (mock.state.sent.length > narrowSentBefore) {
      narrowSent = true;
      break;
    }
  }
  check('좁은 화면에서도 Enter 한 번으로 보내진다', narrowSent && (await page.locator('.att-chip').count()) === 0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(500);
  await page.click('#dtabSingle');
  await sleep(300);

  // 사진 고르기를 취소하면 형식을 되돌리고 입력창은 건드리지 않는다(그 뒤 📎 첨부가 막히지 않게)
  await page.evaluate(() => {
    document.getElementById('chatInput').value = '';
  });
  const [cancelChooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 6000 }), pickBtn.click()]);
  check('취소 시험: 사진 고르기 창이 다시 열린다', !!cancelChooser);
  await page.evaluate(() => document.getElementById('attachInput').dispatchEvent(new Event('cancel')));
  await cancelChooser.setFiles([]);
  await sleep(250);
  check(
    '사진 고르기를 취소하면 원래 파일 형식으로 돌아온다',
    (await page.getAttribute('#attachInput', 'accept')) === acceptBefore,
    String(await page.getAttribute('#attachInput', 'accept')),
  );
  check('취소하면 입력창은 그대로 둔다', (await page.inputValue('#chatInput')) === '');
  check('취소해도 첨부 대기 줄은 비어 있다', (await page.locator('.att-chip').count()) === 0);

  console.log('\n[7] 사이드바 — 오늘 일정·할 일·스레드 리드·메모');
  check('요약판이 늘 펼쳐져 있다', await page.locator('#dashBody').isVisible());
  const dashText = await page.locator('#dashBody').innerText();
  check('처음에는 개인 일정이 비어 있다(시드 0건)', dashText.includes('오늘 일정이 없어요') && dashText.includes('할 일이 없어요') && dashText.includes('챙길 리드가 없어요'), dashText.slice(0, 200));
  check('메모 칸이 있다', await page.locator('#dashNote').isVisible());
  const dashFile = path.join(home, 'dashboard.json');
  check('dashboard.json 이 만들어졌다', fs.existsSync(dashFile));
  const empty = JSON.parse(fs.readFileSync(dashFile, 'utf8'));
  check('저장된 요약판도 빈 배열이다', empty.events.length === 0 && empty.tasks.length === 0 && empty.leads.length === 0, JSON.stringify(empty));

  check('입력 폼은 평소에 접혀 있다', (await page.locator('#dashTaskText').count()) === 0 && (await page.locator('#dashEvTitle').count()) === 0);
  await page.locator('#dashBody [data-act="form-task"]').first().click();
  await sleep(250);
  check('＋ 를 누르면 할 일 입력 폼이 펼쳐진다', await page.locator('#dashTaskText').isVisible());
  await page.fill('#dashTaskText', '전단지 200장 사무실에 쌓아두기');
  await page.locator('#dashBody [data-act="add-task"]').click();
  await sleep(700);
  const saved2 = JSON.parse(fs.readFileSync(dashFile, 'utf8'));
  check('사이드바에서 할 일을 추가할 수 있다', saved2.tasks.length === 1 && saved2.tasks.some((t) => t.text.includes('전단지 200장')), JSON.stringify(saved2.tasks.map((t) => t.text)));

  await page.locator('#dashBody input[data-toggle="task"]').first().click();
  await sleep(700);
  const saved = JSON.parse(fs.readFileSync(dashFile, 'utf8'));
  check('사이드바에서 체크하면 dashboard.json 에 저장된다', saved.tasks[0] && saved.tasks[0].done === true, JSON.stringify(saved.tasks[0]));

  await page.locator('#dashBody [data-act="form-event"]').first().click();
  await sleep(250);
  check('＋ 를 누르면 일정 입력 폼이 펼쳐진다', (await page.locator('#dashEvTitle').isVisible()) && (await page.locator('#dashEvDate').isVisible()) && (await page.locator('#dashEvTime').isVisible()));
  const dateBox = await page.evaluate(() => {
    const d = document.getElementById('dashEvDate').getBoundingClientRect();
    const t = document.getElementById('dashEvTime').getBoundingClientRect();
    const s = document.getElementById('sidebar');
    return { dw: d.width, tw: t.width, sw: s.getBoundingClientRect().width, right: t.right <= s.getBoundingClientRect().right + 1, grow: t.bottom - d.top };
  });
  check('날짜·시각 칸이 찌그러지지 않는다', dateBox.dw >= 90 && dateBox.tw >= 74 && dateBox.right && dateBox.grow < 40, JSON.stringify(dateBox));
  await page.fill('#dashEvTitle', '광산구 현수막 설치 확인');
  await page.locator('#dashBody [data-act="add-event"]').click();
  await sleep(700);
  const savedEv = JSON.parse(fs.readFileSync(dashFile, 'utf8'));
  check('사이드바에서 일정도 추가할 수 있다', savedEv.events.some((e) => e.title.includes('현수막 설치')), JSON.stringify(savedEv.events.map((e) => e.title)));
  const sumText = await page.locator('#dashSum').innerText();
  check('추가한 일정이 요약에 뜬다', /현수막/.test(sumText), sumText);
  check('추가하면 입력 폼은 다시 접힌다', (await page.locator('#dashEvTitle').count()) === 0);

  await page.locator('#dashBody [data-act="form-lead"]').first().click();
  await sleep(250);
  check('＋ 를 누르면 리드 입력 폼이 펼쳐진다', await page.locator('#dashLeadHandle').isVisible());
  await page.fill('#dashLeadHandle', '@sample_lead');
  await page.fill('#dashLeadNote', '그랜저 문의');
  await page.locator('#dashBody [data-act="add-lead"]').click();
  await sleep(700);
  const savedLead = JSON.parse(fs.readFileSync(dashFile, 'utf8'));
  check('스레드 리드도 직접 추가할 수 있다', savedLead.leads.length === 1 && savedLead.leads[0].handle === '@sample_lead', JSON.stringify(savedLead.leads));

  await page.fill('#dashNote', '오후 5시 인도 전 세차 확인');
  await sleep(1200);
  const saved3 = JSON.parse(fs.readFileSync(dashFile, 'utf8'));
  check('메모도 저장된다', saved3.note.includes('세차 확인'), saved3.note);
  await page.screenshot({ path: path.join(ART, '08-sidebar-dashboard.png') });

  // 다시 열어도 그대로 (서버가 파일에서 읽는다)
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#chatBody', { timeout: 5000 });
  await sleep(1200);
  const dashAfterReload = await page.locator('#dashBody').innerText();
  const noteAfterReload = await page.locator('#dashNote').inputValue();
  check('새로 열어도 사이드바 요약이 유지된다', dashAfterReload.includes('전단지 200장') && dashAfterReload.includes('@sample_lead') && noteAfterReload.includes('세차 확인'), JSON.stringify({ task: dashAfterReload.includes('전단지 200장'), note: noteAfterReload }));
  check('새로 열어도 작업 보관함이 유지된다', (await page.locator('#archList').innerText()).includes('오후 상담 멘트'), await page.locator('#archList').innerText());
  check('보관한 작업이 파일과 같다', JSON.parse(fs.readFileSync(archFile, 'utf8')).items.length === 1);
  check('새로 열어도 대화가 그대로 있다', (await page.locator('#chatBody .msg').count()) > 0);

  console.log('\n[8] 1024×768 — 2단 + 사이드바 접힘(서랍)');
  await page.setViewportSize({ width: 1024, height: 768 });
  await sleep(500);
  const sideOnScreen = async () => {
    const b = await page.locator('#sidebar').boundingBox();
    return !!b && b.x > -40 && b.width > 100;
  };
  check('중간 화면에서는 사이드바가 접혀 있다', !(await sideOnScreen()));
  check('대화와 작업판은 나란히 보인다', (await page.locator('#chatView').isVisible()) && (await page.locator('#paneDoc').isVisible()));
  check('☰ 로 사이드바를 열 수 있다', await page.locator('#sideOpenBtn').isVisible());
  check('작업판 탭은 그대로 4개', (await page.locator('#dtabSingle').isVisible()) && !(await page.locator('#tabSingle').isVisible()));
  const midGrid = await page.evaluate(() => {
    const kids = [...document.getElementById('singleView').children].map((el) => Math.round(el.getBoundingClientRect().left));
    return { cols: getComputedStyle(document.getElementById('singleView')).gridTemplateColumns, kids };
  });
  check('중간 화면 단일 안내는 한 줄로 쌓인다', midGrid.kids.length === 2 && midGrid.kids[0] === midGrid.kids[1], JSON.stringify(midGrid));
  await page.click('#sideOpenBtn');
  await sleep(400);
  check('☰ 를 누르면 사이드바 서랍이 열린다', await page.locator('#sidebar').isVisible());
  check('서랍 뒤에 가림막이 있다', await page.locator('#sideScrim').evaluate((el) => el.classList.contains('on')));
  const sbBox = await page.locator('#sidebar').boundingBox();
  check('서랍이 화면 안에 들어온다', sbBox && sbBox.x >= 0 && sbBox.width > 200, JSON.stringify(sbBox));
  await page.screenshot({ path: path.join(ART, '09-mid-drawer.png') });
  await page.click('#sideScrim');
  await sleep(400);
  check('가림막을 누르면 서랍이 닫힌다', !(await sideOnScreen()) && !(await page.locator('#sideScrim').evaluate((el) => el.classList.contains('on'))));
  await page.screenshot({ path: path.join(ART, '10-mid-2col.png') });

  console.log('\n[9] 760×800 — 위 6탭 전환');
  await page.setViewportSize({ width: 760, height: 800 });
  await sleep(500);
  check('좁은 창에서는 위 6개 탭이 보인다', await page.locator('#tabChat').isVisible());
  check('오른쪽 전용 탭은 숨는다', !(await page.locator('#dtabSingle').isVisible()));
  check('폭 조절 손잡이도 숨는다', !(await page.locator('#paneResizer').isVisible()));
  await page.click('#tabChat');
  await sleep(300);
  check('대화 탭이 먼저 보인다', (await page.locator('#chatView').isVisible()) && !(await page.locator('#paneDoc').isVisible()));
  check('좁은 창 대화 머리에 ☰ 가 있다', await page.locator('#sideOpenBtn').isVisible());
  await page.locator('#chatBody .msg.her .msg-act[data-codex-msg]').first().click();
  await sleep(600);
  check('좁은 창에서 코덱스로 전달하면 PC 작업 탭이 열린다', (await page.locator('#codexView').isVisible()) && !(await page.locator('#chatView').isVisible()));
  check('넘긴 글이 좁은 창 지시칸에 들어 있다', (await page.inputValue('#cxPrompt')).includes('오후 2시에 상담'), JSON.stringify(await page.inputValue('#cxPrompt')));
  await page.fill('#cxPrompt', '');
  await page.click('#tabChat');
  await sleep(350);
  await page.click('#tabSingle');
  await sleep(350);
  check('좁은 창 단일 안내: 대화는 숨는다', (await page.locator('#singleView').isVisible()) && !(await page.locator('#chatView').isVisible()));
  check('차종 카드가 보인다', await page.locator('#carCard').isVisible());
  await page.click('#tabReply');
  await sleep(300);
  check('좁은 창 답문의: 차종 카드는 숨는다', (await page.locator('#replyView').isVisible()) && !(await page.locator('#carCard').isVisible()));
  await page.click('#tabCodex');
  await sleep(500);
  check('좁은 창 PC 작업 탭이 열린다', (await page.locator('#codexView').isVisible()) && !(await page.locator('#chatView').isVisible()));
  check('좁은 창 PC 작업에서도 폴더·지시 입력칸이 보인다', (await page.locator('#cxFolder').isVisible()) && (await page.locator('#cxPrompt').isVisible()));
  await page.screenshot({ path: path.join(ART, '11-narrow.png') });
  await page.click('#tabCare');
  await sleep(800);
  check('좁은 창 안부·고객 탭이 열린다', (await page.locator('#careView').isVisible()) && !(await page.locator('#chatView').isVisible()));
  await page.screenshot({ path: path.join(ART, '11b-narrow-care.png') });
  await page.click('#tabChat');
  await sleep(300);
  check('좁은 창 대화 탭으로 돌아온다', await page.locator('#chatView').isVisible());
  await page.click('#sideOpenBtn');
  await sleep(400);
  check('좁은 창에서도 ☰ 로 오늘 일정을 연다', (await page.locator('#sidebar').isVisible()) && (await page.locator('#dashBody').isVisible()));
  await page.click('#sideScrim');
  await sleep(400);
  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(500);
  check('다시 넓히면 3단으로 돌아온다', (await page.locator('#sidebar').isVisible()) && (await page.locator('#chatView').isVisible()) && (await page.locator('#paneDoc').isVisible()));

  check('콘솔 오류 0건', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));

  console.log('\n[10] 로그인 안 된 상태');
  const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-browser2-'));
  const app2 = await startApp({ home: home2, port: 48970, baseUrl: mock.baseUrl });
  const page2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs2 = [];
  await watchErrors(page2, errs2);
  await page2.goto(app2.base + '/', { waitUntil: 'domcontentloaded' });
  await page2.waitForSelector('#connBadge', { timeout: 5000 });
  await sleep(1200);
  check('배지가 로그인 필요', (await page2.locator('#connText').textContent()).includes('로그인 필요'));
  check('연결 설정 창이 펼쳐진다', await page2.locator('#connPanel').evaluate((el) => el.classList.contains('open')));
  check('카카오 연결 버튼이 보인다', (await page2.locator('#connBody').innerText()).includes('카카오로 피클 연결'));
  check('대화창에 연결 안내가 뜬다', (await page2.locator('#chatBody').innerText()).includes('카카오로 피클 연결'));
  check('입력창 전송 버튼이 잠긴다', await page2.locator('#chatSendBtn').isDisabled());
  check('첨부 버튼도 잠긴다', await page2.locator('#attachBtn').isDisabled());
  check('로그아웃 버튼도 잠긴다', await page2.locator('#logoutBtn').isDisabled());
  await page2.screenshot({ path: path.join(ART, '12-signed-out.png') });

  check('로그인 안 된 화면도 콘솔 오류 0건', errs2.length === 0, errs2.slice(0, 5).join(' | '));

  await page2.close();
  await stopApp(app2);
  fs.rmSync(home2, { recursive: true, force: true });

  console.log('\n[11] 서버에 닿지 않을 때 (로그인은 남아 있음)');
  const deadMock = await startMockPickle();
  const deadUrl = deadMock.baseUrl;
  await deadMock.close();
  const home3 = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-browser3-'));
  const app3 = await startApp({
    home: home3,
    port: 48975,
    baseUrl: deadUrl,
    seed: { login_session_token: 'ls_mock_1', room_id: 'mock-room' },
  });
  const page3 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs3 = [];
  await watchErrors(page3, errs3);
  try {
    await page3.goto(app3.base + '/', { waitUntil: 'domcontentloaded' });
    await page3.waitForSelector('#connBadge', { timeout: 5000 });
    let errored = false;
    for (let i = 0; i < 50; i++) {
      await sleep(200);
      if ((await page3.locator('#connText').textContent()).includes('연결 오류')) {
        errored = true;
        break;
      }
    }
    check('연결 실패는 배지에 표시된다', errored);
    const body = await page3.locator('#chatBody').innerText();
    check('로그인은 남아 있으니 다시 연결을 권한다', body.includes('다시 연결') && !body.includes('카카오로 피클 연결'));
    check('연결 실패 화면도 콘솔 오류 0건', errs3.length === 0, errs3.slice(0, 4).join(' | '));
    await page3.screenshot({ path: path.join(ART, '13-error.png') });
  } finally {
    await page3.close();
    await stopApp(app3);
    fs.rmSync(home3, { recursive: true, force: true });
  }

  await browser.close();
  await stopApp(app);
  await mock.close();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(samplePng, { force: true });

  console.log(`\n결과: ${failures === 0 ? '전부 통과' : failures + '건 실패'}`);
  if (failures) {
    console.log('\n서버 로그(마지막):\n' + app.log().slice(-1500));
  }
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error('E2E 실패:', e && e.stack ? e.stack : e);
  process.exit(1);
});
