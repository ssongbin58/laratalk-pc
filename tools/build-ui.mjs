// public/index.html 생성기 (개발용 — 배포본에는 필요 없다)
// 기존 라라톡(work/estimate-studio/index.html)의 CSS·화면·기능을 그대로 가져오고,
// '라라 채팅'(GitHub 동기화) 탭 자리를 '💬 라라 대화'(피클 실시간)로 바꿔 붙인다.
// 넓은 화면에서는 왼쪽 대화 / 오른쪽 안내·비교·답문의의 2단으로 배치한다.
//   node tools/build-ui.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');
const SRC = path.resolve(APP, '..', 'estimate-studio', 'index.html');

const src = fs.readFileSync(SRC, 'utf8');
const readPartial = (name) => fs.readFileSync(path.join(HERE, name), 'utf8');

function between(text, startMark, endMark) {
  const a = text.indexOf(startMark);
  if (a === -1) throw new Error('시작 표시를 찾지 못했습니다: ' + startMark);
  const b = endMark ? text.indexOf(endMark, a) : text.length;
  if (b === -1) throw new Error('끝 표시를 찾지 못했습니다: ' + endMark);
  return text.slice(a, b);
}

const css = between(src, '<style>', '</style>').replace(/^<style>\s*/, '').replace(/\s*$/, '');
const carCard = between(src, '<!-- Car Strip -->', '<!-- View Switcher -->').trim();
const views = between(src, '<!-- SINGLE VIEW -->', '<!-- LARA CHAT VIEW -->').trim();
const modal = between(src, '<!-- Add Car Modal -->', '<canvas id="exportCanvas"').trim();
// 끝 표시를 `</div>` 앞에서 끊으면 토스트(<div class="toast">)가 닫히지 않아
// 뒤따르는 모달·스크립트가 토스트 안으로 들어간다(showToast 가 지워 버린다). 닫는 태그까지 가져온다.
const tail = between(src, '<canvas id="exportCanvas"', '\n\n<script>').trim();
if (!/<div class="toast" id="toast"><\/div>/.test(tail)) throw new Error('토스트 상자가 제대로 닫히지 않았습니다');
let estjs = between(src, 'const DEFAULT_CARS = [', '/* ---------- 라라 채팅');

// ── 기존 스크립트에서 탭 이름만 새 구성에 맞춘다 ─────────────────────────────
const before = estjs;
estjs = estjs.replace(
  'let currentView = sessionStorage.getItem("est_view") || "single";',
  'let currentView = (() => { try { const v = sessionStorage.getItem("est_view"); if (["single","compare","reply","chat"].includes(v)) return v; } catch {} return "chat"; })();',
);
estjs = estjs.replace(
  'document.getElementById("tabLara").classList.toggle("active", currentView === "lara");',
  'document.getElementById("tabChat").classList.toggle("active", currentView === "chat");',
);
estjs = estjs.replace(
  'document.getElementById("laraView").classList.toggle("hidden", currentView !== "lara");',
  'document.getElementById("chatView").classList.toggle("hidden", currentView !== "chat");',
);
estjs = estjs.replace(
  'document.getElementById("carCard").classList.toggle("hidden", currentView === "reply" || currentView === "lara");',
  'document.getElementById("carCard").classList.toggle("hidden", currentView === "reply" || currentView === "chat");',
);
estjs = estjs.replace(/\nchatInit\(\);\s*$/, '\n').replace(/chatInit\(\);\s*$/, '');
if (estjs === before) throw new Error('기존 스크립트 패치가 하나도 적용되지 않았습니다');
// 잘라낸 구간 뒤에 있던 초기 실행 두 줄은 여기서 다시 붙인다(대화 초기화는 chat 스크립트가 맡는다).
estjs = estjs.trimEnd() + '\n\nloadReplyState();\nrenderAll();\n';

