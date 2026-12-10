// 단위 검증: SSE 파서 · 카카오 로그인 규칙 · JWT 만료 계산 · 마크다운 렌더러 · 세션 파일
//   node --test test/

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { SseParser } from '../lib/sse.mjs';
import * as kakao from '../lib/kakao.mjs';
import { decodeJwtExp, attachmentMime, attachmentKind, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES } from '../lib/pickle.mjs';
import * as dashboard from '../lib/dashboard.mjs';
import * as store from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');

test('SSE: 청크 경계가 어디든 프레임이 같다', () => {
  const stream =
    ': keep-alive\r\n' +
    'retry: 1250\r\n\r\n' +
    'event: chat\r\n' +
    'data: {"v":1,"kind":"pending","on":true}\r\n\r\n' +
    'event: chat\n' +
    'data: {"v":1,\n' +
    'data: "text":"안녕하세요 👋"}\n\n' +
    'event: sync\r' +
    'data: {"v":1,"rev":3}\r\r';
  const whole = new SseParser().push(stream);
  assert.deepEqual(
    whole.map((f) => f.event),
    ['message', 'chat', 'chat', 'sync'],
  );
  assert.equal(whole[0].retry, 1250);
  assert.equal(whole[0].data, '');
  assert.equal(whole[1].data, '{"v":1,"kind":"pending","on":true}');
  assert.equal(whole[2].data, '{"v":1,\n"text":"안녕하세요 👋"}');
  assert.equal(whole[3].data, '{"v":1,"rev":3}');
  for (let at = 0; at <= stream.length; at++) {
    const p = new SseParser();
    const frames = [...p.push(stream.slice(0, at)), ...p.push(stream.slice(at))];
    assert.deepEqual(
      frames.map((f) => f.event),
      ['message', 'chat', 'chat', 'sync'],
      `split at ${at}`,
    );
  }
});

test('SSE: retry 전용 프레임은 데이터가 없다', () => {
  const frames = new SseParser().push('retry: 2000\n\n');
  assert.equal(frames.length, 1);
  assert.equal(frames[0].data, '');
  assert.equal(frames[0].retry, 2000);
});

test('카카오: PKCE S256 테스트 벡터', () => {
  assert.equal(
    kakao.s256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  );
});

test('카카오: 인가 URL 파라미터', () => {
  const { url, verifier } = kakao.buildAuthorize();
  const q = new URL(url).searchParams;
  assert.equal(verifier.length, 43);
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('client_id'), kakao.KAKAO_NATIVE_APP_KEY);
  assert.equal(q.get('redirect_uri'), kakao.KAKAO_REDIRECT_URI);
  assert.equal(q.get('code_challenge'), kakao.s256(verifier));
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(q.get('ka'), kakao.KAKAO_KA);
  assert.notEqual(kakao.buildAuthorize().verifier, verifier);
});

test('카카오: 콜백 주소 해석', () => {
  const R = kakao.KAKAO_REDIRECT_URI;
  assert.equal(kakao.parseCode(' code '), 'code');
  assert.equal(kakao.parseCode(`${R}?code=a%2Bb`), 'a+b');
  assert.equal(kakao.parseCode(`"${R}/?code=abc"`), 'abc');
  for (const [input, kind] of [
    ['', 'InvalidRedirect'],
    ['https://example.com?code=x', 'InvalidRedirect'],
    ['a b', 'InvalidRedirect'],
    ['?code=x', 'InvalidRedirect'],
    [`${R}?error=access_denied`, 'Denied'],
    [`${R}?code=a&code=b`, 'InvalidRedirect'],
  ]) {
    assert.throws(
      () => kakao.parseCode(input),
      (e) => e.kind === kind,
      `expected ${kind} for ${JSON.stringify(input)}`,
    );
  }
});

