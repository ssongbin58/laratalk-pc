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
import * as workArchive from '../lib/work-archive.mjs';
import * as store from '../lib/store.mjs';
import * as codex from '../lib/codex.mjs';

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

/* ── 라라가 적은 파일 경로 → 화면 주소 (public/lara-paths.js) ─────────────────
   라라는 downloads/ · work/ · browser/ · sheets/ 에도 그림을 만든다. 피클이 메시지에 적어 주는
   inline_images·inline_files(적힌 경로 → 저장된 attachments/ 경로)를 거쳐 띄우고,
   폴더 밖(..) · 절대경로 · http: 같은 스킴은 언제나 막는다. */
function loadLaraPaths() {
  const code = fs.readFileSync(path.join(APP, 'public', 'lara-paths.js'), 'utf8');
  const ctx = {};
  vm.runInNewContext(code, ctx);
  assert.ok(ctx.LaraPaths && typeof ctx.LaraPaths.safePath === 'function', 'LaraPaths 를 내보내야 한다');
  return ctx.LaraPaths;
}

test('파일 경로: 워크스페이스 폴더의 그림·파일을 중계 주소로 바꾼다', () => {
  const P = loadLaraPaths();
  const url = (p) => '/api/local/attachment?path=' + encodeURIComponent(p);

  assert.equal(P.url('attachments/2026-12-10/a.png'), url('attachments/2026-12-10/a.png'));
  assert.equal(P.url('downloads/lao-baby-tiger-2026-12-10.png'), url('downloads/lao-baby-tiger-2026-12-10.png'));
  assert.equal(P.url('work/laratalk-pc/shot.png'), url('work/laratalk-pc/shot.png'));
  assert.equal(P.url('browser/2026-12-10/화면.png'), url('browser/2026-12-10/화면.png'));
  assert.equal(P.url('sheets/견적표.csv'), url('sheets/견적표.csv'));
  assert.equal(P.url('./downloads/a.png'), url('downloads/a.png'), '앞의 ./ 는 떼고 본다');
  assert.equal(P.url(' downloads/a.png '), url('downloads/a.png'), '앞뒤 공백은 경로가 아니다');
});

test('파일 경로: 폴더 밖·절대경로·스킴·허용 밖 폴더는 막는다', () => {
  const P = loadLaraPaths();
  for (const bad of [
    '',
    '   ',
    '../secret.png',
    'downloads/../../etc/passwd',
    'downloads/../secret.png',
    '/etc/passwd',
    '/downloads/a.png',
    'C:\\Windows\\win.ini',
    'c:/windows/win.ini',
    'downloads\\a.png',
    'http://evil.test/a.png',
    'https://evil.test/a.png',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'memory/SOUL.md',
    'handoffs/x/plan.md',
    'server.mjs',
    'downloads//a.png',
    'downloads/./a.png',
    'downloads/a.png\u0000.txt',
    'downloads/' + 'a'.repeat(500),
  ]) {
    assert.equal(P.safePath(bad), '', `막아야 한다: ${JSON.stringify(bad)}`);
    assert.equal(P.url(bad), '', `주소를 만들면 안 된다: ${JSON.stringify(bad)}`);
  }
});

test('파일 경로: 피클이 알려 준 inline 표를 먼저 본다', () => {
  const P = loadLaraPaths();
  const m = {
    text: '![아기맹수 라오](downloads/lao-baby-tiger-2026-12-10.png)',
    inline_images: { 'downloads/lao-baby-tiger-2026-12-10.png': 'attachments/2026-12-10/lao-baby-tiger-8a1f.png' },
    inline_files: { 'downloads/견적서.pdf': 'attachments/2026-12-10/견적서-2c9d.pdf' },
  };
  const resolve = P.resolver(m);
  assert.equal(
    resolve('downloads/lao-baby-tiger-2026-12-10.png'),
    '/api/local/attachment?path=' + encodeURIComponent('attachments/2026-12-10/lao-baby-tiger-8a1f.png'),
    '저장된 attachments 경로로 바뀐다 (폰 앱·피클 데스크톱과 같은 길)',
  );
  assert.equal(
    resolve('downloads/' + encodeURIComponent('견적서') + '.pdf'),
    '/api/local/attachment?path=' + encodeURIComponent('attachments/2026-12-10/견적서-2c9d.pdf'),
    '본문에서 %XX 로 적힌 경로도 같은 파일로 본다',
  );
  assert.equal(
    resolve('attachment:attachments/2026-12-10/x.png'),
    '/api/local/attachment?path=' + encodeURIComponent('attachments/2026-12-10/x.png'),
    'attachment: 접두사도 받는다',
  );
  // 표에 있어도 저장된 경로가 수상하면 적힌 경로로 돌아가고, 그마저 위험하면 빈 값
  assert.equal(
    P.resolver({ inline_images: { 'downloads/a.png': 'http://evil.test/a.png' } })('downloads/a.png'),
    '/api/local/attachment?path=' + encodeURIComponent('downloads/a.png'),
  );
  assert.equal(P.resolver({})('../secret.png'), '');
  assert.equal(P.resolver(null)(''), '');
  // 표에 올라온 그림·문서 목록 (vm 안에서 만든 객체라 JSON 으로 견준다)
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(plain(P.inlineImages(m)), [{ alias: 'downloads/lao-baby-tiger-2026-12-10.png', path: 'attachments/2026-12-10/lao-baby-tiger-8a1f.png' }]);
  assert.deepEqual(plain(P.inlineDocs(m)), [{ alias: 'downloads/견적서.pdf', path: 'attachments/2026-12-10/견적서-2c9d.pdf' }]);
});

