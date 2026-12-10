/* 라라가 말풍선에 적은 파일 경로를 화면에 띄울 수 있는 주소로 바꾼다.
   - 화면(partial-chat.js)과 서버(server.mjs)가 **같은 규칙**을 쓴다. 규칙이 둘로 갈라지면
     한쪽만 막혀서 사진이 깨지는 일이 다시 생긴다.
   - 라라는 워크스페이스의 여러 폴더에 그림·파일을 만든다
     (downloads/lao.png, work/…/shot.png, browser/….png, sheets/….png).
   - 피클은 라라가 답장에 적은 경로를 첨부로 저장하고 그 경로를 메시지의
     `inline_images`·`inline_files`(적힌 경로 → 저장된 `attachments/…` 경로)에 적어 준다.
     폰 앱과 피클 데스크톱이 그 표로 그림을 띄우므로, 여기서도 **먼저 그 표를 본다**.
   - 표에 없는 경로는 워크스페이스 상대경로 그대로 중계한다(피클이 그 경로를 못 주면 그림이
     비는 것은 전과 같다 — 다만 서버가 막아 400 이 되던 일은 없어진다).
   - 안전 경계: `..`(폴더 밖), 절대경로(/ · C:), `http:` 같은 스킴, 빈 경로, 제어문자,
     역슬래시는 언제나 거절한다. 허용하는 첫 폴더도 아래 ROOTS 로 못 박는다. */

(function (root, factory) {
  'use strict';
  var api = factory();
  // Node(server.mjs 의 import)와 브라우저 양쪽에서 같은 파일을 쓴다.
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.LaraPaths = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** 그림·파일을 띄울 수 있는 워크스페이스 폴더. 여기 없는 폴더(memory/ · handoffs/ 등)는 막는다. */
  var ROOTS = ['attachments/', 'downloads/', 'work/', 'browser/', 'sheets/'];
  var MAX_LEN = 400;
  var IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i;

  /** 경로 한 줄을 검사해 안전하면 그대로, 아니면 '' 을 돌려준다(다듬지 않는다). */
  function safePath(raw) {
    if (raw == null) return '';
    var s = String(raw).trim();
    if (!s || s.length > MAX_LEN) return '';
    if (/[\u0000-\u001f\u007f]/.test(s)) return '';
    if (s.indexOf('\\') >= 0) return '';
    while (s.indexOf('./') === 0) s = s.slice(2);
    if (!s || s.charAt(0) === '/') return '';
    if (/^[A-Za-z]:/.test(s)) return '';
    if (/^[A-Za-z][A-Za-z0-9+.\-]*:/.test(s)) return ''; // http: · file: · javascript: …
    var segs = s.split('/');
    for (var i = 0; i < segs.length; i++) {
      var seg = segs[i];
      if (!seg || seg === '.' || seg === '..') return '';
    }
    for (var r = 0; r < ROOTS.length; r++) {
      if (s.indexOf(ROOTS[r]) === 0) return s;
    }
    return '';
  }

  /** 안전한 경로 → 이 PC 서버의 중계 주소. 안전하지 않으면 ''. */
  function url(path) {
    var safe = safePath(path);
    return safe ? '/api/local/attachment?path=' + encodeURIComponent(safe) : '';
  }

  function isImage(path) {
    return IMAGE_EXT.test(String(path || ''));
  }

  /** 메시지의 `inline_images`·`inline_files` 를 하나의 표(적힌 경로 → 저장된 경로)로 합친다. */
  function inlineMap(m) {
    var out = {};
    if (!m || typeof m !== 'object') return out;
    var keys = ['inline_images', 'inline_files'];
    for (var k = 0; k < keys.length; k++) {
      var src = m[keys[k]];
      if (!src || typeof src !== 'object') continue;
      for (var alias in src) {
        if (!Object.prototype.hasOwnProperty.call(src, alias)) continue;
        var target = src[alias];
        if (typeof target === 'string' && target) out[alias] = target;
      }
    }
    return out;
  }

  function percentDecode(s) {
    try {
      return decodeURIComponent(s);
    } catch (e) {
      return '';
    }
  }

  /**
   * 메시지 하나에 맞는 resolveUrl 함수를 만든다.
   * 마크다운의 `![](downloads/x.png)` · `[보고서](downloads/x.pdf)` 가 이 함수를 거친다.
   */
  function resolver(m) {
    var map = inlineMap(m);
    return function (raw) {
      var s = raw == null ? '' : String(raw).trim();
      if (!s) return '';
      if (/^attachment:/i.test(s)) s = s.slice('attachment:'.length);
      var mapped = map[s];
      if (!mapped && s.indexOf('%') >= 0) {
        var decoded = percentDecode(s);
        if (decoded) mapped = map[decoded];
      }
      var u = url(mapped || s);
      if (!u && mapped) u = url(s);
      return u;
    };
  }

  /** 답장에 적힌 그림 중 표에 올라온 것들 — 본문에 그려지지 않은 그림을 따로 띄울 때 쓴다. */
  function inlineImages(m) {
    var out = [];
    if (!m || typeof m !== 'object' || !m.inline_images || typeof m.inline_images !== 'object') return out;
    for (var alias in m.inline_images) {
      if (!Object.prototype.hasOwnProperty.call(m.inline_images, alias)) continue;
      var path = safePath(m.inline_images[alias]);
      if (path && isImage(path)) out.push({ alias: alias, path: path });
    }
    return out;
  }

  /** 답장에 적힌 문서(PDF·표·글) 중 표에 올라온 것들. */
  function inlineDocs(m) {
    var out = [];
    if (!m || typeof m !== 'object' || !m.inline_files || typeof m.inline_files !== 'object') return out;
    for (var alias in m.inline_files) {
      if (!Object.prototype.hasOwnProperty.call(m.inline_files, alias)) continue;
      var path = safePath(m.inline_files[alias]);
      if (path && !isImage(path)) out.push({ alias: alias, path: path });
    }
    return out;
  }

  return {
    ROOTS: ROOTS,
    MAX_LEN: MAX_LEN,
    safePath: safePath,
    url: url,
    isImage: isImage,
    inlineMap: inlineMap,
    resolver: resolver,
    inlineImages: inlineImages,
    inlineDocs: inlineDocs,
  };
});
