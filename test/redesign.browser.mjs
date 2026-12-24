// 🚀 RaraTalk 2차 대개편 브라우저 검증 (Chromium headless)
//   · 지휘소 AI 비서 팀 카드 4개 · PC/태블릿/모바일 가로 넘침 없음 · 콘솔 오류 0
//   · 뒤로가기 단추 + 브라우저 history(popstate)
//   · 단일 안내·차종 비교 단계별 편집 · 혜택/특장 프리셋 선택 및 이름·조건·금액 수정
//   · 코덱스·제미나이 독립 슬롯 동시 실행 · 한쪽만 중지 · 로그·결과 분리
//   node test/redesign.browser.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMockPickle } from './mock-pickle.mjs';
import { buildFeed, calendarWindow } from '../lib/calendar.mjs';

const PW_PATH = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const pwMod = await import(PW_PATH);
const chromium = pwMod.chromium || (pwMod.default && pwMod.default.chromium);
if (!chromium) throw new Error('playwright-core 를 불러오지 못했습니다: ' + PW_PATH);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');
const ART = path.join(HERE, 'artifacts');
const EXE = process.env.CHROMIUM_PATH || (process.platform === 'win32'
  ? ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(file => fs.existsSync(file))
  : '/workspace/.toolchain/browsers/chromium_headless_shell-1148/chrome-linux/headless_shell');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}

async function mockCalendar(page) {
  await page.route('**/api/calendar**',async route=>{
    const month=new URL(route.request().url()).searchParams.get('month') || calendarWindow().month;
    const date=month.replace('-','')+'15';
    const primary=['BEGIN:VCALENDAR',...['첫 일정 <script>','두 번째 일정'].flatMap((summary,i)=>['BEGIN:VEVENT','UID:p'+i,'DTSTART;TZID=Asia/Seoul:'+date+'T'+String(i+9).padStart(2,'0')+'0000','SUMMARY:'+summary,'END:VEVENT']),'END:VCALENDAR'].join('\r\n');
    const customer=['BEGIN:VCALENDAR','BEGIN:VEVENT','UID:c1','DTSTART;VALUE=DATE:'+date,'SUMMARY:고객 상담','END:VEVENT','END:VCALENDAR'].join('\r\n');
    const feed=buildFeed({month,sources:[{key:'primary',label:'기본',ics:primary},{key:'customer',label:'고객관리',ics:customer}]});
    await route.fulfill({json:feed});
  });
}