test('마크다운: downloads/ 그림도 말풍선에 그려진다', () => {
  const mdCode = fs.readFileSync(path.join(APP, 'public', 'md.js'), 'utf8');
  const mdCtx = {};
  vm.runInNewContext(mdCode, mdCtx);
  const P = loadLaraPaths();
  const m = { inline_images: { 'downloads/lao.png': 'attachments/2026-12-10/lao.png' } };

  const mapped = mdCtx.LaraMD.render('![라오](downloads/lao.png)', { resolveUrl: P.resolver(m) });
  assert.ok(
    mapped.includes('<img class="md-img" src="/api/local/attachment?path=attachments%2F2026-12-10%2Flao.png"'),
    'inline 표를 거친 주소',
  );

  const direct = mdCtx.LaraMD.render('![라오](downloads/lao.png)', { resolveUrl: P.resolver({}) });
  assert.ok(direct.includes('src="/api/local/attachment?path=downloads%2Flao.png"'), '표가 없어도 워크스페이스 경로로 중계');

  const blocked = mdCtx.LaraMD.render('![x](../../etc/passwd)', { resolveUrl: P.resolver({}) });
  assert.ok(!blocked.includes('/api/local/attachment'), '폴더 밖 경로는 주소를 만들지 않는다');
});

test('배포 화면: 경로 규칙 스크립트가 마크다운보다 먼저 실려 있다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  const rules = html.indexOf('<script src="lara-paths.js">');
  const md = html.indexOf('<script src="md.js">');
  assert.ok(rules > 0, 'public/index.html 에 lara-paths.js 가 있어야 한다 (tools/build-ui.mjs 로 빌드)');
  assert.ok(md > rules, 'lara-paths.js 가 md.js 보다 먼저 와야 한다');
  const js = fs.readFileSync(path.join(APP, 'tools', 'partial-chat.js'), 'utf8');
  assert.ok(js.includes('window.LaraPaths.resolver(m)'), '말풍선이 메시지별 표를 쓴다');
  assert.ok(/inline_images: laraInlineField\(it\.inline_images\)/.test(js), '메시지에서 inline 표를 보관한다');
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

test('동영상 첨부: 팝업에서 바로 재생하고, 팝업을 닫으면 멈춘다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(APP, 'tools', 'partial-chat.js'), 'utf8');

  // 1) 동영상 확장자(mp4·webm·mov·m4v)를 따로 알아본다.
  assert.ok(js.includes('LB_VIDEO_FILE = /\\.(mp4|webm|mov|m4v)$/i'), '동영상 확장자 규칙이 있다');

  // 2) '보여 줄 수 없어요' 안내보다 먼저 걸러 <video> 로 재생한다.
  const videoBranch = js.indexOf('LB_VIDEO_FILE.test(nm)');
  const noPreview = js.indexOf('이 형식은 팝업에서 내용을 보여 줄 수 없어요');
  assert.ok(videoBranch > 0 && noPreview > 0, 'lbFile 이 동영상을 구분한다');
  assert.ok(videoBranch < noPreview, '동영상은 미리보기 불가 안내보다 먼저 처리된다');
  assert.match(js, /<video class="lb-video"[^>]*controls autoplay playsinline/, '팝업 본문에 바로 재생되는 플레이어를 넣는다');
  assert.match(js, /function lbClose\(\)[\s\S]{0,900}?v\.pause\(\)/, '닫을 때 재생을 멈춘다');
  assert.match(js, /function lbClose\(\)[\s\S]{0,1200}?removeAttribute\('src'\)/, '닫을 때 주소를 비워 소리가 남지 않는다');

  // 3) 빌드된 화면에도 같은 코드·스타일이 들어간다.
  assert.ok(html.includes('LB_VIDEO_FILE'), '빌드 결과에 동영상 판별이 있다');
  assert.ok(html.includes('class="lb-video"'), '빌드 결과에 동영상 플레이어가 있다');
  assert.match(html, /\.lb-video\s*{[^}]*object-fit:\s*contain/, '동영상은 비율 그대로(contain)');
  assert.match(html, /\.lb-video\s*{[^}]*max-height:\s*min\(78vh, 100%\)/, '동영상 최대 높이 78vh');
  assert.match(html, /\.lb-video\s*{[^}]*border-radius/, '동영상 둥근 모서리');
});

