// 피클 캐릭터 API 클라이언트 (비공식 — 피클 iOS 앱이 실제로 주고받는 요청을 그대로 흉내 낸다).
// openpickle 의 crates/openpickle-api/src/client.rs 와 같은 헤더·경로·바디를 쓴다.
//   로그인 세션: 5분짜리 액세스 토큰 + 회전하는 리프레시 토큰(7일). 쓴 리프레시 토큰은 즉시 소모된다.

import { randomUUID } from 'node:crypto';
import { SseParser } from './sse.mjs';

export const DEFAULT_BASE_URL = 'https://character-api-prod.picklemem.com';

const APP_VERSION = '1.1.19';
const APP_BUILD = '202611071128';
const USER_AGENT = 'Pickle/202611071128 CFNetwork/3860.700.1 Darwin/25.6.0';

// ── 첨부 파일 한도 (openpickle attachment.rs 와 같은 가정값) ──────────────────
export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const ATTACHMENT_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  // 압축·코드 파일 — 코드는 피클이 가장 확실히 받는 text/plain 으로 올린다.
  zip: 'application/zip',
  js: 'text/plain',
  mjs: 'text/plain',
  ts: 'text/plain',
  py: 'text/plain',
  json: 'text/plain',
  jsonl: 'text/plain',
  html: 'text/plain',
  css: 'text/plain',
  bat: 'text/plain',
  sh: 'text/plain',
  log: 'text/plain',
};

/** 첨부로 받는 확장자 목록(화면의 파일 선택 상자·안내에도 같은 목록을 쓴다). */
export const ATTACHMENT_EXTENSIONS = Object.keys(ATTACHMENT_TYPES);

/** 파일 이름의 확장자로 MIME 형식을 정한다(대소문자 무시). 받지 않는 형식이면 null. */
export function attachmentMime(name) {
  const s = String(name || '');
  const dot = s.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = s.slice(dot + 1).toLowerCase();
  return ATTACHMENT_TYPES[ext] || null;
}

/** 그림인지 문서인지 — 화면에서 미리보기를 고르는 데 쓴다. */
export function attachmentKind(mime) {
  return String(mime || '').startsWith('image/') ? 'image' : 'file';
}

export class PickleError extends Error {
  constructor(message, { status = 0, detail = '', path = '' } = {}) {
    super(message);
    this.name = 'PickleError';
    this.status = status;
    this.detail = detail;
    this.path = path;
  }
  get signedOut() {
    return (
      this.status === 401 &&
      (this.detail === 'session_not_found' ||
        this.detail === 'unauthenticated' ||
        this.detail === 'invalid_session' ||
        this.detail === 'token_expired')
    );
  }
  get tokenExpired() {
    return this.status === 401 && this.detail === 'token_expired';
  }
}

/** JWT 의 payload 를 읽어 exp(초)만 본다. 서명 검증은 서버 몫이고, 여기서는 만료 시각만 안다. */
export function decodeJwtExp(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return 0;
    const json = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return Number(json.exp) || 0;
  } catch {
    return 0;
  }
}

