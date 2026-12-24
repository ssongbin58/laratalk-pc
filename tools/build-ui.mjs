// public/index.html 생성기 (개발용 — 배포본에는 필요 없다)
// tools/estimate-base.html 에 보존한 견적 화면의 CSS·화면·기능을 가져오고,
// '라라 채팅'(GitHub 동기화) 탭 자리를 '💬 라라 대화'(피클 실시간)로 바꿔 붙인다.
// 넓은 화면에서는 왼쪽 대화 / 오른쪽 안내·비교·답문의의 2단으로 배치한다.
//   node tools/build-ui.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');
// Keep the estimate source in this project so a fresh checkout builds offline.
const SRC = path.join(HERE, 'estimate-base.html');

const src = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');
const readPartial = (name) => fs.readFileSync(path.join(HERE, name), 'utf8');

function between(text, startMark, endMark) {
  const a = text.indexOf(startMark);
  if (a === -1) throw new Error('시작 표시를 찾지 못했습니다: ' + startMark);
  const b = endMark ? text.indexOf(endMark, a) : text.length;
  if (b === -1) throw new Error('끝 표시를 찾지 못했습니다: ' + endMark);
  return text.slice(a, b);
}

const css = between(src, '<style>', '</style>').replace(/^<style>\s*/, '').replace(/\s*$/, '');
let carCard = between(src, '<!-- Car Strip -->', '<!-- View Switcher -->').trim();
// 📸 새 견적서 사진 버튼은 원래 피클 앱(미니앱)에서만 뜻이 있는 prompt: 링크다.
// 라라톡 PC(윈도우 브라우저)에서는 눌러도 아무 일이 없으므로, partial-chat.js 가 이 버튼만
// 골라 '사진 고르기 → 문구 채우기'로 받도록 표시를 달아 둔다(버튼 문구가 바뀌어도 계속 찾는다).
const pickEstimateAnchor = /<a\b[^>]*class="btn-prompt"[^>]*href="prompt:[^"]*견적서[^"]*"[^>]*>/;
if (!pickEstimateAnchor.test(carCard)) throw new Error('📸 새 견적서 사진 버튼을 찾지 못했습니다');
carCard = carCard.replace(pickEstimateAnchor, (tag) =>
  tag.includes('data-action=') ? tag : tag.replace('<a ', '<a data-action="pick-estimate" '),
);
if (!carCard.includes('data-action="pick-estimate"')) throw new Error('견적서 사진 버튼 표시를 달지 못했습니다');
const views = between(src, '<!-- SINGLE VIEW -->', '<!-- LARA CHAT VIEW -->').trim();
const modal = between(src, '<!-- Add Car Modal -->', '<canvas id="exportCanvas"').trim();
// 끝 표시를 `</div>` 앞에서 끊으면 토스트(<div class="toast">)가 닫히지 않아
// 뒤따르는 모달·스크립트가 토스트 안으로 들어간다(showToast 가 지워 버린다). 닫는 태그까지 가져온다.
const tail = between(src, '<canvas id="exportCanvas"', '\n\n<script>').trim();
if (!/<div class="toast" id="toast"><\/div>/.test(tail)) throw new Error('토스트 상자가 제대로 닫히지 않았습니다');
let estjs = between(src, 'const DEFAULT_CARS = [', '</script>');

// ── 기존 스크립트에서 탭 이름만 새 구성에 맞춘다 ─────────────────────────────
// 첫 화면은 지휘소(home). 예전 판의 'chat'·'single' 기본값이 남아 있어도 허용 목록으로 맞춘다.
const ccViewInit = 'let currentView = (() => { try { const v = sessionStorage.getItem("est_view"); if (["home","leads","marketing","shari","archive","tools","single","compare","reply","doublepick","mileage","care","chat","codex"].includes(v)) return v; } catch {} return "home"; })();';
if (/let currentView = sessionStorage\.getItem\("est_view"\) \|\| "single";/.test(estjs)) {
  estjs = estjs.replace('let currentView = sessionStorage.getItem("est_view") || "single";', ccViewInit);
} else if (/let currentView = \(\(\) => \{[\s\S]*?\}\)\(\);/.test(estjs)) {
  estjs = estjs.replace(/let currentView = \(\(\) => \{[\s\S]*?\}\)\(\);/, ccViewInit);
} else {
  throw new Error('currentView 초기화 코드를 찾지 못했습니다');
}
if (!estjs.includes('return "home"; })();')) throw new Error('지휘소 첫 화면(currentView=home)이 연결되지 않았습니다');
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
if (!estjs.includes('tabChat') || !estjs.includes('chatView')) throw new Error('대화 탭 연결이 없습니다');
// 잘라낸 구간 뒤에 있던 초기 실행 두 줄은 여기서 다시 붙인다(대화 초기화는 chat 스크립트가 맡는다).
estjs = estjs.replace(/\s*loadReplyState\(\);\s*renderAll\(\);\s*$/, '').trimEnd() + '\n\nloadReplyState();\nrenderAll();\n';

const chatJs = readPartial('partial-chat.js');
const careJs = readPartial('partial-care.js');
const dashJs = readPartial('partial-dashboard.js');
const cardJs = readPartial('partial-card.js');
const codexJs = readPartial('partial-codex.js');
const cssShell = readPartial('partial-shell.css');
const cssExtra = readPartial('partial-css-extra.css');
const cssDash = readPartial('partial-dashboard.css');
const cssCodex = readPartial('partial-codex.css');
const cssCare = readPartial('partial-care.css');
const cssEstStudio = readPartial('partial-est-studio.css');

// ── 글자 굵기 정돈 ──────────────────────────────────────────────────────────
// 웹폰트(Pretendard Variable)가 없을 때 윈도우는 맑은 고딕으로 떨어지는데, 이 폰트에는
// 굵은 자리가 하나뿐이라 font-weight 800·900 이 뻥튀기(가짜 볼드)로 뭉개져 보인다.
// 그래서 화면 CSS 의 800·900 은 700 으로 맞춘다(계층은 600·700 으로 유지).
const capWeights = (s) => s.replace(/font-weight:\s*(800|900)\b/g, 'font-weight: 700');
const cssAll = capWeights([css, cssShell, cssExtra, cssDash, cssCodex, cssCare, cssEstStudio, readPartial('partial-command.css')].join('\n'));
if (/font-weight:\s*(800|900)\b/.test(cssAll)) throw new Error('굵기 정리가 덜 됐습니다');

// ── 개인 연락처는 코드에 넣지 않는다 ────────────────────────────────────────
// 안내표 이미지 아래·답문의 서명의 전화번호·이메일은 tools/partial-card.js 가
// 이 PC 브라우저(localStorage)에서 읽어 넣는다. 공개 저장소에는 남기지 않는다.
const cardFoot = '현대자동차 어등대리점  |  김성빈 카마스터';
estjs = estjs
  .replace('lines.push(`010-6279-1680`);', "{ const ph = window.LaraCard ? LaraCard.phone() : ''; if (ph) lines.push(ph); }")
  .replace(
    /ctx\.fillText\("현대자동차 어등대리점  \|  김성빈 카마스터[^"]*", 56, y \+ 10\);/,
    `ctx.fillText(window.LaraCard ? LaraCard.footer(${JSON.stringify(cardFoot)}) : ${JSON.stringify(cardFoot)}, 56, y + 10);`,
  )
  .replace(/Pretendard, sans-serif/g, "'Pretendard Variable', Pretendard, 'Malgun Gothic', sans-serif");
if (!estjs.includes('LaraCard.footer')) throw new Error('명함 연결이 없습니다');
if (/01\d-?\d{3,4}-?\d{4}/.test(estjs)) throw new Error('전화번호가 코드에 남아 있습니다');

const header = `<!DOCTYPE html>
<html lang="ko" data-wide>
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<title>RaraTalk PC · 라라톡 PC</title>
<meta name="theme-color" content="#FAF7F0">
<meta name="color-scheme" content="light">
<!-- 라라랜드 가족 일러스트 아이콘 (assets 폴더 — server.mjs 가 내보낸다) -->
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png">
<link rel="icon" type="image/png" sizes="512x512" href="/icon-512.png">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<link rel="icon" type="image/svg+xml" href="/command-icon.svg" sizes="any">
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
        <b>RaraTalk · 라라톡</b>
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

      <!-- 📁 작업 보관함 — 보관한 말풍선·카드·직접 쓴 작업 (이 PC 데이터 폴더 work-archive.json) -->
      <div class="arch" id="archBar" aria-label="작업 보관함">
        <div class="arch-top">
          <span class="arch-title">📁 작업 보관함</span>
          <span class="arch-count" id="archCount">0</span>
          <button class="arch-new-btn" id="archNewBtn" data-act="arch-form" type="button" title="제목·내용을 적어 직접 보관" aria-expanded="false">＋ 새 작업</button>
        </div>
        <div class="arch-list" id="archList"><div class="arch-empty">불러오는 중…</div></div>
        <div class="arch-form" id="archForm" hidden>
          <input id="archTitle" maxlength="120" autocomplete="off" spellcheck="false" placeholder="제목 (비우면 첫 줄로)" aria-label="작업 제목">
          <textarea id="archBody" rows="5" maxlength="20000" placeholder="내용을 붙여넣거나 적어 두세요" aria-label="작업 내용"></textarea>
          <div class="dash-add-actions">
            <button data-act="arch-cancel" type="button" class="dash-cancel">닫기</button>
            <button data-act="arch-save-new" type="button" title="보관함에 담기">보관</button>
          </div>
        </div>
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

    <!-- 좁은 화면(<900px)에서만 보이는 위 5탭 -->
    <div class="view-tabs">
      <button id="tabChat" class="active" onclick="setView('chat')">💬 라라 대화</button>
      <button id="tabSingle" onclick="setView('single')">📄 단일 안내</button>
      <button id="tabCompare" onclick="setView('compare')">⚖️ 차종 비교</button>
      <button id="tabReply" onclick="setView('reply')">✉️ 답문의</button>
      <button id="tabCare" onclick="setView('care')">📋 안부·고객</button>
      <button id="tabCodex" onclick="setView('codex')">🛠️ PC 작업</button>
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
              <button class="icon-btn program-update-btn" id="programUpdateBtn" onclick="laraUpdateAndReload()" title="GitHub에서 최신 업데이트를 받고 새로고침" aria-label="업데이트 확인" type="button">🔄 업데이트</button>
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
            <button id="dtabCare" onclick="setView('care')">📋 안부·고객</button>
            <button id="dtabCodex" onclick="setView('codex')">🛠️ PC 작업</button>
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

        <!-- 🛠️ PC 작업(코덱스) — 이 PC의 Codex CLI 에게 일을 시킨다 -->
        <section class="codex-view hidden" id="codexView" aria-label="PC 작업(코덱스)">
          <div class="cx-bar">
            <span class="cx-badge" id="cxBadge" data-state="checking"><i></i><span id="cxBadgeText">코덱스 확인 중…</span></span>
            <span class="cx-path" id="cxPath"></span>
            <button class="cx-mini" id="cxClearAll" type="button" onclick="cxClearHistory()" title="지난 지시·결과를 지웁니다(지금 턴은 남깁니다)" hidden>🧹 지난 내역</button>
            <button class="cx-mini" id="cxRecheck" type="button" onclick="cxRefresh(true)" title="설치·로그인 상태를 다시 확인">↻ 다시 확인</button>
          </div>

          <div class="cx-body" id="cxBody">
            <!-- 설치가 필요할 때만 보이는 안내 -->
            <div class="cx-guide" id="cxGuide" hidden>
              <b>이 PC에 코덱스(Codex CLI)를 연결하면 여기서 바로 일을 맡길 수 있어요</b>
              <ol id="cxGuideList"></ol>
              <button class="cx-mini" type="button" onclick="cxCopyGuide()">📋 안내 복사</button>
            </div>

            <!-- 지난 지시-결과 턴 (위로 쌓인다) -->
            <div class="cx-thread" id="cxThread" hidden></div>

            <div class="cx-empty" id="cxEmpty">
              <b>코덱스에게 이 폴더에서 할 일을 지시해 보세요</b>
              <p>지시한 내용은 대화처럼 위로 쌓이고, 그 아래에 코덱스가 일한 로그와 결과가 이어집니다. 다음 지시는 아래 입력칸에 그대로 이어서 쓰면 됩니다.</p>
            </div>

            <!-- 지금 턴: 방금 지시한 말풍선 + 실행 로그 + 결과 -->
            <div class="cx-turn" id="cxTurn" hidden>
              <div class="cx-said" id="cxSaid">
                <div class="cx-said-head"><span class="cx-said-who">🗣 지시</span><span class="cx-said-meta" id="cxSaidMeta"></span></div>
                <div class="cx-said-body" id="cxSaidBody"></div>
              </div>

              <div class="cx-logwrap" id="cxLogWrap" hidden>
                <div class="cx-loghead">
                  <span id="cxJobTitle">작업 로그</span>
                  <span class="cx-timer" id="cxTimer"></span>
                  <span class="cx-spacer"></span>
                  <button class="cx-mini" type="button" onclick="cxCopyLog()">📋 로그 복사</button>
                  <button class="cx-mini" type="button" onclick="cxClearLog()">로그 지우기</button>
                </div>
                <div class="cx-log" id="cxLog" role="log" aria-live="polite"></div>
              </div>

              <div class="cx-result" id="cxResult" hidden>
                <div class="cx-result-head"><b id="cxResultTitle">결과</b><span id="cxResultMeta"></span></div>
                <pre class="cx-final" id="cxResultBody"></pre>
                <div class="cx-result-actions">
                  <button class="btn-primary" type="button" onclick="cxSendToLara(false)">➡️ 라라에게 전달</button>
                  <button class="btn-secondary" type="button" onclick="cxSendToLara(true)">바로 보내기</button>
                  <button class="btn-secondary" type="button" onclick="cxCopyResult()">📋 복사</button>
                </div>
              </div>
            </div>
          </div>

          <div class="cx-work-status" id="cxWorkStatus" data-state="idle" role="status" aria-live="polite" aria-atomic="true">코덱스 작업 대기 중</div>

          <!-- 지시 입력칸(대화 입력창처럼 화면 아래에 고정) -->
          <div class="cx-setup" id="cxSetup">
              <div class="cx-folder-line">
                <label class="cx-label cx-label-inline" for="cxFolder">작업 폴더</label>
                <input id="cxFolder" type="text" spellcheck="false" autocomplete="off" placeholder="C:\\ev-build">
              </div>
              <div class="cx-chipbar">
                <div class="cx-chips" id="cxQuick"></div>
                <div class="cx-chips" id="cxRecent"></div>
              </div>

              <label class="cx-label" for="cxPrompt" style="margin-top:8px">지시 내용 <span>— Enter 실행 · Shift+Enter 줄바꿈</span></label>
              <textarea id="cxPrompt" rows="3" placeholder="예) 이 폴더의 index.html 에서 글자만 조금 크게 바꿔 줘. 커밋은 하지 말고 바뀐 파일만 알려 줘."></textarea>

              <div class="cx-actions">
                <div class="mode-pill cx-scope" role="group" aria-label="작업 범위">
                  <button type="button" id="cxScopeEdit" class="active" onclick="cxScope('edit')">폴더 안 수정</button>
                  <button type="button" id="cxScopeRead" onclick="cxScope('read')">읽기만</button>
                </div>
                <span class="cx-spacer"></span>
                <button class="btn-secondary" id="cxStopBtn" type="button" onclick="cxStop()" disabled>■ 중지</button>
                <button class="btn-primary" id="cxRunBtn" type="button" onclick="cxRun()">▶ 실행</button>
              </div>
              <p class="cx-note" id="cxScopeNote" title="이 폴더 안의 파일만 고칩니다. 폴더 밖 파일·윈도우 설정은 건드리지 않아요.">이 폴더 안의 파일만 고칩니다. 폴더 밖 파일·윈도우 설정은 건드리지 않아요.</p>
          </div>
        </section>

        <!-- 📋 안부·고객 — 고객관리센터(customer.db)를 읽기만 해서 명단·문구를 보여 준다 -->
        <section class="care-view hidden" id="careView" aria-label="안부·고객">
          <div class="care-bar">
            <span class="care-badge" id="careBadge" data-state="idle"><i></i><span id="careBadgeText">안부 명단 대기</span></span>
            <span class="care-path" id="carePath" title="고객관리센터 DB 경로"></span>
            <div class="care-range" id="careRange" role="group" aria-label="앞으로 볼 기간">
              <button type="button" data-days="0" onclick="careSetDays(0)">오늘</button>
              <button type="button" data-days="3" onclick="careSetDays(3)">3일</button>
              <button type="button" data-days="7" onclick="careSetDays(7)">7일</button>
            </div>
            <button class="care-mini" id="careRefreshBtn" type="button" onclick="careRefresh(true)" title="고객관리센터 자료를 다시 읽습니다">🔄 새로고침</button>
          </div>
          <div class="care-body" id="careBody">
            <p class="care-note"><b>이 화면에서는 문자를 보내지 않아요.</b> 성빈 님 폰(0원 문자)으로 보내기 쉽게 문구와 번호만 정리해 드립니다 — [📋 문구 복사] 후 폰에 붙여넣거나 [폰 문자]로 넘기세요.</p>
            <div class="care-search" id="careSearch" hidden>
              <label class="care-search-label" for="careQuery">🔎 고객 빠른 검색</label>
              <div class="care-search-row">
                <input id="careQuery" type="search" autocomplete="off" spellcheck="false" placeholder="이름 · 전화번호 · 차종 (예: 김성, 6279, 그랜저)" oninput="careSearchInput()">
                <button class="care-mini" type="button" onclick="careSearchNow()">검색</button>
              </div>
              <div class="care-search-out" id="careSearchOut"></div>
            </div>
            <div class="care-plans" id="carePlans">
              <div class="care-empty"><b>안부 명단을 불러오는 중…</b>고객관리센터 자료를 읽고 있어요.</div>
            </div>
          </div>
        </section>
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

<!-- 📁 작업 보관함 — 보관한 작업을 크게 읽고 복사한다 -->
<div class="conn-modal arch-viewer" id="archViewer" role="dialog" aria-modal="true" aria-labelledby="archViewTitle">
  <div class="conn-card arch-card">
    <div class="conn-card-head">
      <b id="archViewTitle">작업 보관함</b>
      <button class="conn-x" type="button" data-act="arch-close" aria-label="닫기">✕</button>
    </div>
    <div class="arch-view-meta" id="archViewMeta"></div>
    <div class="arch-view-body md" id="archViewBody" tabindex="0"></div>
    <div class="arch-view-acts" id="archViewActs">
      <button class="btn-primary" type="button" data-act="arch-copy">📋 복사</button>
      <button class="btn-secondary" type="button" data-act="arch-edit">✏️ 고치기</button>
      <button class="btn-secondary" type="button" data-act="arch-del-view">🗑 보관함에서 지우기</button>
      <button class="btn-secondary" type="button" data-act="arch-close">닫기</button>
    </div>
    <div class="arch-edit-form" id="archEditForm" hidden>
      <label>제목<input id="archEditTitle" maxlength="120" autocomplete="off" spellcheck="false"></label>
      <label>내용<textarea id="archEditBody" rows="12" maxlength="20000"></textarea></label>
      <div class="arch-edit-acts">
        <button class="btn-primary" type="button" data-act="arch-save-edit">저장</button>
        <button class="btn-secondary" type="button" data-act="arch-cancel-edit">취소</button>
      </div>
    </div>
  </div>
</div>

<script src="lara-paths.js"></script>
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
${careJs}
</script>
<script>
${codexJs}
</script>
<script>
${dashJs}
</script>
<script>
const CC_TEMPLATE = ${JSON.stringify(readPartial('command-center.html'))};
${readPartial('partial-command.js')}
</script>
</body>
</html>
`;

const out = path.join(APP, 'public', 'index.html');
fs.writeFileSync(out, header, 'utf8');
console.log('생성:', out, `(${(Buffer.byteLength(header) / 1024).toFixed(1)}KB)`);