test('내 말풍선 파일 칩: 밝은 바탕 + 먹색 글씨라 배경에 묻히지 않는다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(APP, 'tools', 'partial-css-extra.css'), 'utf8');
  const rule = css.match(/\.msg\.me \.file-chip \{([^}]*)\}/);
  assert.ok(rule, '내 말풍선 파일 칩 규칙이 있다');
  assert.match(rule[1], /color:\s*#2C2416/i, '글씨는 먹색');
  assert.match(rule[1], /background:\s*#FFF8E4/i, '바탕은 밝은 종이색');
  assert.match(rule[1], /border-color:\s*#D9C27A/i, '테두리는 갈색');
  assert.ok(!rule[1].includes('rgba(255, 255, 255, .12)'), '반투명 흰 바탕을 쓰지 않는다');
  // 호버 뒤에도 글씨가 다시 노래지지 않게 먹색을 유지한다.
  const hover = css.match(/\.msg\.me \.file-chip:hover[^{]*\{([^}]*)\}/);
  assert.ok(hover, '내 말풍선 칩 호버 규칙이 있다');
  assert.match(hover[1], /color:\s*#2C2416/i, '호버에도 먹색 글씨');
  assert.ok(html.includes('.msg.me .file-chip'), '빌드 결과에도 규칙이 들어간다');
});

test('📸 새 견적서 사진: prompt: 버튼이 PC 대화 입력창으로 이어진다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(APP, 'tools', 'partial-chat.js'), 'utf8');
  const gen = fs.readFileSync(path.join(APP, 'tools', 'build-ui.mjs'), 'utf8');

  // 1) 빌드 결과: 견적서 사진 버튼 하나만 prompt: 링크로 남아 있고, 표시(data-action)가 달려 있다.
  const promptLinks = html.match(/href="prompt:[^"]*"/g) || [];
  assert.equal(promptLinks.length, 1, 'prompt: 링크는 새 견적서 사진 버튼 하나뿐이어야 한다');
  assert.ok(promptLinks[0].includes('새 견적서 사진'), promptLinks[0]);
  assert.ok(
    /<a data-action="pick-estimate" class="btn-prompt" href="prompt:새 견적서 사진/.test(html),
    '견적서 사진 버튼에 data-action="pick-estimate" 가 붙어 있어야 한다(빌드 결과)',
  );
  assert.ok(gen.includes('pick-estimate') && gen.includes('pickEstimateAnchor'), 'tools/build-ui.mjs 가 표시를 달아야 한다');

  // 2) 클릭 처리: prompt: 링크를 가로채 입력창으로 받는다(브라우저가 모르는 주소로 이동하지 않게).
  assert.ok(html.includes('closest(\'a[href^="prompt:"]\')'), '문서 하나에 prompt: 링크 클릭 처리가 걸려 있다');
  assert.match(html, /e\.preventDefault\(\);\r?\n    chatPromptLink\(a\);/, '기본 이동을 막고 chatPromptLink 로 넘긴다');
  assert.ok(html.includes('function promptLinkInit'), '초기화 함수가 있다');
  assert.ok(/promptLinkInit\(\);/.test(html), 'chatInit 이 promptLinkInit 을 부른다');

  // 3) 견적서 사진: 사진 고르기 창(이미지) → 문구 채우기 → Enter 로 전송.
  assert.ok(html.includes("const ESTIMATE_ACCEPT = 'image/jpeg,image/png,image/heic,image/gif,image/webp'"), '이미지 형식만 고르게 한다');
  assert.ok(html.includes("a.dataset.action === 'pick-estimate'"), '견적서 사진 버튼을 구분한다');
  assert.ok(html.includes('input.click();'), '파일 선택 창을 바로 연다');
  assert.ok(html.includes('function attachPickImages'), '이미지 전용 파일 선택');
  assert.ok(html.includes('function promptPickDone'), '고르기 취소·완료 뒤 형식을 되돌린다');
  assert.ok(html.includes('function chatRevealComposer'), '좁은 화면이면 대화 탭으로 전환');
  assert.ok(html.includes('function chatWritePrompt'), '입력창에 쓰던 글은 지우지 않고 다음 줄에 더한다');
  assert.ok(/window\.setView\('chat'\)/.test(html), '대화 탭 전환은 window.setView 로 한다');
  assert.ok(
    js.includes('새 견적서 사진 보낼게요. 라라톡에 추가하고 고객 안내 만들어 주세요.'),
    '견적서 문구 기본값이 있다',
  );
  assert.ok(html.includes("showToast('견적서 사진을 붙였어요 · Enter 로 보내면 돼요')"), '고른 뒤 Enter 안내');
});

test('한글 IME: 조합 중 Enter 를 확정 뒤에 보내도록 빌드되어 있다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  // 조합이 끝난 직후(80ms) Enter 를 막던 옛 가드가 남아 있으면 또 두 번 눌러야 한다.
  assert.ok(!html.includes('composedAt'), '조합 직후 전송을 막던 가드를 없앤다');
  assert.ok(html.includes('sendAfterCompose'), 'compositionend 뒤 전송하는 경로가 있다');
  assert.ok(html.includes('e.isComposing || e.keyCode === 229 || ime.composing'), '조합 중 Enter 를 구분한다');
  assert.ok(html.includes('function armSafety'), 'compositionend 가 늦는 IME 를 위한 안전망이 있다');
});

test('데이터 폴더: 신규 이름·기존 폴더 우선·명시한 경로 유지', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'raratalk-home-compat-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const env = { USERPROFILE: base };
  const current = path.join(base, '.raratalk-pc');
  const legacy = path.join(base, '.laratalk-pc');
  assert.equal(store.homeDir(env), current);
  fs.mkdirSync(current);
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'session.json'), '{"room_id":"keep"}');
  assert.equal(store.homeDir(env), legacy, '두 폴더가 있어도 기존 데이터를 우선한다');
  assert.deepEqual(store.readJson(path.join(store.homeDir(env), 'session.json')), { room_id: 'keep' });
  assert.equal(store.homeDir({ ...env, LARATALK_HOME: current }), current);
});

