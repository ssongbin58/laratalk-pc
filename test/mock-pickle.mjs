// 검증용 가짜 피클 서버 — 실제 피클 서버에 붙지 않고도 로그인 유지·SSE·전송·카드 답변을 확인한다.
// 앱 서버는 LARATALK_BASE_URL 로 이 주소를 바라보게 한다.

import http from 'node:http';
import { randomUUID } from 'node:crypto';

export function makeJwt(expSeconds = 300) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'ES256', typ: 'JWT' })}.${b64({ sub: 'user-live-test', sid: 'sid-1', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + expSeconds, sexp: Math.floor(Date.now() / 1000) + 604800 })}.sig`;
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

export function startMockPickle({ port = 0, roomId = 'mock-room', token: initialToken = 'ls_mock_1' } = {}) {
  // 25MB 중계 한도를 넘는 동영상 크기(테스트용)
  const VIDEO_BYTES = 26 * 1024 * 1024;

  const state = {
    token: initialToken,
    seq: 0,
    messages: [],
    answers: [],
    requests: {},
    sseClients: new Set(),
    refreshes: 0,
    sent: [],
    read: [],
    uploads: [],
    pending: new Map(),
    released: [],
    attachmentPaths: [],
  };

  const push = (event, data) => {
    for (const res of state.sseClients) {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {}
    }
  };

  const addMessage = (item) => {
    const it = { at: Date.now() / 1000, ...item, seq: ++state.seq };
    state.messages.push(it);
    return it;
  };

  // 처음 화면에 보일 대화: 내 글 하나, 라라 답 두 말풍선, 선택 카드 하나
  addMessage({ role: 'user', id: 'seed-u1', text: '오늘 오후 일정 알려 줘', channel: 'chat' });
  addMessage({
    role: 'assistant',
    id: 'seed-a1',
    text: '<bubble>오후 2시에 상담 한 건 있어요.</bubble><bubble>**포터2 윙바디** 견적 문의가 와 있어서 안내문 초안도 준비해 뒀어요.</bubble>',
    channel: 'chat',
    parts: [],
  });
  const cardId = 'req-choice-1';
  addMessage({
    role: 'agent_request',
    id: cardId,
    state: 'pending',
    request: {
      kind: 'choice',
      question: '윙바디 안내문, 어떤 톤으로 보낼까요?',
      options: [
        { id: 'opt-1', label: '정중한 안내문' },
        { id: 'opt-2', label: '짧은 카톡 멘트' },
      ],
      recommended: 0,
    },
    channel: 'chat',
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;
    const send = (status, obj, headers = {}) => {
      const body = JSON.stringify(obj);
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
      res.end(body);
    };
    const readBody = () =>
      new Promise((resolve) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
          } catch {
            resolve({});
          }
        });
      });

    // ── 테스트 조작용 ──
    if (p === '/__mock/state') return send(200, { token: state.token, seq: state.seq, sent: state.sent, answers: state.answers, refreshes: state.refreshes, read: state.read, sse: state.sseClients.size, uploads: state.uploads, pending: [...state.pending.keys()], released: state.released });
    if (p === '/__mock/drop' && req.method === 'POST') {
      // 서버가 이벤트 줄기를 끊었을 때 앱이 스스로 다시 연결하는지 보는 용도
      for (const c of state.sseClients) {
        try {
          c.end();
        } catch {}
      }
      state.sseClients.clear();
      return send(200, { ok: true });
    }
    if (p === '/__mock/emit' && req.method === 'POST') {
      return readBody().then((b) => {
        if (b.role) {
          const it = addMessage(b);
          push('chat', { v: 1, kind: it.role, ...it });
        } else {
          push(b.event || 'chat', b.data || {});
        }
        send(200, { ok: true });
      });
    }

    // ── 로그인 세션 ──
    // ── 첨부 업로드(피클 1.1.22 캡처와 같은 흐름) ──
    if (p === '/api/attachments' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        const filename = String(url.searchParams.get('filename') || 'file');
        const uploadId = String(url.searchParams.get('upload_id') || '');
        if (!req.headers.authorization) return send(401, { detail: 'unauthenticated' });
        if (req.headers['upload-draft-interop-version'] !== '6') return send(400, { detail: 'missing_interop' });
        if (!uploadId) return send(400, { detail: 'missing_upload_id' });
        const ext = (filename.split('.').pop() || 'bin').toLowerCase();
        const ref = `attachments/2026-12-09/${filename}-${Math.random().toString(16).slice(2, 8)}.${ext}`;
        state.uploads.push({
          upload_id: uploadId,
          filename,
          ref,
          bytes: body.length,
          mime: req.headers['content-type'] || '',
          app_headers: !!req.headers['x-client-version'],
        });
        send(200, { status: 'ok', ref });
      });
      return;
    }

    if (p === '/api/attachments/pending' && req.method === 'POST') {
      return readBody().then((b) => {
        if (!b.ref || !b.upload_id) return send(400, { detail: 'invalid_input' });
        state.pending.set(String(b.upload_id), String(b.ref));
        send(200, { status: 'ok' });
      });
    }

    if (p.startsWith('/api/attachments/pending/') && req.method === 'DELETE') {
      const id = decodeURIComponent(p.slice('/api/attachments/pending/'.length));
      state.pending.delete(id);
      state.released.push(id);
      return send(200, { status: 'ok' });
    }

    if (p === '/api/login-sessions/refresh' && req.method === 'POST') {
      return readBody().then((b) => {
        if (req.headers['x-pickle-login-session-rotation'] !== '1') return send(400, { detail: 'missing_rotation_header' });
        if (b.login_session_token !== state.token) {
          return send(401, { detail: 'session_not_found' });
        }
        state.refreshes++;
        state.token = 'ls_mock_' + (state.refreshes + 1);
        send(200, { login_session_jwt: makeJwt(300), login_session_token: state.token, expires_at: new Date(Date.now() + 604800000).toISOString() });
      });
    }

    if (p === '/api/login-sessions' && req.method === 'POST') {
      return readBody().then((b) => {
        if (b.kind === 'id_token' && b.id_token === 'phone-wall') return send(200, { status: 'phone_verification_required', identity_ticket: 'ticket' });
        if (b.kind === 'id_token' && b.id_token === 'good') {
          state.token = 'ls_mock_login';
          return send(200, {
            status: 'ok',
            user_id: 'user-live-test',
            login_session_jwt: makeJwt(300),
            login_session_token: state.token,
            expires_at: new Date(Date.now() + 604800000).toISOString(),
          });
        }
        send(400, { detail: 'invalid_input' });
      });
    }

    if (p === '/api/sync') {
      return send(200, {
        rev: 1,
        rooms: [
          {
            room_id: roomId,
            kind: 'character',
            title: '라라',
            peer: null,
            member_count: 2,
            last_seq: state.seq,
            read_seq: 0,
            role: 'owner',
            last_event_at: new Date().toISOString(),
            observer: false,
            unread: 0,
            muted: false,
            pinned_at: null,
            peer_read_seq: null,
            peer_read_at: null,
            peer_joined_at: null,
            request_id: '',
            request_role: '',
            extra_conversation_unread: false,
            log_epoch: 'e1',
            projection_version: 1,
          },
        ],
      });
    }

    if (p === '/api/profile') return send(200, { display_name: '김민수', handle: 'test_user', kind: 'user' });
    if (p === '/api/character') return send(200, { name: '라라', avatar_url: '', status: {} });

    if (p === `/api/rooms/${roomId}/history`) {
      return send(200, {
        v: 1,
        messages: state.messages.slice(-200),
        reactions: [],
        card_states: [],
        window_max_seq: state.seq,
        head_seq: state.seq,
        log_epoch: 'e1',
        projection_version: 1,
        read_seq: 0,
      });
    }

    if (p === `/api/rooms/${roomId}/history/delta`) {
      const after = Number(url.searchParams.get('after_seq') || 0);
      const items = state.messages.filter((m) => m.seq > after);
      return send(200, {
        v: 1,
        items,
        reactions: [],
        card_states: [],
        next_after: state.seq,
        has_more: false,
        head_seq: state.seq,
        log_epoch: 'e1',
        projection_version: 1,
        read_seq: 0,
      });
    }

    if (p === `/api/rooms/${roomId}/messages` && req.method === 'POST') {
      return readBody().then((b) => {
        state.sent.push(b);
        const it = addMessage({
          role: 'user',
          id: b.client_msg_id,
          text: b.text,
          channel: 'chat',
          attachments: Array.isArray(b.attachments) ? b.attachments : [],
        });
        push('chat', { v: 1, kind: 'user', role: 'user', id: it.id, text: it.text, at: it.at, seq: it.seq, channel: 'chat', attachments: it.attachments });
        push('chat', { v: 1, kind: 'responder', state: 'chat_turn_started' });
        setTimeout(() => {
          const rep = addMessage({
            role: 'assistant',
            id: randomUUID(),
            text: '<bubble>확인했어요. 바로 챙길게요.</bubble>',
            channel: 'chat',
            parts: [],
          });
          push('chat', { v: 1, kind: 'assistant', role: 'assistant', id: rep.id, text: rep.text, at: rep.at, seq: rep.seq, channel: 'chat', parts: [] });
          push('chat', { v: 1, kind: 'responder', state: 'chat_turn_finished' });
        }, 400);
        send(200, { status: 'ok', responder: 'character', seq: null });
      });
    }

    if (p.startsWith('/api/chat/requests/') && p.endsWith('/answer')) {
      return readBody().then((b) => {
        state.answers.push({ path: p, body: b });
        send(200, { status: 'ok' });
      });
    }

    if (p === `/api/rooms/${roomId}/read`) {
      return readBody().then((b) => {
        state.read.push(b);
        send(200, { status: 'ok' });
      });
    }

    if (p.startsWith('/api/attachments/')) {
      // 어떤 경로로 왔는지 남긴다 (앱 서버가 경로를 그대로 중계하는지 확인용)
      const ref = p.slice('/api/attachments/'.length);
      state.attachmentPaths.push(ref);
      // 동영상은 25MB 를 넘는 실제 크기로 돌려준다(중계 서버가 통째로 담지 않고 흘려보내는지 확인).
      if (/\.(mp4|webm|mov|m4v)$/i.test(decodeURIComponent(ref))) {
        const big = Buffer.alloc(VIDEO_BYTES, 7);
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': big.length });
        return res.end(big);
      }
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG.length });
      return res.end(PNG);
    }

    if (p === '/api/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write('retry: 1000\n\n');
      state.sseClients.add(res);
      const beat = setInterval(() => {
        try {
          res.write(': keep-alive\n\n');
        } catch {}
      }, 5000);
      req.on('close', () => {
        clearInterval(beat);
        state.sseClients.delete(res);
      });
      return;
    }

    send(404, { detail: 'not_found' });
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const actual = server.address().port;
      resolve({
        server,
        port: actual,
        baseUrl: `http://127.0.0.1:${actual}`,
        state,
        close: () =>
          new Promise((r) => {
            for (const c of state.sseClients) {
              try {
                c.end();
              } catch {}
            }
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] || 48800);
  const mock = await startMockPickle({ port });
  console.log('가짜 피클 서버:', mock.baseUrl);
}