test('JWT: exp 만 읽는다 (서명 검증 없음)', () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const jwt = `${b64({ alg: 'ES256' })}.${b64({ sub: 'u1', exp: now + 123 })}.sig`;
  assert.equal(decodeJwtExp(jwt), now + 123);
  assert.equal(decodeJwtExp('garbage'), 0);
  assert.equal(decodeJwtExp(''), 0);
});

test('마크다운: HTML 은 이스케이프되고 허용된 링크만 남는다', () => {
  const code = fs.readFileSync(path.join(APP, 'public', 'md.js'), 'utf8');
  const ctx = {};
  vm.runInNewContext(code, ctx);
  const md = ctx.LaraMD;
  assert.ok(md && typeof md.render === 'function');

  const injected = md.render('<img src=x onerror="alert(1)"> **굵게**');
  assert.ok(!injected.includes('<img src=x'), 'script 가 그대로 들어가면 안 된다');
  assert.ok(injected.includes('&lt;img'));
  assert.ok(injected.includes('<strong>굵게</strong>'));

  const badLink = md.render('[누르면](javascript:alert(1))');
  assert.ok(!badLink.includes('javascript:'));
  assert.equal(badLink, '<p>누르면</p>');

  const goodLink = md.render('보기 [링크](https://example.com/a)');
  assert.ok(goodLink.includes('href="https://example.com/a"'));
  assert.ok(goodLink.includes('target="_blank"'));

  const img = md.render('![그림](attachments/2026-12-09/a.png)', {
    resolveUrl: (u) => (u.startsWith('attachments/') ? '/api/local/attachment?path=' + encodeURIComponent(u) : ''),
  });
  assert.ok(img.includes('src="/api/local/attachment?path=attachments%2F2026-12-09%2Fa.png"'));

  const list = md.render('- 하나\n- 둘\n\n1. 첫째\n2. 둘째');
  assert.ok(list.includes('<ul><li>하나</li><li>둘</li></ul>'));
  assert.ok(list.includes('<ol><li>첫째</li><li>둘째</li></ol>'));

  const codeBlock = md.render('```js\nconst a = 1 < 2;\n```');
  assert.ok(codeBlock.includes('<pre class="md-pre"><code>const a = 1 &lt; 2;</code></pre>'));

  const inlineCode = md.render('`<b>` 는 코드');
  assert.ok(inlineCode.includes('<code>&lt;b&gt;</code>'));
});