test('세션 파일: 홈 폴더 안에만 쓰고, 지우면 사라진다', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'laratalk-home-'));
  process.env.LARATALK_HOME = home;
  const p = store.filePaths();
  assert.equal(p.home, home);
  assert.equal(p.log, path.join(home, 'raratalk.log'));
  assert.ok(p.session.startsWith(home));
  store.writeJson(p.session, { login_session_token: 'ls_test', room_id: 'r1' });
  assert.deepEqual(store.readJson(p.session), { login_session_token: 'ls_test', room_id: 'r1' });
  // Windows uses ACLs and does not expose POSIX owner-only mode bits.
  if (process.platform !== 'win32') assert.equal(fs.statSync(p.session).mode & 0o777, 0o600);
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

/* =====================================================================
   🛠️ PC 작업(코덱스)
   ===================================================================== */

const WIN_ENV = {
  USERPROFILE: 'C:\\Users\\tester',
  APPDATA: 'C:\\Users\\tester\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
  SystemRoot: 'C:\\Windows',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  ProgramData: 'C:\\ProgramData',
  ComSpec: 'C:\\Windows\\System32\\cmd.exe',
  PATH: 'C:\\Windows\\system32;C:\\Users\\tester\\AppData\\Roaming\\npm',
};

const isDirStub = () => ({ isDirectory: () => true });

test('코덱스: PATH·npm 전역 폴더에서 찾는다', () => {
  const found = codex.findOnPath({
    env: WIN_ENV,
    platform: 'win32',
    isFile: (p) => p.toLowerCase() === 'c:\\users\\tester\\appdata\\roaming\\npm\\codex.cmd',
  });
  assert.ok(found, 'PATH 의 npm 폴더에서 찾는다');
  assert.equal(found.kind, 'cmd');

  // PATH 에 없어도 npm 전역 폴더(기본 설치 자리)는 본다
  const noPath = codex.findOnPath({
    env: { ...WIN_ENV, PATH: 'C:\\Windows\\system32' },
    platform: 'win32',
    isFile: (p) => p.toLowerCase().endsWith('appdata\\local\\programs\\codex\\codex.exe'),
  });
  assert.equal(noPath.path, 'C:\\Users\\tester\\AppData\\Local\\Programs\\codex\\codex.exe');
  assert.equal(noPath.kind, 'exe');

  // 없으면 null
  assert.equal(codex.findOnPath({ env: WIN_ENV, platform: 'win32', isFile: () => false }), null);

  // 리눅스/맥: PATH 의 codex
  const posix = codex.findOnPath({
    env: { HOME: '/home/tester', PATH: '/usr/bin:/home/tester/.local/bin:/usr/local/bin' },
    platform: 'linux',
    isFile: (p) => p === '/home/tester/.local/bin/codex',
  });
  assert.equal(posix.kind, 'bin');
});