const chatJs = readPartial('partial-chat.js');
const dashJs = readPartial('partial-dashboard.js');
const cardJs = readPartial('partial-card.js');
const cssShell = readPartial('partial-shell.css');
const cssExtra = readPartial('partial-css-extra.css');
const cssDash = readPartial('partial-dashboard.css');

// ── 글자 굵기 정돈 ──────────────────────────────────────────────────────────
// 웹폰트(Pretendard Variable)가 없을 때 윈도우는 맑은 고딕으로 떨어지는데, 이 폰트에는
// 굵은 자리가 하나뿐이라 font-weight 800·900 이 뻥튀기(가짜 볼드)로 뭉개져 보인다.
// 그래서 화면 CSS 의 800·900 은 700 으로 맞춘다(계층은 600·700 으로 유지).
const capWeights = (s) => s.replace(/font-weight:\s*(800|900)\b/g, 'font-weight: 700');
const cssAll = capWeights([css, cssShell, cssExtra, cssDash].join('\n'));
if (/font-weight:\s*(800|900)\b/.test(cssAll)) throw new Error('굵기 정리가 덜 됐습니다');

// ── 개인 연락처는 코드에 넣지 않는다 ────────────────────────────────────────
// 안내표 이미지 아래·답문의 서명의 전화번호·이메일은 tools/partial-card.js 가
// 이 PC 브라우저(localStorage)에서 읽어 넣는다. 공개 저장소에는 남기지 않는다.
const cardFoot = '현대자동차 어등대리점  |  김성빈 카마스터';
const beforeCard = estjs;
estjs = estjs
  .replace('lines.push(`010-6279-1680`);', "{ const ph = window.LaraCard ? LaraCard.phone() : ''; if (ph) lines.push(ph); }")
  .replace(
    /ctx\.fillText\("현대자동차 어등대리점  \|  김성빈 카마스터[^"]*", 56, y \+ 10\);/,
    `ctx.fillText(window.LaraCard ? LaraCard.footer(${JSON.stringify(cardFoot)}) : ${JSON.stringify(cardFoot)}, 56, y + 10);`,
  )
  .replace(/Pretendard, sans-serif/g, "'Pretendard Variable', Pretendard, 'Malgun Gothic', sans-serif");
if (estjs === beforeCard) throw new Error('명함·폰트 패치가 적용되지 않았습니다');
if (/01\d-?\d{3,4}-?\d{4}/.test(estjs)) throw new Error('전화번호가 코드에 남아 있습니다');