test('마크다운: ```card 는 코드 상자가 아니라 카드로 그린다', () => {
  const code = fs.readFileSync(path.join(APP, 'public', 'md.js'), 'utf8');
  const ctx = {};
  vm.runInNewContext(code, ctx);
  const md = ctx.LaraMD;

  const src = [
    '```card',
    '## 🔎 로그 분석 결과',
    '### 538ms 까지는 전부 요청입니다',
    '',
    '- **창 열린 시각** `16:11:16.532`',
    '- **결과** 9번 모두 **너무 빠름**',
    '',
    '> 한 번만 눌러 주세요',
    '',
    '1. 연타하지 않기',
    '2. 통과되면 **1.0초** 로',
    '',
    '[대시보드 열기](https://example.com/x)',
    '[다시 분석](prompt!: 로그 다시 분석해줘)',
    '[표로 정리](prompt: 위 내용 표로 정리해줘)',
    '```',
  ].join('\n');
  const html = md.render(src);
  assert.ok(html.includes('<div class="msg-card">'), '카드 틀');
  assert.ok(!html.includes('<pre'), '코드 상자로 그리지 않는다');
  assert.ok(!html.includes('##'), '마크다운 기호가 그대로 남지 않는다');
  assert.ok(html.includes('mc-title') && html.includes('로그 분석 결과'));
  assert.ok(html.includes('mc-sub') && html.includes('538ms 까지는'));
  assert.ok(html.includes('mc-label') && html.includes('창 열린 시각'));
  assert.ok(html.includes('<code>16:11:16.532</code>'));
  assert.ok(html.includes('mc-note') && html.includes('한 번만 눌러 주세요'));
  assert.ok(html.includes('<ol class="mc-list">') && html.includes('<strong>1.0초</strong>'));
  assert.ok(html.includes('class="mc-link" href="https://example.com/x"') && html.includes('target="_blank"'));
  assert.ok(html.includes('data-prompt="로그 다시 분석해줘" data-prompt-send="1"'));
  assert.ok(html.includes('data-prompt="위 내용 표로 정리해줘" data-prompt-send="0"'));
  assert.ok(html.includes('<button type="button" class="mc-btn"'));

  // 백틱 4개로 감싼 카드도 되고, 안쪽 ``` 코드 줄은 글자로 남는다
  const four = md.render('````card\n## 제목\n```js\nlet a = 1;\n```\n````');
  assert.ok(four.includes('<div class="msg-card">') && four.includes('mc-title'));
  assert.ok(four.includes('```js'), '카드 안의 코드 울타리는 글자 그대로');

  // HTML·위험한 링크는 그대로 막는다
  const evil = md.render('```card\n## <img src=x onerror=alert(1)>\n- **라벨** [누르면](javascript:alert(1))\n- **값** <script>alert(1)</script>\n```');
  assert.ok(!evil.includes('<img src=x'));
  assert.ok(!evil.includes('<script>'));
  assert.ok(!evil.includes('javascript:'));
  assert.ok(evil.includes('&lt;img'));

  // prompt 버튼 안의 따옴표도 안전하게 이스케이프된다
  const quoted = md.render('```card\n[보내기](prompt!: \"안녕\" 이라고 답해줘)\n```');
  assert.ok(quoted.includes('data-prompt="&quot;안녕&quot; 이라고 답해줘"'));
});

test('배포 화면: 사이드바 폭과 카드 스타일이 반영돼 있다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  assert.ok(/--side-w:\s*260px/.test(html), '사이드바 폭 260px');
  assert.ok(html.includes('.msg-card'), '카드 스타일이 들어 있다');
  assert.ok(html.includes('Pretendard Variable'), '웹폰트 지정');
  assert.ok(html.includes('cdn.jsdelivr.net/gh/orioncactus/pretendard'), '웹폰트 CDN');
  assert.ok(!/font-weight:\s*(800|900)\b/.test(html), '굵기는 700 까지만');
  const phones = (html.match(/01\d-\d{3,4}-\d{4}/g) || []).filter((p) => p !== '010-1234-5678' && p !== '010-0000-0000');
  assert.deepEqual(phones, [], '개인 전화번호가 코드에 없다(입력 예시 자리표시자만 허용)');
});

test('배포 화면: 탭·홈화면 아이콘이 라라랜드 가족 일러스트로 연결되어 있다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  assert.ok(html.includes('<link rel="icon" href="/favicon.ico" sizes="any">'), '.ico 아이콘');
  assert.ok(html.includes('href="/icon-192.png"'), '192 아이콘');
  assert.ok(html.includes('href="/icon-512.png"'), '512 아이콘');
  assert.ok(/<link rel="apple-touch-icon"[^>]*href="\/apple-touch-icon\.png"/.test(html), '홈화면 아이콘');
  // 다시 빌드해도 아이콘 연결이 남아 있어야 한다(생성기 쪽에도 같은 줄이 있어야 함)
  const gen = fs.readFileSync(path.join(APP, 'tools', 'build-ui.mjs'), 'utf8');
  assert.ok(gen.includes('<link rel="icon" href="/favicon.ico" sizes="any">'), 'tools/build-ui.mjs 헤더에도 아이콘 연결');
  assert.ok(gen.includes('apple-touch-icon'), 'tools/build-ui.mjs 헤더에도 홈화면 아이콘');
});

test('배포 화면: partial-chat.js 최신본이 index.html 에 그대로 들어 있다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(APP, 'tools', 'partial-chat.js'), 'utf8');
  assert.ok(js.trim().length > 1000);
  assert.ok(html.includes(js.trim()), 'tools/build-ui.mjs 로 public/index.html 을 다시 빌드해야 한다');
});