test('코덱스: 윈도우 .cmd 는 안쪽 codex.js 로 바로 띄우고, 못 찾으면 cmd.exe 로', () => {
  const cmd = 'C:\\Users\\tester\\AppData\\Roaming\\npm\\codex.cmd';
  const shim = `@ECHO off\r\nSETLOCAL\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`;
  const inner = 'C:\\Users\\tester\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js';
  const target = codex.shimTarget(cmd, { readFile: () => shim, isFile: (p) => p === inner });
  assert.equal(target, inner);

  const spec = codex.spawnSpec({ path: cmd, kind: 'cmd' }, ['exec', '--json', '-'], {
    platform: 'win32',
    env: WIN_ENV,
    isFile: (p) => p === inner,
    readFile: () => shim,
  });
  assert.equal(spec.kind, 'node-shim');
  assert.deepEqual(spec.args, [inner, 'exec', '--json', '-'], '셸 없이 node 로 실행');
  assert.equal(spec.shell, false);

  // shim 안쪽을 못 찾으면 cmd.exe /c 로 (그래도 shell:true 는 쓰지 않는다)
  const fallback = codex.spawnSpec({ path: cmd, kind: 'cmd' }, ['exec', '--json', '-'], {
    platform: 'win32',
    env: WIN_ENV,
    isFile: () => false,
  });
  assert.equal(fallback.kind, 'cmd-shell');
  assert.equal(fallback.file, WIN_ENV.ComSpec);
  assert.deepEqual(fallback.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.ok(fallback.args[3].includes('codex.cmd'));

  // .exe 는 그대로
  const exe = codex.spawnSpec({ path: 'C:\\Tools\\codex.exe', kind: 'exe' }, ['--version'], { platform: 'win32', env: WIN_ENV });
  assert.deepEqual(exe, { file: 'C:\\Tools\\codex.exe', args: ['--version'], kind: 'exe', shell: false });
});

test('코덱스: 작업 폴더 — 따옴표·%환경변수%·~ 풀기', () => {
  const opts = { env: WIN_ENV, platform: 'win32' };
  assert.equal(codex.expandFolder('"C:\\ev-build"', opts), 'C:\\ev-build');
  assert.equal(codex.expandFolder('%USERPROFILE%\\Desktop', opts), 'C:\\Users\\tester\\Desktop');
  assert.equal(codex.expandFolder('~/ev-build', opts), 'C:\\Users\\tester\\ev-build');
  assert.equal(codex.expandFolder('ev-build', opts), 'C:\\Users\\tester\\ev-build', '상대 경로는 홈 기준');
  assert.equal(codex.expandFolder('  ', opts), '');
  const posix = { env: { HOME: '/home/tester' }, platform: 'linux' };
  assert.equal(codex.expandFolder('$HOME/proj', posix), '/home/tester/proj');
  assert.equal(codex.expandFolder('${HOME}/proj', posix), '/home/tester/proj');
});

test('코덱스: 작업 폴더 — 있는 폴더만, 너무 넓은 곳은 거부', () => {
  const base = { env: WIN_ENV, platform: 'win32', stat: isDirStub };
  assert.equal(codex.resolveWorkdir('C:\\ev-build', base).ok, true);
  assert.equal(codex.resolveWorkdir('C:\\', base).ok, false, '드라이브 전체는 안 된다');
  assert.equal(codex.resolveWorkdir('C:\\Windows\\System32', base).ok, false, '윈도우 폴더는 안 된다');
  assert.equal(codex.resolveWorkdir('C:\\Program Files\\x', base).ok, false, '프로그램 폴더는 안 된다');
  assert.equal(codex.resolveWorkdir('', base).ok, false, '빈 값');
  assert.equal(codex.resolveWorkdir('C:\\a&b', base).ok, false, '셸 문자가 든 경로는 거부');
  const missing = codex.resolveWorkdir('C:\\nope', { ...base, stat: () => null });
  assert.equal(missing.ok, false);
  assert.ok(missing.error.includes('찾지 못했어요'));
  const file = codex.resolveWorkdir('C:\\a.txt', { ...base, stat: () => ({ isDirectory: () => false }) });
  assert.equal(file.ok, false, '파일은 작업 폴더가 아니다');
  assert.equal(codex.resolveWorkdir('/', { env: {}, platform: 'linux', stat: isDirStub }).ok, false, '루트는 안 된다');
});

test('코덱스: 실행 인자 — 프롬프트는 인자에 넣지 않는다(stdin)', () => {
  const args = codex.buildExecArgs({ workdir: 'C:\\ev-build', sandbox: 'workspace-write' });
  assert.deepEqual(args, ['exec', '--json', '--cd', 'C:\\ev-build', '--sandbox', 'workspace-write', '--skip-git-repo-check', '-']);
  assert.equal(args[args.length - 1], '-', '지시는 stdin 에서 읽는다');

  // 옛 버전(--json 이 없음)에서는 그 옵션을 빼고 돌린다
  const old = codex.buildExecArgs({ workdir: '/tmp/p', features: { json: false }, sandbox: 'read-only' });
  assert.ok(!old.includes('--json'));
  assert.ok(old.includes('read-only'));
  assert.equal(old[old.length - 1], '-');

  // 이상한 샌드박스 값은 안전한 기본값으로
  const odd = codex.buildExecArgs({ workdir: '/tmp/p', sandbox: 'yolo' });
  assert.ok(odd.includes('workspace-write'));
  assert.equal(codex.sandboxMode('read'), 'read-only');
  assert.equal(codex.sandboxMode('edit'), 'workspace-write');
  assert.equal(codex.sandboxMode(undefined), 'workspace-write');
});

test('코덱스: JSONL 이벤트를 화면 줄로 바꾼다', () => {
  const cmd = codex.parseCodexEvent({ type: 'item.started', item: { type: 'command_execution', command: 'npm test' } });
  assert.deepEqual(cmd, [{ kind: 'cmd', text: '$ npm test' }]);
  const out = codex.parseCodexEvent({
    type: 'item.completed',
    item: { type: 'command_execution', command: 'npm test', aggregated_output: 'ok\n', exit_code: 0 },
  });
  assert.equal(out[0].kind, 'out');
  assert.equal(out[0].text, 'ok');
  assert.equal(out[1].kind, 'note', '성공한 명령은 안내색');
  const bad = codex.parseCodexEvent({ type: 'item.completed', item: { type: 'command_execution', exit_code: 1 } });
  assert.equal(bad[bad.length - 1].kind, 'err', '실패한 명령은 빨간색');
  const msg = codex.parseCodexEvent({ type: 'item.completed', item: { type: 'agent_message', text: '다 했어요' } });
  assert.deepEqual(msg, [{ kind: 'msg', text: '다 했어요' }]);
  const file = codex.parseCodexEvent({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'a.txt' }] } });
  assert.deepEqual(file, [{ kind: 'file', text: '📝 a.txt' }]);
  assert.deepEqual(codex.parseCodexEvent({ type: 'turn.completed', usage: { input_tokens: 1200, output_tokens: 34 } }), [
    { kind: 'note', text: '작업 완료 (입력 1,200 · 출력 34 토큰)' },
  ]);
  assert.equal(codex.parseCodexEvent({ type: 'error', message: 'boom' })[0].kind, 'err');
  assert.deepEqual(codex.parseCodexEvent({ type: '모르는것' }), [], '모르는 이벤트는 조용히 넘긴다');
  assert.deepEqual(codex.parseCodexEvent(null), []);

  const events = [
    { type: 'item.completed', item: { type: 'agent_message', text: '첫 답' } },
    { type: 'item.completed', item: { type: 'agent_message', text: '마지막 답' } },
  ];
  assert.equal(codex.lastAgentMessage(events), '마지막 답');
  assert.equal(codex.lastAgentMessage([]), '');
  assert.equal(codex.humanDuration(130000), '2분 10초');
});