async function startApp({ home, port, baseUrl, extraEnv }) {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'session.json'), JSON.stringify({ login_session_token: 'ls_mock_1', room_id: 'mock-room', user_id: 'user-live-test' }), 'utf8');
  const child = spawn(process.execPath, [path.join(APP, 'server.mjs')], {
    cwd: APP,
    env: {
      ...process.env, LARATALK_HOME: home, LARATALK_PORT: String(port), LARATALK_BASE_URL: baseUrl,
      LARATALK_NO_BROWSER: '1', LARATALK_VERBOSE: '1', ...(extraEnv || {}),
      RARATALK_CUSTOMER_DB: path.join(home,'test-customer.db'),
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

function writeFakeFiles(root) {
  const dir = path.join(root, 'fakebin');
  fs.mkdirSync(dir, { recursive: true });
  const codex = path.join(dir, 'codex');
  fs.writeFileSync(codex, `#!${process.execPath}\n` +
    "const args=process.argv.slice(2);const say=o=>process.stdout.write(JSON.stringify(o)+'\\n');\n" +
    "if(args[0]==='--version'){console.log('codex-cli 9.9.9');process.exit(0);}\n" +
    "if(args[0]==='exec'&&args.includes('--help')){console.log('  --json  --cd  --sandbox  --skip-git-repo-check');process.exit(0);}\n" +
    "let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{\n" +
    " const run=()=>{say({type:'thread.started'});say({type:'item.started',item:{type:'command_execution',command:'dir'}});say({type:'item.completed',item:{type:'command_execution',command:'dir',aggregated_output:'a.txt',exit_code:0}});say({type:'item.completed',item:{type:'agent_message',text:'코덱스 결과: '+input.trim()}});say({type:'turn.completed'});setTimeout(()=>process.exit(0),20);};\n" +
    " if(input.includes('천천히')) setTimeout(run,2600); else run();\n});\n", 'utf8');
  fs.chmodSync(codex, 0o755);
  const gemini = path.join(dir, 'gemini');
  fs.writeFileSync(gemini, `#!${process.execPath}\n` +
    "const args=process.argv.slice(2);\n" +
    "if(args.includes('--version')){console.log('0.71.1');process.exit(0);}\n" +
    "if(args.includes('--help')){console.log('Usage: gemini [options]\\n -p, --prompt --approval-mode --skip-trust --yolo --output-format');process.exit(0);}\n" +
    "const i=args.indexOf('-p');const prompt=i>=0?args[i+1]:'';\n" +
    "const run=()=>{console.log('제미나이 시작');console.log('제미나이 결과: '+prompt);setTimeout(()=>process.exit(0),20);};\n" +
    "if(prompt.includes('천천히')) setTimeout(run,2600); else run();\n", 'utf8');
  fs.chmodSync(gemini, 0o755);
  const work = path.join(root, 'project');
  fs.mkdirSync(work, { recursive: true });
  const codexHome = path.join(root, 'codex-home');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'auth.json'), JSON.stringify({ tokens: { access_token: 'test' } }), 'utf8');
  const geminiHome = path.join(root, 'gemini-home');
  fs.mkdirSync(path.join(geminiHome, '.gemini'), { recursive: true });
  fs.writeFileSync(path.join(geminiHome, '.gemini', 'oauth_creds.json'), JSON.stringify({ access_token: 'test' }), 'utf8');
  function launcher(file) {
    if(process.platform !== 'win32') return file;
    fs.renameSync(file,file+'.cjs');
    fs.writeFileSync(file+'.cmd',`@echo off\r\n"${process.execPath}" "%~dp0\\${path.basename(file)}.cjs" %*\r\n`,'utf8');
    return file+'.cmd';
  }
  return { codex:launcher(codex), gemini:launcher(gemini), work, codexHome, geminiHome };
}

async function main() {
  fs.mkdirSync(ART, { recursive: true });
  const mock = await startMockPickle();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'raratalk-redesign-'));
  const f = writeFakeFiles(home);
  const app = await startApp({
    home, port: 49760, baseUrl: mock.baseUrl,
    extraEnv: {
      LARATALK_CODEX_PATH: f.codex, CODEX_HOME: f.codexHome,
      LARATALK_GEMINI_PATH: f.gemini, GEMINI_CLI_HOME: f.geminiHome, GEMINI_API_KEY: 'test',
    },
  });
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await mockCalendar(page);
  const errors = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = (m.location && m.location().url) || '';
    if (/cdn\.jsdelivr\.net/i.test(url)) return;
    errors.push(m.text() + (url ? ' (' + url + ')' : ''));
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  try {
    console.log('\n[1] 지휘소 홈 — AI 비서 팀 카드 4개');
    await page.goto(app.base + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#commandView:not(.hidden)', { timeout: 8000 });
    await sleep(700);
    check('지휘소 홈이 열린다', await page.locator('#commandView').isVisible());
    check('AI 비서 팀 카드가 4개', (await page.locator('.cc-team-card').count()) === 4, String(await page.locator('.cc-team-card').count()));
    const teamText = await page.locator('.cc-team-grid').innerText();
    for (const label of ['고객·안부 비서', '스레드 비서', '견적·영업 비서', 'PC 개발 비서']) check('홈 카드: ' + label, teamText.includes(label));
    check('고객·안부 계절/행사 프리셋 칩이 보인다', (await page.locator('#ccCareTones .care-tone-chip').count()) >= 2, String(await page.locator('#ccCareTones .care-tone-chip').count()));
    check('PC 개발 비서에 코덱스·제미나이 상태 줄이 따로 있다', (await page.locator('#ccPcCodexText').innerText()).includes('코덱스') && (await page.locator('#ccPcGeminiText').innerText()).includes('제미나이'));
    check('처음에는 뒤로 단추가 숨는다', await page.locator('#navBackBtn').isHidden());
    await page.screenshot({ path: path.join(ART, 'redesign-01-home-1440.png') });

    console.log('\n[1-2] 월간 달력 · 날짜 팝업 · 월 이동');
    await page.waitForFunction(()=>!!cc.calendar?.month && !cc.calendarLoading);
    const currentMonth=calendarWindow().month;
    const day15='[data-cal-date="'+currentMonth+'-15"]';
    check('일~토 7열 달력', await page.locator('.cc-cal-month').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length===7));
    check('오늘 날짜 강조', await page.locator('[data-cal-date="'+calendarWindow().today+'"]').getAttribute('aria-current')==='date');
    check('날짜 칸에는 전체 개수와 짧은 제목 두 줄만 표시', await page.locator(day15+' .cc-cal-badge').innerText()==='3건' && await page.locator(day15+' .cc-cal-titles>span').count()===2);
    await page.click(day15);
    check('날짜 팝업에는 시간·제목·기본/고객관리 전체 목록', await page.locator('#calDayModal .cc-cal-event').count()===3 && (await page.locator('#calDayModal').innerText()).includes('09:00') && (await page.locator('#calDayModal').innerText()).includes('고객관리'));
    check('일정 제목의 HTML 문자는 텍스트로 표시', (await page.locator('#calDayModal').innerText()).includes('<script>') && await page.locator('#calDayModal script').count()===0);
    await page.keyboard.press('Escape');
    check('Escape로 닫고 선택 날짜로 포커스 복귀', await page.locator('#calDayModal').count()===0 && await page.locator(day15).evaluate(el=>el===document.activeElement));
    await page.click('#calendarBody [aria-label="다음달"]');
    await page.waitForFunction(month=>!cc.calendarLoading && cc.calendar.month!==month,currentMonth);
    check('다음달 이동 시 서버 월 조회를 갱신', await page.evaluate(()=>cc.calendar.month===cc.calMonth));
    await page.click('#calendarBody [aria-label="이전달"]');
    await page.waitForFunction(month=>!cc.calendarLoading && cc.calendar.month===month,currentMonth);
    await page.click('[data-cal-date="'+currentMonth+'-02"]');
    check('일정이 없는 날짜도 팝업 안내 표시', (await page.locator('#calDayModal').innerText()).includes('일정이 없어요'));
    await page.click('#calDayModal .conn-x');
    await page.evaluate(()=>{ cc.calMonth='2026-12'; return calLoad(false); });
    await page.click('#calendarBody [aria-label="다음달"]');
    await page.waitForFunction(()=>!cc.calendarLoading && cc.calendar.month==='2027-01');
    check('12월 → 다음 해 1월 이동', (await page.locator('#calMonthLabel').innerText())==='2027년 1월');
    await page.locator('#calendarBody button',{hasText:'오늘',exact:true}).click();
    await page.waitForFunction(month=>!cc.calendarLoading && cc.calendar.month===month,currentMonth);
    check('오늘 버튼으로 현재 달 복귀', await page.evaluate(month=>cc.calMonth===month,currentMonth));
    await page.evaluate(()=>ccToggleChat(false));
    await page.setViewportSize({width:390,height:844});
    await page.waitForFunction(()=>document.querySelector('.sidebar').getBoundingClientRect().right<=1);
    await page.locator('#calendarCard').screenshot({path:path.join(ART,'calendar-month-390.png')});
    await page.click(day15);
    check('390px 날짜 팝업 전체 목록과 가로 넘침 없음',await page.locator('#calDayModal .cc-cal-event').count()===3 && await page.locator('#calDayModal .conn-card').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.locator('#calDayModal').screenshot({path:path.join(ART,'calendar-day-390.png')});
    await page.click('#calDayModal .conn-x');
    await page.setViewportSize({width:1440,height:900});
    await page.evaluate(()=>ccToggleChat(true));

    console.log('\n[1-3] 안부 전체 선택·해제 · 수정 문구 복사 · 순차 문자 열기');
    await page.evaluate(()=>{
      window.__careOriginal=care.data; window.__smsLinks=[]; window.__copies=[];
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.__copies.push(text);}}});
      document.addEventListener('click',e=>{const a=e.target.closest('a[href^="sms:"]'); if(a){e.preventDefault();window.__smsLinks.push(a.href);}});
      const recipients=[{id:901,name:'테스트 하나',alias:'하나',phone:'01011112222',ready:true},{id:902,name:'번호 없음',phone:'',ready:false},{id:903,name:'테스트 둘',alias:'둘',phone:'01033334444',ready:false,reason:'확인 필요'}];
      care.data={ok:true,today:calToday(),manager:'담당자',plans:[{day:calToday(),recipients},{day:calToday(),recipients:[recipients[0]]}]};
      care.byId=Object.fromEntries(recipients.map(r=>[r.id,r]));
      care.progressDay=''; careOpenPopup('button');
    });
    check('여러 계획에 중복된 고객은 한 번만 표시', await page.locator('#carePopup [data-care-check]').count()===3);
    await page.fill('#carePopup [data-care-msg="901"]','직접 수정한 안부 문구');
    await page.click('[data-care="popup-clear-all"]');
    check('전체 해제로 선택 0명, 순차 버튼 비활성', await page.locator('#carePopup [data-care-check]:checked').count()===0 && await page.locator('#carePopupNext').getAttribute('aria-disabled')==='true');
    await page.click('[data-care="popup-select-all"]');
    check('전체 선택은 수동 선택과 같은 상태에 반영', await page.locator('#carePopup [data-care-check]:checked').count()===3 && await page.evaluate(()=>Object.values(care.checked).every(Boolean)));
    check('전체 선택·해제 후 직접 수정한 문구 유지', await page.locator('#carePopup [data-care-msg="901"]').inputValue()==='직접 수정한 안부 문구');
    await page.click('#carePopupSms'); await sleep(80);
    check('첫 대상 문자와 수정한 문구를 복사', await page.evaluate(()=>window.__smsLinks.length===1 && window.__smsLinks[0].startsWith('sms:01011112222?body=') && window.__copies[0]==='직접 수정한 안부 문구'));
    check('진행 상태 1/2 완료와 번호 없음 제외 표시', (await page.locator('#carePopupProgress').innerText()).includes('1/2 완료') && (await page.locator('#carePopupProgress').innerText()).includes('번호 없음 1명 제외'));
    await page.click('[data-care="popup-close"]');
    await page.evaluate(()=>careOpenPopup('button'));
    check('팝업을 다시 열어도 진행과 문구 유지', (await page.locator('#carePopupProgress').innerText()).includes('1/2 완료') && await page.locator('#carePopup [data-care-msg="901"]').inputValue()==='직접 수정한 안부 문구');
    await page.click('#carePopupNext'); await sleep(80);
    check('다음 선택 고객을 순서대로 열고 완료 후 비활성', await page.evaluate(()=>window.__smsLinks.length===2 && window.__smsLinks[1].startsWith('sms:01033334444')) && (await page.locator('#carePopupProgress').innerText()).includes('2/2 완료') && await page.locator('#carePopupNext').getAttribute('aria-disabled')==='true');
    await page.setViewportSize({width:390,height:844});
    check('390px 안부 팝업 선택·진행 버튼 가로 넘침 없음',await page.locator('#carePopup .conn-card').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    check('390px에서도 순차 발송 버튼이 팝업 안에 보인다',await page.locator('#carePopupNext').evaluate(el=>{const r=el.getBoundingClientRect(), card=el.closest('.conn-card').getBoundingClientRect();return r.bottom<=card.bottom && r.top>=card.top;}));
    await page.locator('#carePopup').screenshot({path:path.join(ART,'care-sequence-390.png')});
    await page.click('[data-care="popup-finish"]');
    check('완료는 순차 진행 패널을 닫고 고객별 열었음 표시는 유지', !await page.locator('#carePopupSequence').isVisible() && (await page.locator('[data-care-status="901"]').innerText()).includes('✓ 문자 앱 열었음'));
    await page.evaluate(()=>{
      care.clicked={}; care.skipped={}; care.sequenceActive=false;
      care.data.plans[0].recipients.push({id:904,name:'마지막 고객',phone:'01055556666',ready:false});
      careRenderPopup();
    });
    await page.click('[data-care="popup-clear-all"]');
    await page.locator('[data-care-check="901"]').check();
    check('개별 선택 시 하단 카운트 실시간 갱신', (await page.locator('#carePopupCount').innerText())==='선택 1명 / 오늘 4명');
    const singleBefore=await page.evaluate(()=>window.__smsLinks.length);
    await page.click('#carePopupSms'); await sleep(80);
    check('한 명 선택 시 바로 문자 앱을 열고 순차 패널은 숨김', await page.evaluate(n=>window.__smsLinks.length===n+1 && window.__smsLinks.at(-1).startsWith('sms:01011112222?body='),singleBefore) && !await page.locator('#carePopupSequence').isVisible());
    await page.click('[data-care="popup-select-all"]');
    await page.click('#carePopupSms'); await sleep(80);
    check('여러 명 선택 후 문자 앱 열기는 다음 미처리 고객을 표시', await page.locator('#carePopupSequence').isVisible() && (await page.locator('#carePopupProgress').innerText()).includes('다음 3/3 마지막 고객 열기'));
    const skipBefore=await page.evaluate(()=>window.__smsLinks.length);
    await page.click('#carePopupSkip');
    check('건너뛰기는 문자 앱을 열지 않고 고객별 상태와 진행 바에 반영', await page.evaluate(n=>window.__smsLinks.length===n && !care.clicked[904],skipBefore) && (await page.locator('[data-care-status="904"]').innerText()).includes('건너뜀') && (await page.locator('#carePopupProgress').innerText()).includes('건너뜀 1명') && await page.locator('#carePopupNext').getAttribute('aria-disabled')==='true');
    await page.locator('[data-care-check="904"]').uncheck();
    await page.locator('[data-care-check="904"]').check();
    await page.fill('[data-care-msg="904"]','건너뛴 뒤 수정한 문구');
    await page.click('#carePopupNext'); await sleep(80);
    check('건너뛴 고객을 다시 선택하면 수정한 문구로 1:1 열기 재개', await page.evaluate(()=>window.__smsLinks.at(-1)==='sms:01055556666?body='+encodeURIComponent('건너뛴 뒤 수정한 문구')));
    await page.click('[data-care="popup-close"]');
    await page.setViewportSize({width:1440,height:900});
    await page.evaluate(()=>{care.data=window.__careOriginal; care.checked={};care.clicked={};care.skipped={};care.sequenceActive=false;care.progressDay='';});

    console.log('\n[2] 단일 안내 — 단계별 카드 · 혜택/특장 프리셋 자유편집');
    await page.click('#commandView .cc-team-sales .cc-button:has-text("단일 안내 만들기")');
    await page.waitForSelector('#singleView:not(.hidden)', { timeout: 5000 });
    await sleep(300);
    check('단일 안내 화면이 열린다', await page.locator('#singleView').isVisible());
    check('상단 ← 뒤로 단추가 보인다', await page.locator('#navBackBtn').isVisible());
    check('단계 카드 4개(차량·혜택·특장·합계/멘트)', (await page.locator('#estimateEditor .step-card').count()) === 4, String(await page.locator('#estimateEditor .step-card').count()));
    const bp = await page.locator('#benefitPresets .preset-chip').allInnerTexts();
    for (const need of ['연말 특별조건', '전시차 기본', '순수 전시차', '탁송료 할인', '다자녀/세제 감면', '노후차 지원', '+ 직접 추가']) check('지원혜택 프리셋: ' + need, bp.some((t) => t.includes(need)), bp.join(' / '));
    const ep = await page.locator('#extraPresets .preset-chip').allInnerTexts();
    for (const need of ['썬팅', '블랙박스', '언더코팅', '유리막코팅', '전동 윙바디', '냉동탑/리프트', '탁송료', '+ 직접 추가']) check('특장·용품 프리셋: ' + need, ep.some((t) => t.includes(need)), ep.join(' / '));

    const beforeTotal = Number((await page.locator('#estSumTotal').innerText()).replace(/[^0-9]/g, ''));
    await page.locator('#benefitPresets [data-benefit-preset="yearEnd"]').click();
    await sleep(200);
    const brow = page.locator('#benefitList .item-row').last();
    await brow.locator('.item-name').fill('연말 특별조건 수정');
    await brow.locator('.item-note').fill('재고 한정 · 12월 말까지');
    await brow.locator('.item-amount').fill('550000');
    await sleep(250);
    const afterBenefit = Number((await page.locator('#estSumTotal').innerText()).replace(/[^0-9]/g, ''));
    check('혜택 행 추가 후 이름·조건·금액 수정이 합계에 반영(55만 차감)', afterBenefit === beforeTotal - 550000, `${beforeTotal} → ${afterBenefit}`);
    let msg = await page.locator('#singleMsgPreview').innerText();
    check('카톡 멘트에 수정한 이름·조건·금액이 들어간다', msg.includes('연말 특별조건 수정') && msg.includes('재고 한정 · 12월 말까지') && msg.includes('-550,000원'));
    check('카톡 멘트에 마크다운 별표(**)가 없다', !msg.includes('**'));

    const extraBefore = await page.locator('#extraList .item-row').count();
    await page.locator('#extraPresets [data-extra-preset="tinting"]').click();
    await sleep(200);
    check('특장·용품 프리셋을 누르면 행이 추가된다', (await page.locator('#extraList .item-row').count()) === extraBefore + 1);
    const erow = page.locator('#extraList .item-row').last();
    await erow.locator('.item-name').fill('썬팅 - 레인보우 V90');
    await erow.locator('.item-note').fill('앞면 35% / 뒷면 15%');
    await erow.locator('.item-amount').fill('450000');
    await sleep(250);
    const afterExtra = Number((await page.locator('#estSumTotal').innerText()).replace(/[^0-9]/g, ''));
    check('특장·용품 이름·내용·금액 수정이 합계에 반영(+45만)', afterExtra === afterBenefit + 450000, `${afterBenefit} → ${afterExtra}`);
    msg = await page.locator('#singleMsgPreview').innerText();
    check('멘트에 수정한 썬팅 브랜드·농도·금액이 들어간다', msg.includes('썬팅 - 레인보우 V90') && msg.includes('앞면 35% / 뒷면 15%') && msg.includes('450,000원'));
    await page.screenshot({ path: path.join(ART, 'redesign-02-single-1440.png') });

    console.log('\n[3] 차종 비교 — 같은 편집기로 비교표·멘트 즉시 반영');
    await page.evaluate("setView('home')");
    await sleep(250);
    await page.click('#commandView .cc-team-sales .cc-button:has-text("차종 비교")');
    await page.waitForSelector('#compareView:not(.hidden)');
    await sleep(300);
    check('차종 비교 화면이 열린다', await page.locator('#compareView').isVisible());
    check('차종 비교에서도 단계별 편집기를 그대로 쓴다', (await page.locator('#compareEditorMount #estimateEditor .step-card').count()) === 4);
    check('비교표가 차종별로 그려진다', (await page.locator('#compareTable tbody tr').count()) >= 6);
    const cmpMsg = await page.locator('#compareMsgPreview').innerText();
    check('비교 멘트에도 수정한 혜택·썬팅이 들어간다', cmpMsg.includes('연말 특별조건 수정') && cmpMsg.includes('썬팅 - 레인보우 V90'));
    check('비교 멘트에도 별표(**)가 없다', !cmpMsg.includes('**'));

    console.log('\n[4] 뒤로가기 — 상단 버튼과 브라우저 history');
    // 홈(기준) → 단일 → 비교 순서로 쌓고, 브라우저 뒤로 두 번 → 단일 → 홈
    await page.evaluate("setView('home', {replaceHistory:true})"); await sleep(250);
    // history 기준점을 홈으로 맞춘다(테스트에서 앞선 이동이 만든 항목과 분리)
    await page.evaluate("history.replaceState({ raratalkEstimate: true, view: 'home', depth: 0 }, '')");
    await page.evaluate("setView('single')"); await sleep(250);
    await page.evaluate("setView('compare')"); await sleep(250);
    check('비교 화면에서 뒤로 단추 보임', await page.locator('#navBackBtn').isVisible());
    await page.goBack(); await sleep(350);
    check('브라우저 뒤로 → 단일 안내', (await page.locator('#singleView').isVisible()) && (await page.locator('#ccPageTitle').innerText()) === '단일 안내');
    await page.goBack(); await sleep(350);
    check('브라우저 뒤로 → 지휘소 홈', (await page.locator('#commandView').isVisible()) && (await page.locator('#ccPageTitle').innerText()) === '지휘소');
    check('홈에서는 뒤로 단추가 숨는다', await page.locator('#navBackBtn').isHidden());
    await page.evaluate("setView('single')"); await sleep(250);
    await page.click('#navBackBtn'); await sleep(350);
    check('상단 ← 뒤로 단추 → 지휘소 홈', (await page.locator('#commandView').isVisible()) && (await page.locator('#navBackBtn').isHidden()));

    console.log('\n[5] PC 작업 — 코덱스·제미나이 독립 슬롯 동시 실행');
    await page.click('[data-cc-view="codex"]');
    await page.waitForSelector('#codexView:not(.hidden)');
    await sleep(1200);
    check('PC 작업 화면이 열린다', await page.locator('#codexView').isVisible());
    check('도우미 패널이 코덱스·제미나이 두 개', (await page.locator('#cxPanelCodex').count()) === 1 && (await page.locator('#cxPanelGemini').count()) === 1);
    check('도우미 탭 2개', (await page.locator('.cx-provider-tab').count()) === 2);
    await page.waitForFunction(() => (document.getElementById('cxBadgeText').textContent || '').includes('9.9.9'), null, { timeout: 8000 });
    check('코덱스 상태 배지에 버전 표시', (await page.locator('#cxBadgeText').innerText()).includes('9.9.9'));

    await page.fill('#cxFolder', f.work);
    await page.fill('#cxPrompt', '천천히 코덱스 작업');
    await page.click('#cxRunBtn');
    await sleep(200);
    await page.click('#cxTabGemini');
    await sleep(150);
    check('제미나이 탭을 누르면 제미나이 패널이 보인다', (await page.locator('#cxPanelGemini').isVisible()) && !(await page.locator('#cxPanelCodex').isVisible()));
    await page.waitForFunction(() => (document.getElementById('cxGBadgeText').textContent || '').includes('0.71.1'), null, { timeout: 8000 });
    await page.fill('#cxGFolder', f.work);
    await page.fill('#cxGPrompt', '천천히 제미나이 작업');
    await page.click('#cxGRunBtn');
    await sleep(450);

    const stBoth = await page.evaluate(async () => {
      const c = await (await fetch('/api/codex/status?provider=codex')).json();
      const g = await (await fetch('/api/codex/status?provider=gemini')).json();
      return { c: c.job, g: g.job };
    });
    check('코덱스와 제미나이가 동시에 실행 중', stBoth.c && stBoth.g && stBoth.c.state === 'running' && stBoth.g.state === 'running', JSON.stringify({ c: stBoth.c && stBoth.c.state, g: stBoth.g && stBoth.g.state }));
    check('두 작업 ID 가 서로 다르다', !!stBoth.c && !!stBoth.g && stBoth.c.id !== stBoth.g.id);
    check('두 작업의 provider 가 각각 codex·gemini', stBoth.c.provider === 'codex' && stBoth.g.provider === 'gemini');
    const tabNow = await page.locator('.cx-provider-tab').allInnerTexts();
    check('두 탭 모두 작업 중 상태를 보여 준다', tabNow.every((t) => t.includes('작업 중')), tabNow.join(' | '));

    // 제미나이만 중지 → 코덱스는 계속 실행 중이어야 한다.
    await page.click('#cxGStopBtn');
    await sleep(350);
    const stAfterStop = await page.evaluate(async () => {
      const c = await (await fetch('/api/codex/status?provider=codex')).json();
      const g = await (await fetch('/api/codex/status?provider=gemini')).json();
      return { c: c.job, g: g.job };
    });
    check('제미나이만 중지되고 코덱스는 계속 실행 중', stAfterStop.g.state === 'stopped' && stAfterStop.c.state === 'running', JSON.stringify({ c: stAfterStop.c.state, g: stAfterStop.g.state }));
    check('제미나이 패널 결과에 중지 표시', (await page.locator('#cxGResultTitle').innerText()).includes('중지') || (await page.locator('#cxGResultBody').innerText()).includes('중지'));

    // 코덱스 완료를 기다린다(서버를 Node 쪽에서 직접 확인).
    let codexDone = false;
    for (let i = 0; i < 40; i++) {
      const c = await (await fetch(app.base + '/api/codex/status?provider=codex')).json();
      if (c.job && c.job.state === 'done') { codexDone = true; break; }
      await sleep(200);
    }
    check('중지되지 않은 코덱스 작업은 끝까지 완료된다', codexDone);
    await sleep(700);
    await page.click('#cxTabCodex');
    await page.waitForFunction(() => (document.getElementById('cxResultBody').textContent || '').includes('코덱스 결과'), null, { timeout: 5000 }).catch(() => {});
    await sleep(250);
    const cRes = await page.locator('#cxResultBody').innerText();
    const cLog = await page.locator('#cxLog').innerText();
    check('코덱스 결과가 따로 표시된다', cRes.includes('코덱스 결과') && cRes.includes('천천히 코덱스 작업'), cRes.slice(0, 120));
    check('코덱스 로그에 코덱스 지시가 남는다', cLog.includes('코덱스 결과'));
    const gLogText = await page.locator('#cxGLog').innerText();
    await page.click('#cxTabGemini');
    await sleep(250);
    const gLog2 = await page.locator('#cxGLog').innerText();
    check('제미나이 로그에 코덱스 결과가 섞이지 않는다', !gLog2.includes('코덱스 결과'), gLog2.slice(0, 120));
    check('결과 복사 단추가 각 패널에 따로 있다', (await page.locator('#cxPanelCodex .cx-result-actions button:has-text("복사")').count()) === 1 && (await page.locator('#cxPanelGemini .cx-result-actions button:has-text("복사")').count()) === 1);
    await page.screenshot({ path: path.join(ART, 'redesign-03-codex-gemini-1440.png') });

    console.log('\n[5-2] 더블픽(월납지원) · 주행거리 초과 패널티 안내 생성기');
    await page.click('[data-cc-view="doublepick"]');
    await page.waitForSelector('#doublepickView:not(.hidden)', { timeout: 5000 });
    await sleep(450);
    check('지휘소 메뉴로 더블픽 안내 화면이 열린다', await page.locator('#doublepickView').isVisible());
    check('더블픽 화면에도 상단 ← 뒤로 단추가 보인다', await page.locator('#navBackBtn').isVisible());
    check('더블픽 화면이 단계별 카드 4개로 구성된다', (await page.locator('#doublepickView .step-card').count()) === 4);
    const dpSumR = await page.locator('#dpSummary').innerText();
    check('기본 예시가 자동 계산된다(실질 월 평균 1,050,417원 · 1~9회차 면제 · 10회차 710,000원)', dpSumR.includes('1,050,417원') && dpSumR.includes('1~9회차 (9개월)') && dpSumR.includes('10회차 710,000원') && dpSumR.includes('11회차부터'));
    check('더블픽 미리보기 캔버스가 그려진다(1080px 이상, 비어 있지 않음)', await page.evaluate(() => {
      const c = document.getElementById('dpPreviewCanvas');
      if (!c || !c.width) return false;
      const d = c.getContext('2d').getImageData(0, 0, c.width, Math.min(40, c.height)).data;
      let nonZero = 0; for (let i = 0; i < d.length; i += 4) if (d[i] || d[i + 1] || d[i + 2]) nonZero++;
      return c.width >= 1080 && nonZero > 0;
    }));
    await page.locator('#dpExtra').fill('210000');
    await sleep(250);
    const dpSumR2 = await page.locator('#dpSummary').innerText();
    check('추가 지원금을 바꾸면 총 월납지원금·면제 회차가 즉시 바뀐다(1,700만 → 10회차 부분 50만)', dpSumR2.includes('17,000,000원') && dpSumR2.includes('10회차 500,000원') && dpSumR2.includes('11회차부터'));
    await page.locator('[data-dp-tone="hyundai"]').click();
    await sleep(200);
    check('브랜드 톤을 현대 네이비+블루로 바꿀 수 있다', await page.locator('[data-dp-tone="hyundai"]').evaluate((el) => el.classList.contains('active')) && await page.evaluate(() => dpState.tone === 'hyundai'));
    await page.locator('#dpDistancePresets [data-dp-dist="d15"]').click();
    await sleep(250);
    check('약정거리 프리셋을 누르면 비교행이 추가되고 비교표가 보인다', (await page.locator('#dpDistanceList .dp-dist-row').count()) === 1 && (await page.locator('#dpCompareWrap').isVisible()));
    await page.locator('#dpDistanceList .dp-dist-row .item-amount').fill('1830000');
    await sleep(250);
    check('약정거리별 비교표가 기본 약정 + 추가 약정을 다시 계산한다', (await page.locator('#dpCompareTable').innerText()).includes('연 15,000km') && (await page.locator('#dpCompareTable').innerText()).includes('1,121,667원'));
    // 명함(이 PC 브라우저에만 저장)의 전화번호가 하단 바·멘트에 붙는다
    await page.evaluate(() => { localStorage.setItem('laratalk.card.v1', JSON.stringify({ phone: '010-1111-2222', email: '' })); dpRefresh(); mlRefresh(); });
    await sleep(200);
    const dpMsgR = await page.locator('#dpMsgPreview').innerText();
    check('더블픽 카톡 멘트에 수치·약정거리 비교·명함 전화번호가 들어간다', dpMsgR.includes('총 월납지원금: 17,000,000원') && dpMsgR.includes('약정거리별 비교') && dpMsgR.includes('010-1111-2222'));
    check('더블픽 카톡 멘트에 마크다운 별표(**)가 없다', !dpMsgR.includes('**'));
    const [dpDl] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }).catch(() => null), page.locator('#doublepickView button:has-text("이미지 저장 (PNG)")').click()]);
    check('더블픽 안내 이미지를 PNG 파일로 저장한다', !!dpDl && /더블픽_안내\.png$/.test(dpDl.suggestedFilename()), dpDl && dpDl.suggestedFilename());
    check('공유하기 단추가 있다', (await page.locator('#doublepickView button:has-text("공유하기")').count()) === 1);
    await page.screenshot({ path: path.join(ART, 'redesign-05-doublepick-1440.png') });

    await page.click('[data-cc-view="mileage"]');
    await page.waitForSelector('#mileageView:not(.hidden)', { timeout: 5000 });
    await sleep(450);
    check('지휘소 메뉴로 주행거리 패널티 화면이 열린다', await page.locator('#mileageView').isVisible());
    const mlBanR = await page.locator('#mlBanner').innerText();
    check('3년 82,000km → 연평균 25,000km 초과로 반납(가격보장) 불가 경고', mlBanR.includes('반납(가격보장) 불가') && mlBanR.includes('27,333km'), mlBanR);
    const mlSumR = await page.locator('#mlSummary').innerText();
    check('초과 22,000km · 감가율 10% · 감가금액 2,500,000원이 계산된다', mlSumR.includes('22,000km') && mlSumR.includes('10%') && mlSumR.includes('2,500,000원'));
    await page.locator('#mlYears').selectOption('5');
    await sleep(250);
    check('계약기간 5년 → 기준 주행거리 100,000km 자동 계산', (await page.locator('#mlSummary').innerText()).includes('100,000km'));
    await page.locator('#mlPresets .preset-chip', { hasText: '연 3만km' }).click();
    await sleep(250);
    check('빠른 예상 주행거리 프리셋(5년 × 3만 = 150,000km)', (await page.locator('#mlExpected').inputValue()) === '150000');
    await page.locator('#mlYears').selectOption('3');
    await page.locator('#mlExpected').fill('50000');
    await sleep(250);
    check('기준 이내로 바꾸면 초과 감가 없음 안내로 바뀐다', (await page.locator('#mlBanner').innerText()).includes('초과 감가 없음'));
    await page.locator('#mlExpected').fill('82000');
    await sleep(250);
    check('주행거리 미리보기 캔버스(구간별 표·TIP·하단 바)가 그려진다', await page.evaluate(() => {
      const c = document.getElementById('mlPreviewCanvas');
      if (!c || !c.width) return false;
      const d = c.getContext('2d').getImageData(0, 0, c.width, Math.min(60, c.height)).data;
      let nonZero = 0; for (let i = 0; i < d.length; i += 4) if (d[i] || d[i + 1] || d[i + 2]) nonZero++;
      return c.width >= 1080 && c.height > 800 && nonZero > 0;
    }));
    const mlMsgR = await page.locator('#mlMsgPreview').innerText();
    check('주행거리 카톡 멘트에 수치·경고·명함 전화번호가 들어가고 별표(**)가 없다', !mlMsgR.includes('**') && mlMsgR.includes('예상 총 주행거리: 82,000km') && mlMsgR.includes('감가율: 10%') && mlMsgR.includes('반납(가격보장)이 불가합니다') && mlMsgR.includes('010-1111-2222'));
    const [mlDl] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }).catch(() => null), page.locator('#mileageView button:has-text("이미지 저장 (PNG)")').click()]);
    check('주행거리 안내 이미지를 PNG 파일로 저장한다', !!mlDl && /주행거리_초과_안내\.png$/.test(mlDl.suggestedFilename()), mlDl && mlDl.suggestedFilename());
    await page.screenshot({ path: path.join(ART, 'redesign-06-mileage-1440.png') });
    // 브라우저 뒤로가기 — 홈 기준점 위에 올린 뒤 뒤로
    await page.evaluate("setView('home', {replaceHistory:true})"); await sleep(200);
    await page.evaluate("history.replaceState({ raratalkEstimate: true, view: 'home', depth: 0 }, '')");
    await page.evaluate("setView('doublepick')"); await sleep(250);
    await page.goBack(); await sleep(350);
    check('브라우저 뒤로 → 지휘소 홈', await page.locator('#commandView').isVisible());

    console.log('\n[6] PC / 태블릿 / 모바일 — 가로 넘침 없음 · 콘솔 오류 0');
    for (const [w, h, label] of [[1440, 900, 'PC'], [1024, 768, '태블릿'], [390, 844, '모바일']]) {
      await page.setViewportSize({ width: w, height: h });
      for (const v of ['home', 'single', 'compare', 'codex', 'doublepick', 'mileage']) {
        await page.evaluate((view) => { try { window.setView(view); } catch {} }, v);
        await sleep(300);
        const ov = await page.evaluate(() => ({
          sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
          body: document.body.scrollWidth, vis: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
        }));
        check(`${label} ${w}px · ${v}: 가로 넘침 없음`, ov.sw <= ov.cw + 1, JSON.stringify(ov));
        if(v==='home') check(`${label} 달력 7열 유지`,await page.locator('.cc-cal-month').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length===7 && el.scrollWidth<=el.clientWidth+1));
        await page.screenshot({ path: path.join(ART, `redesign-${label}-${w}-${v}.png`) });
      }
    }
    console.log('\n[7] 모바일 390px 새 창 — 첫 화면부터 실제 클릭·편집·뒤로가기');
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    mobile.on('console', (m) => {
      if (m.type() !== 'error') return;
      const url = (m.location && m.location().url) || '';
      if (/cdn\.jsdelivr\.net/i.test(url)) return;
      errors.push('[mobile] ' + m.text() + (url ? ' (' + url + ')' : ''));
    });
    mobile.on('pageerror', (e) => errors.push('[mobile] pageerror: ' + e.message));
    await mobile.goto(app.base + '/', { waitUntil: 'domcontentloaded' });
    await mobile.waitForSelector('#commandView:not(.hidden)', { timeout: 8000 });
    await sleep(700);
    check('모바일 첫 화면: 지휘소 홈', await mobile.locator('#commandView').isVisible());
    check('모바일 첫 화면: 비서 채팅은 기본 접힘', await mobile.locator('#chatView').isHidden());
    let mov = await mobile.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    check('모바일 390px · home: 가로 넘침 없음', mov.sw <= mov.cw + 1, JSON.stringify(mov));
    await mobile.locator('#commandView .cc-team-sales .cc-button', { hasText: '단일 안내 만들기' }).click();
    await mobile.waitForSelector('#singleView:not(.hidden)', { timeout: 5000 });
    await sleep(350);
    check('모바일에서 단일 안내가 보인다', await mobile.locator('#singleView').isVisible());
    check('모바일에서도 ← 뒤로 단추가 보인다', await mobile.locator('#navBackBtn').isVisible());
    await mobile.locator('#benefitPresets [data-benefit-preset="displayBase"]').scrollIntoViewIfNeeded();
    await mobile.locator('#benefitPresets [data-benefit-preset="displayBase"]').click();
    await sleep(250);
    check('모바일에서도 혜택 프리셋을 누르면 행이 추가된다', (await mobile.locator('#benefitList .item-row').count()) >= 1);
    mov = await mobile.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    check('모바일 390px · single 편집 후에도 가로 넘침 없음', mov.sw <= mov.cw + 1, JSON.stringify(mov));
    await mobile.screenshot({ path: path.join(ART, 'redesign-04-mobile-single-390.png') });
    await mobile.click('#navBackBtn'); await sleep(350);
    check('모바일 상단 ← 뒤로 → 지휘소 홈', await mobile.locator('#commandView').isVisible());
    await mobile.locator('#commandView .cc-team-sales .cc-button', { hasText: '차종 비교' }).click();
    await mobile.waitForSelector('#compareView:not(.hidden)', { timeout: 5000 }); await sleep(300);
    mov = await mobile.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    check('모바일 390px · compare: 가로 넘침 없음', mov.sw <= mov.cw + 1, JSON.stringify(mov));
    await mobile.goBack(); await sleep(350);
    check('모바일 브라우저 뒤로 → 홈', await mobile.locator('#commandView').isVisible());
    // 모바일에서도 홈 카드의 빠른 실행으로 더블픽·주행거리 패널티 열기
    await mobile.locator('#commandView .cc-team-sales .cc-button', { hasText: '더블픽 안내' }).click();
    await mobile.waitForSelector('#doublepickView:not(.hidden)', { timeout: 5000 }); await sleep(350);
    check('모바일에서 더블픽 안내가 열린다', await mobile.locator('#doublepickView').isVisible());
    mov = await mobile.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    check('모바일 390px · doublepick: 가로 넘침 없음', mov.sw <= mov.cw + 1, JSON.stringify(mov));
    await mobile.screenshot({ path: path.join(ART, 'redesign-07-mobile-doublepick-390.png') });
    await mobile.click('#navBackBtn'); await sleep(350);
    check('모바일 더블픽 뒤로 → 홈', await mobile.locator('#commandView').isVisible());
    await mobile.locator('#commandView .cc-team-sales .cc-button', { hasText: '주행거리 패널티' }).click();
    await mobile.waitForSelector('#mileageView:not(.hidden)', { timeout: 5000 }); await sleep(350);
    check('모바일에서 주행거리 패널티가 열린다', await mobile.locator('#mileageView').isVisible());
    mov = await mobile.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    check('모바일 390px · mileage: 가로 넘침 없음', mov.sw <= mov.cw + 1, JSON.stringify(mov));
    await mobile.screenshot({ path: path.join(ART, 'redesign-08-mobile-mileage-390.png') });
    await mobile.click('#navBackBtn'); await sleep(300);
    await mobile.close();
    check('콘솔·페이지 오류 0건', errors.length === 0, errors.slice(0, 5).join(' || '));
  } finally {
    await browser.close().catch(() => {});
    try { await fetch(app.base + '/api/local/shutdown', { method: 'POST', headers: { 'x-laratalk': '1' } }); } catch {}
    await sleep(250);
    try { app.child.kill('SIGKILL'); } catch {}
    await mock.close().catch(() => {});
    fs.rmSync(home, { recursive: true, force: true });
  }
  console.log(`\n결과: ${pass}개 통과, ${fail}개 실패`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('검증 실패:', e); process.exit(1); });