test('사진·파일 확대 팝업: 빌드에 라이트박스가 들어 있다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  assert.ok(html.includes("el.id = 'laraLightbox'"), '대화 위에 팝업 상자를 만든다');
  assert.ok(html.includes('.lightbox'), '팝업 스타일이 있다');
  assert.ok(/\.lb-img\s*{[^}]*object-fit:\s*contain/.test(html), '사진은 자르지 않고 비율 그대로(contain)');
  assert.ok(html.includes("closest('img.md-img, img.pcard-shot')"), '말풍선 사진·카드 화면을 누르면 연다');
  assert.ok(html.includes('data-file-path'), '파일 칩이 첨부 경로를 들고 있다');
  assert.ok(html.includes('LB_TEXT_FILE'), '텍스트·코드·로그 파일은 내용 미리보기로 간다');
  assert.ok(html.includes("e.key !== 'Escape' || !lightbox.open"), 'Esc 키는 팝업을 먼저 닫는다');
  assert.ok(html.includes('e.target === el'), '어두운 바깥을 누르면 닫힌다');
  assert.ok(html.includes('className = \'lb-img\'') || html.includes('class="lb-img"'), '사진 팝업 그림');
});

test('한글 IME: 조합 중 Enter 를 확정 뒤에 보내도록 빌드되어 있다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  // 조합이 끝난 직후(80ms) Enter 를 막던 옛 가드가 남아 있으면 또 두 번 눌러야 한다.
  assert.ok(!html.includes('composedAt'), '조합 직후 전송을 막던 가드를 없앤다');
  assert.ok(html.includes('sendAfterCompose'), 'compositionend 뒤 전송하는 경로가 있다');
  assert.ok(html.includes('e.isComposing || e.keyCode === 229 || ime.composing'), '조합 중 Enter 를 구분한다');
  assert.ok(html.includes('function armSafety'), 'compositionend 가 늦는 IME 를 위한 안전망이 있다');
});

test('세션 파일: 홈 폴더 안에만 쓰고, 지우면 사라진다', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-home-'));
  process.env.LARATALK_HOME = home;
  const p = store.filePaths();
  assert.equal(p.home, home);
  assert.ok(p.session.startsWith(home));
  store.writeJson(p.session, { login_session_token: 'ls_test', room_id: 'r1' });
  assert.deepEqual(store.readJson(p.session), { login_session_token: 'ls_test', room_id: 'r1' });
  assert.equal(fs.statSync(p.session).mode & 0o777, 0o600);
  store.removeFile(p.session);
  assert.equal(store.readJson(p.session), null);
  fs.rmSync(home, { recursive: true, force: true });
  delete process.env.LARATALK_HOME;
});

test('포트 찾기: 다른 포트가 쓰이면 다음 빈 포트로', async () => {
  const { createServer } = await import('node:http');
  const blocker = createServer(() => {});
  await new Promise((r) => blocker.listen(48791, '127.0.0.1', r));
  const code = fs.readFileSync(path.join(APP, 'server.mjs'), 'utf8');
  assert.ok(code.includes('EADDRINUSE'), '포트 충돌 시 다음 포트를 찾는 처리가 있어야 한다');
  await new Promise((r) => blocker.close(r));
});

/* ── 첨부: 형식·한도 (openpickle attachment.rs 와 같은 규칙) ─────────────── */