test('코덱스: 로그인 확인 — auth.json 이 있으면 로그인됨', () => {
  const env = { HOME: '/home/tester' };
  const missing = codex.authStatus({ env, platform: 'linux', fileExists: () => false });
  assert.equal(missing.state, 'missing');
  const ok = codex.authStatus({
    env,
    platform: 'linux',
    fileExists: () => true,
    readFile: () => JSON.stringify({ tokens: { access_token: 'x' } }),
  });
  assert.equal(ok.state, 'ok');
  const broken = codex.authStatus({ env, platform: 'linux', fileExists: () => true, readFile: () => 'not json' });
  assert.equal(broken.state, 'unknown');
  const envKey = codex.authStatus({ env: { ...env, OPENAI_API_KEY: 'sk-test' }, platform: 'linux', fileExists: () => false });
  assert.equal(envKey.state, 'ok', '환경변수 키도 로그인으로 본다');
});

test('코덱스: 설치 확인 — 없으면 안내, 있으면 버전·옵션', async () => {
  const none = await codex.detect({
    env: { HOME: '/home/tester', PATH: '/usr/bin' },
    platform: 'linux',
    isFile: () => false,
    run: async () => ({ code: 1, stdout: '', stderr: '', timedOut: false }),
  });
  assert.equal(none.installed, false);
  assert.ok(none.guide.some((g) => g.includes('npm i -g @openai/codex')), '설치 명령을 알려 준다');
  assert.ok(none.guide.some((g) => g.includes('codex login')), '로그인 방법도 알려 준다');

  const bin = '/home/tester/.local/bin/codex';
  const calls = [];
  const found = await codex.detect({
    env: { HOME: '/home/tester', PATH: '/home/tester/.local/bin' },
    platform: 'linux',
    isFile: (p) => p === bin,
    readFile: () => '',
    run: async (spec) => {
      calls.push(spec.args);
      if (spec.args[0] === '--version') return { code: 0, stdout: 'codex-cli 0.172.0\n', stderr: '', timedOut: false };
      return { code: 0, stdout: '  --json\n  --cd\n  --sandbox\n  --skip-git-repo-check\n', stderr: '', timedOut: false };
    },
  });
  assert.equal(found.installed, true);
  assert.equal(found.version, 'codex-cli 0.172.0');
  assert.deepEqual(found.exec, { json: true, cd: true, sandbox: true, skipGitRepoCheck: true, probed: true });
  assert.equal(calls.length, 2, '--version 과 exec --help 를 한 번씩');
  assert.equal(found.auth.state, 'missing', 'auth.json 이 없으면 로그인 필요');
});

test('배포 화면: 🛠️ PC 작업 탭과 화면이 들어 있다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  assert.ok(html.includes('id="dtabCodex"'), '작업판 네 번째 탭');
  assert.ok(html.includes('id="tabCodex"'), '좁은 화면 탭');
  assert.ok(html.includes('id="codexView"'), 'PC 작업 화면');
  assert.ok(html.includes('id="cxFolder"') && html.includes('id="cxPrompt"'), '폴더·지시 입력');
  assert.ok(html.includes('id="cxRunBtn"') && html.includes('id="cxStopBtn"'), '실행·중지');
  assert.ok(html.includes('onclick="cxSendToLara(false)"'), '라라에게 전달 단추');
  const js = fs.readFileSync(path.join(APP, 'tools', 'partial-codex.js'), 'utf8');
  assert.ok(html.includes(js.trim()), 'tools/build-ui.mjs 로 다시 빌드해야 한다');
  assert.ok(js.includes('cxRun'), '실행 함수');
  assert.ok(js.includes("chatUsePrompt(text, !!sendNow)"), '결과를 라라 입력창으로 넘긴다');
  assert.ok(js.includes('e.isComposing || e.keyCode === 229 || ime.composing'), '한글 조합 중 Enter 처리');
  // 작업판 탭 4개(단일 안내·차종 비교·답문의·PC 작업)
  assert.ok(html.includes('grid-template-columns: repeat(4, 1fr)'), '작업판 탭 4칸');
});