const header = `<!DOCTYPE html>
<html lang="ko" data-wide>
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<title>라라톡 PC</title>
<meta name="theme-color" content="#EFE9DB">
<meta name="color-scheme" content="light">
<!-- 라라랜드 가족 일러스트 아이콘 (assets 폴더 — server.mjs 가 내보낸다) -->
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png">
<link rel="icon" type="image/png" sizes="512x512" href="/icon-512.png">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<!-- Pretendard 웹폰트: 있으면 또렷하게, 없으면(오프라인) 맑은 고딕으로 떨어진다.
     media="print" + onload 로 두어 인터넷이 느리거나 끊겨도 화면이 먼저 뜬다. -->
<link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin>
<link rel="stylesheet" media="print" onload="this.media='all'"
  href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">
<style>
${cssAll}
</style>
</head>
<body>

<div class="app" id="app">
  <div class="scrim" id="sideScrim" onclick="sideToggle(false)"></div>

  <!-- ===== 왼쪽 사이드바 ===== -->
  <aside class="sidebar" id="sidebar" aria-label="라라톡 사이드바">
    <div class="sb-head">
      <div class="sb-ava" id="sbAva">라</div>
      <div class="sb-brand">
        <b>라라톡</b>
        <span>김성빈 카마스터</span>
      </div>
      <button class="sb-collapse" id="sideCollapseBtn" type="button" onclick="sideToggle(false)" title="사이드바 접기" aria-label="사이드바 접기">«</button>
    </div>

    <div class="sb-scroll" id="sbScroll">
      <!-- 🗓 오늘 일정 · 할 일 · 스레드 리드 · 메모 -->
      <div class="dash" id="dashBar">
        <div class="dash-top">
          <span class="dash-title">🗓 오늘<b id="dashDate"></b></span>
          <button class="dash-refresh" data-act="refresh" type="button" title="새로고침" aria-label="오늘 일정 새로고침">↻</button>
        </div>
        <div class="dash-sum" id="dashSum"></div>
        <div class="dash-body" id="dashBody"></div>
      </div>
    </div>

    <div class="sb-foot">
      <button class="conn" id="connBadge" data-state="connecting" type="button" onclick="toggleConnPanel(true)" title="피클 연결 상태">
        <i></i><span id="connText">연결 중</span>
      </button>
      <div class="sb-actions">
        <button class="sb-btn" id="connOpenBtn" type="button" onclick="toggleConnPanel(true)">⚙ <span id="connSetLabel">피클 연결/설정</span></button>
        <button class="sb-btn" id="logoutBtn" type="button" onclick="chatLogout()">로그아웃</button>
      </div>
      <div class="sb-owner">김성빈 · 어등대리점</div>
    </div>
  </aside>

  <!-- ===== 가운데·오른쪽 ===== -->
  <main class="main" id="main">

    <!-- 좁은 화면(<900px)에서만 보이는 위 4탭 -->
    <div class="view-tabs">
      <button id="tabChat" class="active" onclick="setView('chat')">💬 라라 대화</button>
      <button id="tabSingle" onclick="setView('single')">📄 단일 안내</button>
      <button id="tabCompare" onclick="setView('compare')">⚖️ 차종 비교</button>
      <button id="tabReply" onclick="setView('reply')">✉️ 답문의</button>
    </div>

    <div class="workspace" id="workspace">

      <!-- 💬 라라 대화 -->
      <section id="chatView" class="pane pane-chat">
        <div class="chat-shell" id="chatShell">
          <div class="chat-head">
            <button class="side-open-btn" id="sideOpenBtn" type="button" onclick="sideToggle(true)" title="사이드바 열기" aria-label="사이드바 열기">☰</button>
            <div class="chat-ava" id="chatAva">라</div>
            <div class="chat-head-main">
              <b id="chatName">💬 라라 실시간 대화</b>
              <small id="chatHeadStatus">연결하는 중…</small>
            </div>
            <div class="chat-head-actions">
              <span class="conn-mini" id="chatConnBadge" data-state="connecting"><i></i><span id="chatConnText">연결 중</span></span>
              <button class="icon-btn" id="chatRefreshBtn" onclick="chatRefresh(true)" title="새로고침" aria-label="새로고침" type="button">↻</button>
              <button class="icon-btn" onclick="toggleConnPanel(true)" title="피클 연결" aria-label="피클 연결" type="button">⚙</button>
            </div>
          </div>
          <div class="chat-body" id="chatBody"></div>
          <div class="chat-composer" id="chatComposer">
            <div class="attach-tray" id="attachTray" hidden></div>
            <div class="composer-row">
              <button class="attach-btn" id="attachBtn" onclick="attachPick()" type="button" title="사진·파일 첨부 (끌어놓기·Ctrl+V 도 됩니다)" aria-label="사진·파일 첨부">📎</button>
              <textarea id="chatInput" rows="1" placeholder="라라에게 말을 걸어 보세요" title="Enter 전송 · Shift+Enter 줄바꿈 · 📎 사진·파일 첨부" oninput="chatAutoGrow(this)"></textarea>
              <button class="chat-send" id="chatSendBtn" onclick="chatSend()" type="button">전송</button>
            </div>
            <input type="file" id="attachInput" multiple hidden
              accept="image/jpeg,image/png,image/heic,image/gif,image/webp,application/pdf,application/zip,text/plain,text/markdown,text/csv,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.js,.mjs,.ts,.py,.json,.jsonl,.html,.css,.bat,.sh,.log">
          </div>
        </div>
      </section>

      <div class="pane-resizer" id="paneResizer" role="separator" aria-orientation="vertical"
        aria-label="대화·작업판 폭 조절" title="드래그해서 폭 조절 (더블클릭: 42:58)" tabindex="0"></div>

      <!-- 📄 단일 안내 · ⚖️ 차종 비교 · ✉️ 답문의 -->
      <section class="pane pane-doc" id="paneDoc">
        <div class="doc-head">
          <span class="doc-view-title" id="docViewTitle" aria-hidden="true"></span>
          <div class="doc-tabs" id="docTabs">
            <button id="dtabSingle" class="active" onclick="setView('single')">📄 단일 안내</button>
            <button id="dtabCompare" onclick="setView('compare')">⚖️ 차종 비교</button>
            <button id="dtabReply" onclick="setView('reply')">✉️ 답문의</button>
          </div>
          <div class="mode-pill" role="group" aria-label="고객 유형">
            <button id="modeCorp" onclick="setMode('corp')">법인</button>
            <button id="modePersonal" onclick="setMode('personal')">개인</button>
          </div>
          <button class="icon-btn card-btn" id="cardBtn" type="button" onclick="toggleCardPanel(true)" title="내 명함 (전화·이메일)" aria-label="내 명함">명함</button>
        </div>

        <div class="doc-scroll" id="docScroll">
${carCard}

${views}
        </div>
      </section>

    </div>
  </main>
</div>

<!-- 피클 연결/설정 (모달) -->
<div class="conn-modal" id="connPanel" role="dialog" aria-modal="true" aria-labelledby="connTitle">
  <div class="conn-card">
    <div class="conn-card-head">
      <b id="connTitle">피클 연결</b>
      <button class="conn-x" type="button" onclick="toggleConnPanel(false)" aria-label="닫기">✕</button>
    </div>
    <div class="conn-panel">
      <div class="set-body open" id="setBody"><div id="connBody"></div></div>
    </div>
  </div>
</div>

${modal}
${tail}

<!-- 내 명함 (안내표 이미지 아래·답문의 서명에 들어가는 내 연락처) -->
<div class="conn-modal" id="cardPanel" role="dialog" aria-modal="true" aria-labelledby="cardTitle">
  <div class="conn-card">
    <div class="conn-card-head">
      <b id="cardTitle">내 명함</b>
      <button class="conn-x" type="button" onclick="toggleCardPanel(false)" aria-label="닫기">✕</button>
    </div>
    <p class="conn-desc" id="cardNote">한 번만 적어 두면 안내표 이미지 아래와 답문의 서명에 들어갑니다. (이 PC 에만 저장)</p>
    <div class="card-fields">
      <label>전화번호<input id="cardPhone" type="tel" inputmode="tel" placeholder="010-0000-0000" autocomplete="tel"></label>
      <label>이메일<input id="cardEmail" type="email" inputmode="email" placeholder="name@example.com" autocomplete="email"></label>
    </div>
    <div class="conn-actions">
      <button class="btn-primary" type="button" onclick="saveCardPanel()">저장</button>
      <button class="btn-secondary" type="button" onclick="toggleCardPanel(false)">닫기</button>
    </div>
    <p class="login-help">비워 두면 그 자리는 빈칸 없이 빠집니다. GitHub 저장소·인터넷으로는 나가지 않습니다.</p>
  </div>
</div>

<script src="md.js"></script>
<script>
${cardJs}
</script>
<script>
${estjs}
</script>
<script>
${chatJs}
</script>
<script>
${dashJs}
</script>
</body>
</html>
`;

const out = path.join(APP, 'public', 'index.html');
fs.writeFileSync(out, header, 'utf8');
console.log('생성:', out, `(${(Buffer.byteLength(header) / 1024).toFixed(1)}KB)`);