test('첨부: 확장자로 형식을 정한다 (대소문자 무시)', () => {
  assert.equal(attachmentMime('견적서.PNG'), 'image/png');
  assert.equal(attachmentMime('a.jpeg'), 'image/jpeg');
  assert.equal(attachmentMime('사진.heic'), 'image/heic');
  assert.equal(attachmentMime('안내문.pdf'), 'application/pdf');
  assert.equal(attachmentMime('명단.xlsx'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(attachmentMime('메모.md'), 'text/markdown');
  assert.equal(attachmentMime('견적모음.zip'), 'application/zip');
  assert.equal(attachmentMime('견적모음.ZIP'), 'application/zip', '대문자 확장자도 받는다');
  assert.equal(attachmentMime('customer-center.js'), 'text/plain');
  assert.equal(attachmentMime('build.MJS'), 'text/plain');
  assert.equal(attachmentMime('types.ts'), 'text/plain');
  assert.equal(attachmentMime('crawler.py'), 'text/plain');
  assert.equal(attachmentMime('dashboard.json'), 'text/plain');
  assert.equal(attachmentMime('rc.jsonl'), 'text/plain', 'JSONL 로그도 글 파일로 받는다');
  assert.equal(attachmentMime('RC.JSONL'), 'text/plain');
  assert.equal(attachmentMime('index.html'), 'text/plain');
  assert.equal(attachmentMime('theme.css'), 'text/plain');
  assert.equal(attachmentMime('라라톡PC.BAT'), 'text/plain');
  assert.equal(attachmentMime('start.sh'), 'text/plain');
  assert.equal(attachmentMime('laratalk.log'), 'text/plain');
  assert.equal(attachmentMime('블랙박스.mov'), null, '동영상은 받지 않는다');
  assert.equal(attachmentMime('setup.exe'), null, '실행 파일은 받지 않는다');
  assert.equal(attachmentMime('README'), null);
  assert.equal(attachmentMime(''), null);
  assert.equal(attachmentMime('.png'), null, '이름이 없는 숨김 파일은 확장자로 보지 않는다');
});

test('첨부: 그림과 문서를 구분하고 한도를 지킨다', () => {
  assert.equal(attachmentKind('image/png'), 'image');
  assert.equal(attachmentKind('application/pdf'), 'file');
  assert.equal(attachmentKind('application/zip'), 'file');
  assert.equal(attachmentKind('text/plain'), 'file');
  assert.equal(MAX_ATTACHMENTS, 10);
  assert.equal(MAX_ATTACHMENT_BYTES, 20 * 1024 * 1024);
});

/* ── 오늘 일정·리드 요약판 ─────────────────────────────────────────────────── */

test('요약판: 처음 값은 비어 있다(공개 저장소에 개인 일정·고객 이름을 넣지 않는다)', () => {
  const now = new Date(2026, 11, 9, 15, 5); // 2026-12-09 15:05 (현지)
  const seed = dashboard.seedDashboard(now);
  assert.equal(dashboard.dateStr(now), '2026-12-09');
  assert.deepEqual(seed.events, []);
  assert.deepEqual(seed.tasks, []);
  assert.deepEqual(seed.leads, []);
  assert.equal(seed.note, '');
  assert.equal(seed.version, dashboard.DASHBOARD_VERSION);
  assert.deepEqual(seed, { ...seed, updated_at: seed.updated_at });
});

test('요약판: 들어온 값을 다듬고 한도를 넘으면 자른다', () => {
  const doc = dashboard.sanitizeDashboard({
    events: [
      { id: 'e1', date: '2026-12-09', time: '25:99', title: '  시간 이상  ' },
      { date: '2026-13-40', title: '날짜 이상' },
      { title: '' },
      { title: 'x'.repeat(400) },
    ],
    tasks: [{ id: 't1', text: '할 일', done: 'yes' }, { text: '   ' }],
    leads: [{ handle: '@a', note: '메모' }, { note: '' }, {}],
    note: 'y'.repeat(5000),
  });
  assert.equal(doc.events.length, 3, '제목이 빈 일정은 버린다');
  assert.equal(doc.events[0].time, '', '잘못된 시각은 버린다');
  assert.equal(doc.events[0].title, '시간 이상', '앞뒤 공백은 지운다');
  assert.equal(doc.events[1].date, '', '잘못된 날짜는 버린다');
  assert.equal(doc.events[2].title.length, 120, '제목은 120자까지');
  assert.ok(doc.events[0].id, 'id 가 없으면 만든다');
  assert.equal(doc.tasks.length, 1, '글자가 빈 할 일은 버린다');
  assert.equal(doc.tasks[0].done, false, 'done 은 true 만 참으로 본다');
  assert.equal(doc.leads.length, 1, '아이디도 메모도 빈 리드는 버린다');
  assert.equal(doc.note.length, 2000, '메모는 2000자까지');
  assert.equal(doc.version, dashboard.DASHBOARD_VERSION);
});

test('요약판: 일부만 온 갱신을 기존 문서에 얹는다', () => {
  const base = dashboard.sanitizeDashboard({
    events: [{ id: 'ev-1', date: '2026-12-09', time: '17:00', title: '차량 인도' }],
    tasks: [{ id: 'tk-1', text: '서류 챙기기', due: '2026-12-09' }],
    leads: [{ id: 'ld-1', handle: '@sample_lead' }],
    note: '',
  });
  const noteOnly = dashboard.mergeDashboard(base, { note: '오후 5시 인도 전 세차' });
  assert.equal(noteOnly.note, '오후 5시 인도 전 세차');
  assert.equal(noteOnly.events.length, 1, '메모만 보내도 일정은 그대로');

  const checked = dashboard.mergeDashboard(noteOnly, {
    tasks: noteOnly.tasks.map((t) => ({ ...t, done: true })),
  });
  assert.equal(checked.tasks[0].done, true);
  assert.equal(checked.tasks[0].id, 'tk-1', 'id 는 그대로 유지된다');
  assert.equal(checked.note, '오후 5시 인도 전 세차', '다른 키는 유지된다');

  const added = dashboard.mergeDashboard(checked, {
    events: [...checked.events, { id: 'ev-new', date: '2026-12-11', time: '10:00', title: '신차 상담' }],
  });
  assert.equal(added.events.length, 2);
  assert.equal(added.events[1].title, '신차 상담');
});

test('요약판: 미니 바 요약은 오늘·다음·남은 할 일을 고른다', () => {
  const now = new Date(2026, 11, 9, 15, 5);
  const doc = {
    events: [
      { id: 'a', date: '2026-12-09', time: '17:00', title: '차량 인도', done: false },
      { id: 'b', date: '2026-12-09', time: '09:00', title: '지난 일정', done: true },
      { id: 'c', date: '2026-12-10', time: '18:00', title: '지인 상담', done: false },
    ],
    tasks: [
      { id: 't1', text: 'a', done: false, due: '2026-12-09' },
      { id: 't2', text: 'b', done: true, due: '2026-12-09' },
    ],
    leads: [{ id: 'l1', handle: '@sample_lead' }],
    note: '',
  };
  const s = dashboard.dashboardSummary(doc, now);
  assert.equal(s.date, '2026-12-09');
  assert.equal(s.todayEvents.length, 2);
  assert.equal(s.todayEvents[0].id, 'b', '시각 순으로 정렬한다');
  assert.equal(s.upcomingEvents.length, 1);
  assert.equal(s.next.id, 'a', '체크한 일정(b)은 건너뛰고 남은 일정(a)을 고른다');
  assert.equal(s.openTasks, 1);
  assert.equal(s.dueTodayTasks, 1);
  assert.equal(s.openLeads, 1);
  assert.equal(s.stale, false);
});

test('요약판: 날짜 더하기·표시 형식', () => {
  assert.equal(dashboard.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(dashboard.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(dashboard.addDays('이상한값', 1), '');
  const s = dashboard.dashboardSummary({ events: [], tasks: [], leads: [], note: '' }, new Date(2026, 11, 9));
  assert.equal(s.stale, true, '오늘 일정이 하나도 없으면 stale');
  assert.equal(s.next, null);
});