test('마크다운: 번호 목록은 문단이 끼어도 원문 숫자(2., 3.)로 이어진다', () => {
  const code = fs.readFileSync(path.join(APP, 'public', 'md.js'), 'utf8');
  const ctx = {};
  vm.runInNewContext(code, ctx);
  const md = ctx.LaraMD;

  // 스크린샷 그대로: 번호 목록 사이에 설명 문단이 끼어 목록이 끊기는 글
  const broken = md.render('1. 항목1\n설명1\n\n2. 항목2\n설명2\n\n3. 항목3');
  assert.ok(broken.includes('<ol><li>항목1</li></ol>'), '첫 목록은 1부터');
  assert.ok(broken.includes('<ol start="2"><li>항목2</li></ol>'), '둘째 목록은 2부터');
  assert.ok(broken.includes('<ol start="3"><li>항목3</li></ol>'), '셋째 목록은 3부터');
  assert.ok(!/<ol start="1"/.test(broken), '1부터 시작하는 목록에 start 를 붙이지 않는다');

  // 번호가 이어지는 목록은 한 덩어리로 그대로 (start 없음)
  const plain = md.render('1. 하나\n2. 둘\n3. 셋');
  assert.equal(plain, '<ol><li>하나</li><li>둘</li><li>셋</li></ol>');

  // 1, 2, 4 처럼 건너뛰면 그 숫자부터 새 목록
  const jump = md.render('1. 하나\n2. 둘\n4. 넷');
  assert.ok(jump.includes('<ol><li>하나</li><li>둘</li></ol>'), '이어지는 두 개는 한 목록');
  assert.ok(jump.includes('<ol start="4"><li>넷</li></ol>'), '4부터 다시 센다');

  // 불릿 목록에는 start 가 붙지 않는다
  const ul = md.render('- 하나\n- 둘');
  assert.equal(ul, '<ul><li>하나</li><li>둘</li></ul>');

  // ```card 안의 번호 목록도 같은 규칙
  const card = md.render('```card\n## 안내\n1. 첫째\n\n2. 둘째\n```');
  assert.ok(card.includes('<ol class="mc-list"><li>첫째</li></ol>'), '카드 첫 목록');
  assert.ok(card.includes('<ol start="2" class="mc-list"><li>둘째</li></ol>'), '카드 둘째 목록은 2부터');
});

test('배포 화면: 말풍선·카드에 📋 복사 · 🛠️ 코덱스로 전달 단추가 있다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(APP, 'tools', 'partial-chat.js'), 'utf8');
  assert.ok(html.includes(js.trim()), 'tools/build-ui.mjs 로 다시 빌드해야 한다');

  // 라라 말풍선·카드마다 단추를 그린다(본문 글자만, 단추 라벨은 빼고)
  assert.ok(js.includes('function laraActsHtml('), '단추 줄 생성');
  assert.ok(js.includes('data-copy-msg=') && js.includes('data-copy-card='), '복사 단추 표시');
  assert.ok(js.includes('data-codex-msg=') && js.includes('data-codex-card='), '코덱스 전달 단추 표시');
  assert.ok(/laraActsHtml\(m, 'card'\)/.test(js), '카드 아래에 단추');
  assert.ok(/laraActsHtml\(m, 'bubble', i\)/.test(js), '말풍선마다 단추');
  assert.ok(js.includes('laraPlainText'), '본문만 골라내는 함수');
  assert.ok(js.includes('navigator.clipboard.writeText'), '클립보드 우선');
  assert.ok(js.includes("document.execCommand('copy')"), '클립보드 권한이 없을 때 대체');
  // 코덱스 지시칸에 이어 붙이고 포커스 이동
  assert.ok(js.includes("document.getElementById('cxPrompt')"), '#cxPrompt');
  assert.ok(js.includes("cur + '\\n\\n' + body"), '쓰던 지시는 지우지 않고 두 줄 띄워 잇는다');
  assert.ok(js.includes("window.setView('codex')"), '좁은 화면은 코덱스 탭으로 전환');
  // 단추 스타일이 배포 화면에 들어 있다
  assert.ok(html.includes('.msg-acts .msg-act'), '단추 스타일');
  assert.ok(html.includes('data-copy-part='), '말풍선별(버블별) 복사');
});

/* =====================================================================
   📁 작업 보관함 — 제목 뽑기·중복 방지·고치기·지우기
   ===================================================================== */

test('작업 보관함: 첫 줄에서 제목을 뽑고 마크다운 표시를 걷어 낸다', () => {
  assert.equal(workArchive.titleFrom('## 그랜저 무이자 멘트\n- 36개월\n- 선수금 10%'), '그랜저 무이자 멘트');
  assert.equal(workArchive.titleFrom('- 전단지 배포 순서\n1. 광산구'), '전단지 배포 순서');
  assert.equal(workArchive.titleFrom('> **오후 상담** 대비\n본문'), '오후 상담 대비');
  assert.equal(workArchive.titleFrom('\n\n   \n'), '작업', '빈 글은 작업');
  assert.equal(workArchive.titleFrom('1. 첫째\n2. 둘째'), '첫째');
  assert.ok(workArchive.titleFrom('가'.repeat(200)).length <= 60, '제목은 60자까지');
  assert.equal(workArchive.summaryFrom('제목 줄\n두 번째 줄 요약\n세 번째', '제목 줄'), '두 번째 줄 요약');
  assert.equal(workArchive.summaryFrom('한 줄뿐', '한 줄뿐'), '');
});

