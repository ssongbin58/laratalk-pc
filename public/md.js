/* 라라 대화 말풍선용 가벼운 마크다운 렌더러.
   - HTML 은 먼저 전부 이스케이프한 뒤 마크다운만 적용한다(스크립트 주입 차단).
   - 링크는 http(s) 와 resolveUrl 이 돌려준 내부 주소만 허용한다. */
(function (root) {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function safeUrl(raw, resolveUrl) {
    var u = String(raw == null ? '' : raw).trim();
    if (/^https?:\/\/[^\s]+$/i.test(u)) return u;
    if (/^\/api\/[^\s]*$/.test(u)) return u;
    if (typeof resolveUrl === 'function') {
      var r = resolveUrl(u);
      if (r && /^(\/|https?:\/\/)/i.test(r)) return r;
    }
    return '';
  }

  // 주소에 괄호가 하나 들어간 경우(javascript:alert(1) 같은 것)까지 한 번에 잡는다
  var URL_PART = '([^()\\s]*(?:\\([^()\\s]*\\)[^()\\s]*)*)';

  function inline(text, resolveUrl) {
    var s = esc(text);
    s = s.replace(new RegExp('!\\[([^\\]]*)\\]\\(' + URL_PART + '\\)', 'g'), function (m, alt, url) {
      var u = safeUrl(url, resolveUrl);
      if (!u) return m;
      return '<img class="md-img" src="' + esc(u) + '" alt="' + esc(alt) + '" loading="lazy" referrerpolicy="no-referrer">';
    });
    s = s.replace(new RegExp('\\[([^\\]]+)\\]\\(' + URL_PART + '\\)', 'g'), function (m, label, url) {
      var u = safeUrl(url, resolveUrl);
      if (!u) return label;
      var ext = /^https?:/i.test(u) ? ' target="_blank" rel="noopener noreferrer"' : '';
      return '<a href="' + esc(u) + '"' + ext + '>' + label + '</a>';
    });
    s = s.replace(/`([^`\n]+)`/g, function (m, code) {
      return '<code>' + code + '</code>';
    });
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:]|$)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:]|$)/g, '$1<em>$2</em>');
    return s;
  }

  /* ```card 블록 — 코드 상자 대신 깔끔한 카드로.
     ## 제목 / ### 부제 / - **라벨** 값 / > 안내 / [라벨](https://…) / [라벨](prompt:…) */
  var CARD_LINK = /^(?:[-*•]\s+)?\[([^\]]+)\]\(([^)]+)\)$/;
  var CARD_ROW = /^[-*•]\s+\*\*([^*]+)\*\*\s*[:：]?\s*(.*)$/;

  function renderCard(lines, resolveUrl) {
    var blocks = [];
    var para = [];
    var list = null;

    function flushPara() {
      if (!para.length) return;
      blocks.push('<p class="mc-p">' + para.join('<br>') + '</p>');
      para = [];
    }
    function flushList() {
      if (!list) return;
      var items = list.items
        .map(function (t) {
          return '<li>' + t + '</li>';
        })
        .join('');
      // 번호 목록은 원문 숫자(2., 3. …)에서 다시 시작할 수 있게 start 를 남긴다.
      var startAttr = list.type === 'ol' && list.start && list.start !== 1 ? ' start="' + list.start + '"' : '';
      blocks.push('<' + list.type + startAttr + ' class="mc-list">' + items + '</' + list.type + '>');
      list = null;
    }

    for (var i = 0; i < lines.length; i++) {
      var t = String(lines[i] || '').trim();
      if (!t) {
        flushPara();
        flushList();
        continue;
      }
      var h = /^(#{1,6})\s+(.*)$/.exec(t);
      if (h) {
        flushPara();
        flushList();
        blocks.push('<div class="' + (h[1].length <= 2 ? 'mc-title' : 'mc-sub') + '">' + inline(h[2], resolveUrl) + '</div>');
        continue;
      }
      var q = /^>\s?(.*)$/.exec(t);
      if (q) {
        flushPara();
        flushList();
        blocks.push('<div class="mc-note">' + inline(q[1], resolveUrl) + '</div>');
        continue;
      }
      // 링크·프롬프트 버튼은 목록 기호가 붙어 있어도 한 줄짜리 버튼으로 본다.
      var lk = CARD_LINK.exec(t);
      if (lk) {
        flushPara();
        flushList();
        var label = inline(lk[1], resolveUrl);
        var url = lk[2].trim();
        var pm = /^prompt(!?):\s*([\s\S]*)$/.exec(url);
        if (pm) {
          // prompt: 는 입력창에 넣어 주고, prompt!: 는 바로 보낸다.
          blocks.push(
            '<button type="button" class="mc-btn" data-prompt="' + esc(pm[2]) + '" data-prompt-send="' + (pm[1] ? '1' : '0') + '">' + label + '</button>',
          );
          continue;
        }
        var u = safeUrl(url, resolveUrl);
        if (u) {
          blocks.push(
            '<a class="mc-link" href="' + esc(u) + '"' + (/^https?:/i.test(u) ? ' target="_blank" rel="noopener noreferrer"' : '') + '>' + label + '</a>',
          );
        } else {
          blocks.push('<div class="mc-row"><span class="mc-val">' + label + '</span></div>');
        }
        continue;
      }
      var row = CARD_ROW.exec(t);
      if (row) {
        flushPara();
        flushList();
        blocks.push(
          '<div class="mc-row"><span class="mc-label">' + inline(row[1], resolveUrl) + '</span>' +
            '<span class="mc-val">' + inline(row[2], resolveUrl) + '</span></div>',
        );
        continue;
      }
      var ol = /^(\d+)[.)]\s+(.*)$/.exec(t);
      var ul = /^[-*•]\s+(.*)$/.exec(t);
      if (ol || ul) {
        flushPara();
        var type = ol ? 'ol' : 'ul';
        var num = ol ? parseInt(ol[1], 10) : 0;
        // 번호가 이어지지 않으면(2. → 5.) 새 목록으로 끊어 원문 숫자를 지킨다.
        if (list && (list.type !== type || (type === 'ol' && num && list.next != null && num !== list.next))) flushList();
        if (!list) list = { type: type, items: [], start: type === 'ol' ? num : 0, next: type === 'ol' ? num : 0 };
        list.items.push(inline(ol ? ol[2] : ul[1], resolveUrl));
        if (type === 'ol') list.next = num + 1;
        continue;
      }
      flushList();
      para.push(inline(t, resolveUrl));
    }
    flushPara();
    flushList();
    return '<div class="msg-card">' + blocks.join('') + '</div>';
  }

  function render(text, opts) {
    opts = opts || {};
    var resolveUrl = opts.resolveUrl || null;
    var src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    var lines = src.split('\n');
    var out = [];
    var para = [];
    var list = null;

    function flushPara() {
      if (!para.length) return;
      out.push('<p>' + para.map(function (l) { return inline(l, resolveUrl); }).join('<br>') + '</p>');
      para = [];
    }
    function flushList() {
      if (!list) return;
      var items = list.items.map(function (li) { return '<li>' + inline(li, resolveUrl) + '</li>'; }).join('');
      // 문단이 끼어 목록이 끊겨도 원문 숫자(2., 3. …)부터 다시 세도록 start 를 붙인다.
      var startAttr = list.type === 'ol' && list.start && list.start !== 1 ? ' start="' + list.start + '"' : '';
      out.push('<' + list.type + startAttr + '>' + items + '</' + list.type + '>');
      list = null;
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var fence = /^\s*(`{3,})\s*([A-Za-z0-9_!+-]*)\s*$/.exec(line);
      if (fence) {
        flushPara();
        flushList();
        var ticks = fence[1].length;
        var info = (fence[2] || '').toLowerCase();
        var closer = new RegExp('^\\s*`{' + ticks + ',}\\s*$');
        var buf = [];
        i++;
        while (i < lines.length && !closer.test(lines[i])) {
          buf.push(lines[i]);
          i++;
        }
        // ```card 는 코드가 아니라 말풍선 안의 카드로 그린다(라라가 보내는 안내·체크리스트).
        out.push(info === 'card' ? renderCard(buf, resolveUrl) : '<pre class="md-pre"><code>' + esc(buf.join('\n')) + '</code></pre>');
        continue;
      }
      if (!line.trim()) {
        flushPara();
        flushList();
        continue;
      }
      var h = /^(#{1,4})\s+(.*)$/.exec(line);
      if (h) {
        flushPara();
        flushList();
        var lvl = Math.min(6, h[1].length + 2);
        out.push('<h' + lvl + ' class="md-h">' + inline(h[2], resolveUrl) + '</h' + lvl + '>');
        continue;
      }
      if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
        flushPara();
        flushList();
        out.push('<hr>');
        continue;
      }
      var bq = /^\s*&gt;\s?(.*)$/.exec(line) || /^\s*>\s?(.*)$/.exec(line);
      if (bq) {
        flushPara();
        flushList();
        var quote = [bq[1]];
        i++;
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          quote.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        i--;
        out.push('<blockquote>' + quote.map(function (l) { return inline(l, resolveUrl); }).join('<br>') + '</blockquote>');
        continue;
      }
      var ul = /^\s*[-*•]\s+(.*)$/.exec(line);
      var ol = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
      if (ul || ol) {
        flushPara();
        var type = ul ? 'ul' : 'ol';
        var num = ol ? parseInt(ol[1], 10) : 0;
        // 번호가 이어지지 않으면(2. → 5.) 새 목록으로 끊어 원문 숫자를 지킨다.
        if (list && (list.type !== type || (type === 'ol' && num && list.next != null && num !== list.next))) flushList();
        if (!list) list = { type: type, items: [], start: type === 'ol' ? num : 0, next: type === 'ol' ? num : 0 };
        list.items.push(ul ? ul[1] : ol[2]);
        if (type === 'ol') list.next = num + 1;
        continue;
      }
      flushList();
      para.push(line);
    }
    flushPara();
    flushList();
    return out.join('');
  }

  var api = { render: render, esc: esc };
  root.LaraMD = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