function enc(value) {
  return encodeURIComponent(String(value));
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

export class PickleApi {
  /**
   * @param {{baseUrl?: string, loginSessionToken?: string, accessToken?: string, onRotate?: (r:{login_session_token:string, login_session_jwt:string, expires_at?:string})=>void, log?: (...a:any[])=>void}} opts
   */
  constructor(opts = {}) {
    this.baseUrl = String(opts.baseUrl || process.env.LARATALK_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.loginSessionToken = opts.loginSessionToken || '';
    this.access = opts.accessToken ? { token: opts.accessToken, exp: decodeJwtExp(opts.accessToken) } : null;
    this.onRotate = opts.onRotate || (() => {});
    this.log = opts.log || (() => {});
    this.launchId = randomUUID().toUpperCase();
    this.deviceId = opts.deviceId || randomUUID().toUpperCase();
    this.refreshing = null;
  }

  appHeaders(auth = true) {
    const h = {
      accept: '*/*',
      'accept-language': 'en-US,en;q=0.9',
      'user-agent': USER_AGENT,
      pragma: 'no-cache',
      'cache-control': 'no-cache',
      'x-client-version': APP_VERSION,
      'x-client-build': APP_BUILD,
      'x-client-launch-id': this.launchId,
      'x-pickle-language': 'en',
      'x-pickle-language-source': 'device_language',
      'x-pickle-device-region': 'KR',
      'x-pickle-store-country-resolved': 'true',
      'x-pickle-storefront-country': 'KOR',
    };
    if (auth && this.access && this.access.token) h.authorization = `Bearer ${this.access.token}`;
    return h;
  }

  /** 앱 식별 헤더 없이 토큰만 — 첨부 업로드·내려받기가 쓰는 모양. */
  baseHeaders() {
    return {
      accept: '*/*',
      'accept-language': 'en-US,en;q=0.9',
      'user-agent': USER_AGENT,
      pragma: 'no-cache',
      'cache-control': 'no-cache',
    };
  }

  signInHeaders() {
    return {
      ...this.appHeaders(false),
      'x-pickle-onboarding-flow': '4',
      'x-pickle-sign-in-flow': '2',
      'x-client-timezone': 'Asia/Seoul',
      'x-client-platform': 'ios',
    };
  }

  hasSession() {
    return !!this.loginSessionToken;
  }

  setAccess(token) {
    this.access = token ? { token, exp: decodeJwtExp(token) } : null;
  }

  /** 지금 쓸 수 있는 액세스 토큰(만료 1분 전이면 미리 새로 받는다). */
  async ensureAccess() {
    if (!this.loginSessionToken) throw new PickleError('로그인이 필요합니다', { status: 401, detail: 'signed_out' });
    if (this.access && this.access.exp - 60 > nowSec()) return this.access.token;
    await this.refresh();
    if (!this.access) throw new PickleError('세션을 갱신하지 못했습니다', { status: 401, detail: 'refresh_failed' });
    return this.access.token;
  }

  /** 리프레시 토큰으로 새 액세스 토큰을 받는다. 같은 순간에 두 번 돌지 않게 하나로 묶는다. */
  async refresh() {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      const path = '/api/login-sessions/refresh';
      let res;
      try {
        res = await fetch(this.baseUrl + path, {
          method: 'POST',
          headers: {
            ...this.signInHeaders(),
            'x-pickle-login-session-rotation': '1',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ login_session_token: this.loginSessionToken }),
          signal: AbortSignal.timeout(120000),
        });
      } catch (e) {
        throw new PickleError(`세션 갱신 요청 실패: ${e.name === 'TimeoutError' ? '시간 초과' : e.message}`, { path });
      }
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {}
      if (!res.ok || !json || !json.login_session_jwt) {
        const detail = (json && (json.detail || json.error)) || '';
        throw new PickleError(`세션 갱신 거부 (HTTP ${res.status}${detail ? ', ' + detail : ''})`, {
          status: res.status,
          detail,
          path,
        });
      }
      // 새 리프레시 토큰부터 저장한다: 방금 쓴 토큰은 이미 소모됐다.
      this.loginSessionToken = json.login_session_token || this.loginSessionToken;
      this.setAccess(json.login_session_jwt);
      try {
        this.onRotate({
          login_session_token: this.loginSessionToken,
          login_session_jwt: json.login_session_jwt,
          expires_at: json.expires_at || '',
        });
      } catch (e) {
        this.log('세션 저장 실패', e && e.message ? e.message : String(e));
      }
      return this.access.token;
    })();
    try {
      return await this.refreshing;
    } finally {
      this.refreshing = null;
    }
  }

  async request(method, path, { body, query, timeoutMs = 30000, auth = true, retry = true, signIn = false } = {}) {
    let url = this.baseUrl + path;
    if (query) {
      const qs = Object.entries(query)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `${enc(k)}=${enc(v)}`)
        .join('&');
      if (qs) url += (url.includes('?') ? '&' : '?') + qs;
    }
    const headers = signIn ? this.signInHeaders() : this.appHeaders(auth);
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth && !signIn) headers.authorization = `Bearer ${await this.ensureAccess()}`;

    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new PickleError(`요청 실패: ${e.name === 'TimeoutError' ? '시간 초과' : e.message}`, { path });
    }
    const text = await res.text();
    if (res.ok) {
      if (!text) return {};
      try {
        return JSON.parse(text);
      } catch {
        return {};
      }
    }
    let detail = '';
    try {
      detail = (JSON.parse(text) || {}).detail || '';
    } catch {}
    const err = new PickleError(`HTTP ${res.status}${detail ? ' ' + detail : ''}`, { status: res.status, detail, path });
    if (retry && auth && !signIn && err.tokenExpired) {
      this.setAccess(null);
      return this.request(method, path, { body, query, timeoutMs, auth, retry: false, signIn });
    }
    throw err;
  }

  /** 카카오 id_token → 피클 로그인 세션 (또는 전화번호 인증 요구) */
  loginWithKakao(idToken) {
    return this.request('POST', '/api/login-sessions', {
      auth: false,
      signIn: true,
      retry: false,
      body: { provider: 'kakao', kind: 'id_token', id_token: idToken },
    });
  }

  // ── 계정 · 방 ──────────────────────────────────────────────────────────────
  sync() {
    return this.request('GET', '/api/sync');
  }

  getProfile() {
    return this.request('GET', '/api/profile', { query: { region: 'KR' } });
  }

  getCharacter() {
    return this.request('GET', '/api/character');
  }

  historyWindow(roomId) {
    return this.request('GET', `/api/rooms/${enc(roomId)}/history`);
  }

  historyPage(roomId, beforeSeq, limit = 250) {
    return this.request('GET', `/api/rooms/${enc(roomId)}/history/page`, { query: { limit, before_seq: beforeSeq } });
  }

  historyDelta(roomId, afterSeq, limit = 500) {
    return this.request('GET', `/api/rooms/${enc(roomId)}/history/delta`, { query: { after_seq: afterSeq, limit } });
  }

  /**
   * 메시지 보내기. client_msg_id 는 앱이 정하고, 같은 id 로 SSE chat 이벤트가 돌아온다.
   * attachments 에는 uploadAttachment 가 돌려준 `attachments/<day>/<file>` 경로를 넘긴다.
   */
  sendText(roomId, text, clientMsgId, attachments = []) {
    const body = { text, client_msg_id: clientMsgId, in_call: false };
    if (Array.isArray(attachments) && attachments.length) body.attachments = attachments;
    return this.request('POST', `/api/rooms/${enc(roomId)}/messages`, { body });
  }

  /** 토큰만 붙이는 요청(첨부 관련). 만료 응답이면 토큰을 버리고 한 번만 다시 시도한다. */
  async bearerRequest(method, path, { body, timeoutMs = 60000, retry = true } = {}) {
    const headers = this.baseHeaders();
    if (body !== undefined) headers['content-type'] = 'application/json';
    headers.authorization = `Bearer ${await this.ensureAccess()}`;
    let res;
    try {
      res = await fetch(this.baseUrl + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new PickleError(`요청 실패: ${e.name === 'TimeoutError' ? '시간 초과' : e.message}`, { path });
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {}
    if (res.ok) return json || {};
    const detail = (json && (json.detail || json.error)) || '';
    const err = new PickleError(`HTTP ${res.status}${detail ? ' ' + detail : ''}`, { status: res.status, detail, path });
    if (retry && err.tokenExpired) {
      this.setAccess(null);
      return this.bearerRequest(method, path, { body, timeoutMs, retry: false });
    }
    throw err;
  }

  /**
   * POST /api/attachments?filename=&upload_id= — 파일 하나를 본문 그대로 올린다.
   * iOS 가 단일 완료 업로드에 쓰는 재개 헤더를 그대로 붙인다. 답은 {status:'ok', ref:'attachments/…'}.
   */
  async uploadAttachment(bytes, { name, mime, uploadId, retry = true }) {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
    const path = `/api/attachments?filename=${enc(name)}&upload_id=${enc(uploadId)}`;
    const headers = {
      ...this.baseHeaders(),
      'content-type': mime,
      'upload-draft-interop-version': '6',
      'upload-complete': '?1',
      authorization: `Bearer ${await this.ensureAccess()}`,
    };
    let res;
    try {
      res = await fetch(this.baseUrl + path, {
        method: 'POST',
        headers,
        body: buf,
        signal: AbortSignal.timeout(120000),
      });
    } catch (e) {
      throw new PickleError(`첨부를 올리지 못했습니다: ${e.name === 'TimeoutError' ? '시간 초과' : e.message}`, { path });
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {}
    if (res.ok && json && json.ref) return { ref: String(json.ref), status: String(json.status || 'ok') };
    const detail = (json && (json.detail || json.error)) || (res.ok ? 'no_ref' : '');
    const err = new PickleError(
      `첨부를 올리지 못했습니다 (HTTP ${res.status}${detail ? ', ' + detail : ''})`,
      { status: res.status, detail, path },
    );
    if (retry && !res.ok && err.tokenExpired) {
      this.setAccess(null);
      return this.uploadAttachment(buf, { name, mime, uploadId, retry: false });
    }
    throw err;
  }

  /** POST /api/attachments/pending — 올린 파일을 입력창에 대기시킨다. */
  registerPendingAttachment(reference, uploadId) {
    return this.bearerRequest('POST', '/api/attachments/pending', {
      body: { ref: reference, upload_id: uploadId },
    });
  }

  /** DELETE /api/attachments/pending/{upload_id} — 대기 중인 업로드를 놓아준다(보내기 직전·취소). */
  releasePendingAttachment(uploadId) {
    return this.bearerRequest('DELETE', `/api/attachments/pending/${enc(uploadId)}`);
  }

  answerRequest(requestId, answer) {
    return this.request('POST', `/api/chat/requests/${enc(requestId)}/answer`, {
      body: { in_call: false, ...answer },
    });
  }

  markRead(roomId, seq) {
    return this.request('PUT', `/api/rooms/${enc(roomId)}/read`, { body: { seq, device_id: this.deviceId } });
  }

  /** 첨부(그림·파일) 원본 스트림. path 는 messages 가 쓰는 `attachments/...` 형태. */
  async attachment(path) {
    const encoded = String(path || '')
      .split('/')
      .map((p) => enc(p))
      .join('/');
    const url = `${this.baseUrl}/api/attachments/${encoded}`;
    const headers = {
      ...this.baseHeaders(),
      authorization: `Bearer ${await this.ensureAccess()}`,
    };
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new PickleError(`첨부를 받지 못했습니다 (HTTP ${res.status})`, { status: res.status });
    return res;
  }

  /**
   * GET /api/events 스트림. 프레임을 하나씩 돌려준다.
   * 청크가 일정 시간 오지 않으면 끊어서 다시 연결하게 한다(서버가 죽은 줄 모르고 멈추지 않도록).
   */
  async *events({ idleMs = 90000, signal } = {}) {
    const token = await this.ensureAccess();
    const controller = new AbortController();
    let lastAt = Date.now();
    const watchdog = setInterval(() => {
      if (Date.now() - lastAt > idleMs) controller.abort(new Error('idle'));
    }, 5000);
    if (signal) signal.addEventListener('abort', () => controller.abort(new Error('cancelled')), { once: true });
    try {
      let res;
      try {
        res = await fetch(`${this.baseUrl}/api/events`, {
          headers: { ...this.appHeaders(false), accept: 'text/event-stream', authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
      } catch (e) {
        throw new PickleError(`이벤트 연결 실패: ${e && e.message ? e.message : e}`, {});
      }
      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => '');
        let detail = '';
        try {
          detail = (JSON.parse(text) || {}).detail || '';
        } catch {}
        throw new PickleError(`이벤트 연결 거부 (HTTP ${res.status}${detail ? ', ' + detail : ''})`, {
          status: res.status,
          detail,
        });
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      const parser = new SseParser();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        lastAt = Date.now();
        const text = decoder.decode(value, { stream: true });
        if (!text) continue;
        for (const frame of parser.push(text)) yield frame;
      }
    } finally {
      clearInterval(watchdog);
    }
  }
}