test('작업 보관함: 처음 값은 비어 있고, 담으면 맨 위에 쌓인다', () => {
  const now = new Date('2026-12-11T09:00:00+09:00');
  const seed = workArchive.seedArchive(now);
  assert.equal(seed.version, workArchive.ARCHIVE_VERSION);
  assert.deepEqual(seed.items, []);

  const one = workArchive.addItem(seed, { body: '## 그랜저 멘트\n36개월 무이자', source: 'bubble' }, now);
  assert.equal(one.duplicate, false);
  assert.equal(one.archive.items.length, 1);
  assert.equal(one.archive.items[0].title, '그랜저 멘트');
  assert.equal(one.archive.items[0].source, 'bubble');
  assert.ok(one.archive.items[0].id.startsWith('ar-'));
  assert.equal(one.archive.items[0].created_at, '2026-12-11T00:00:00.000Z');

  const two = workArchive.addItem(one.archive, { title: '전단지 순서', body: '1. 광산구' }, now);
  assert.equal(two.archive.items.length, 2);
  assert.equal(two.archive.items[0].title, '전단지 순서', '새 작업은 맨 위');
  assert.equal(two.archive.items[0].source, 'manual', '직접 쓴 작업');

  // 같은 본문은 두 번 담기지 않는다(📌 보관을 두 번 눌러도 하나)
  const dup = workArchive.addItem(two.archive, { body: '1. 광산구', source: 'bubble' }, now);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.archive.items.length, 2);
  assert.equal(dup.item.id, two.archive.items[0].id);

  // 빈 본문은 거부
  const empty = workArchive.addItem(two.archive, { body: '   ' }, now);
  assert.equal(empty.item, null);
  assert.equal(empty.archive.items.length, 2);
});

test('작업 보관함: 제목·본문 고치기와 지우기, 없는 id 는 그대로', () => {
  const now = new Date('2026-12-11T10:00:00+09:00');
  const saved = workArchive.addItem(workArchive.seedArchive(now), { body: '원래 제목\n본문' }, now).archive;
  const id = saved.items[0].id;

  const edited = workArchive.updateItem(saved, id, { title: '고친 제목', body: '고친 본문' }, now);
  assert.equal(edited.found, true);
  assert.equal(edited.item.title, '고친 제목');
  assert.equal(edited.archive.items[0].body, '고친 본문');
  assert.equal(edited.archive.items[0].created_at, saved.items[0].created_at, '담은 시각은 그대로');

  const noTitle = workArchive.updateItem(edited.archive, id, { title: '   ', body: '새 첫 줄\n둘째' }, now);
  assert.equal(noTitle.item.title, '새 첫 줄', '제목을 비우면 본문 첫 줄로');

  const emptyBody = workArchive.updateItem(edited.archive, id, { body: '  ' }, now);
  assert.equal(emptyBody.item, null);
  assert.ok(emptyBody.error, '빈 내용은 거부');

  const missing = workArchive.updateItem(saved, 'ar-nope', { title: '없음' }, now);
  assert.equal(missing.found, false);

  const removed = workArchive.removeItem(saved, id, now);
  assert.equal(removed.removed, true);
  assert.deepEqual(removed.archive.items, []);
  assert.equal(workArchive.removeItem(removed.archive, id, now).removed, false);
});

test('작업 보관함: 들어온 문서를 다듬고 개수 상한을 지킨다', () => {
  const now = new Date('2026-12-11T11:00:00+09:00');
  const many = [];
  for (let i = 0; i < workArchive.ARCHIVE_LIMITS.items + 5; i++) many.push({ body: '작업 ' + i });
  many.push({ body: '   ' }, null, 'nope');
  const clean = workArchive.sanitizeArchive({ items: many }, now);
  assert.equal(clean.items.length, workArchive.ARCHIVE_LIMITS.items);
  assert.equal(clean.version, workArchive.ARCHIVE_VERSION);
  assert.equal(clean.items[0].title, '작업 0');
  const long = workArchive.sanitizeArchive({ items: [{ body: '가'.repeat(workArchive.ARCHIVE_LIMITS.body + 50) }] }, now);
  assert.equal(long.items[0].body.length, workArchive.ARCHIVE_LIMITS.body);
  assert.equal(workArchive.itemSummary(long.items[0]), '');
});

test('배포 화면: 📁 작업 보관함 섹션·팝업·📌 보관 단추가 들어 있다', () => {
  const html = fs.readFileSync(path.join(APP, 'public', 'index.html'), 'utf8');
  const chat = fs.readFileSync(path.join(APP, 'tools', 'partial-chat.js'), 'utf8');
  const dash = fs.readFileSync(path.join(APP, 'tools', 'partial-dashboard.js'), 'utf8');
  assert.ok(html.includes(chat.trim()), 'tools/build-ui.mjs 로 다시 빌드해야 한다(대화)');
  assert.ok(html.includes(dash.trim()), 'tools/build-ui.mjs 로 다시 빌드해야 한다(사이드바)');
  assert.ok(html.includes('id="archBar"'), '사이드바 작업 보관함');
  assert.ok(html.includes('＋ 새 작업'), '새 작업 단추');
  assert.ok(html.includes('id="archViewer"'), '크게 읽기 팝업');
  assert.ok(html.includes('data-act="arch-copy"'), '팝업 복사 단추');
  assert.ok(chat.includes('data-arch-msg=') && chat.includes('data-arch-card='), '📌 보관 단추 표시');
  assert.ok(chat.includes('window.LaraArchive'), '보관함에 담는 연결');
  assert.ok(dash.includes("laraApi('/api/archive'"), '서버 저장소 API 를 쓴다(localStorage 아님)');
  assert.ok(dash.includes('📌 보관'), '말풍선 보관 안내');
});
