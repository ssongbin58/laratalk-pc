// 카카오 로그인 (피클 iOS 앱과 같은 네이티브 앱 키 + PKCE).
// 이미 검증된 work/kakao-login-test.mjs 흐름을 그대로 옮겼다:
//   인가 URL → (브라우저에서 카카오 로그인) → kakao41aa...://oauth?code=... → id_token → 피클 로그인 세션

import { createHash, randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const KAKAO_NATIVE_APP_KEY = '41aae57a320049f89503212f8452b399';
export const KAKAO_REDIRECT_URI = 'kakao41aae57a320049f89503212f8452b399://oauth';
export const KAKAO_IOS_BUNDLE_ID = 'com.pickle.client';
export const KAKAO_KA =
  'sdk/2.24.4 sdk_type/swift os/ios-18.1 lang/ko-KR res/1179x2556 device/iPhone origin/com.pickle.client appPkg/com.pickle.client';
export const KAKAO_AUTHORIZE_URL = 'https://kauth.kakao.com/oauth/authorize';
export const KAKAO_TOKEN_URL = 'https://kauth.kakao.com/oauth/token';

export const SCHEME = 'kakao41aae57a320049f89503212f8452b399';
const REG_KEY = `HKCU\\Software\\Classes\\${SCHEME}`;

/** 영숫자와 * - . _ 만 남기고 퍼센트 인코딩, 공백은 + (Rust form_urlencoded 와 같다) */
export function formEncode(value) {
  let out = '';
  for (const byte of Buffer.from(String(value), 'utf8')) {
    const ch = String.fromCharCode(byte);
    if (/[A-Za-z0-9*\-._]/.test(ch)) out += ch;
    else if (byte === 0x20) out += '+';
    else out += '%' + byte.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

export function formBody(pairs) {
  return pairs.map(([k, v]) => `${formEncode(k)}=${formEncode(v)}`).join('&');
}

/** SHA-256 → base64url (패딩 없음) = PKCE S256 */
export function s256(text) {
  return createHash('sha256').update(text, 'utf8').digest('base64url');
}

export function buildAuthorize() {
  const verifier = randomBytes(32).toString('base64url');
  const query = formBody([
    ['response_type', 'code'],
    ['client_id', KAKAO_NATIVE_APP_KEY],
    ['redirect_uri', KAKAO_REDIRECT_URI],
    ['code_challenge', s256(verifier)],
    ['code_challenge_method', 'S256'],
    ['ka', KAKAO_KA],
  ]);
  return { url: `${KAKAO_AUTHORIZE_URL}?${query}`, verifier };
}

export class KakaoError extends Error {
  constructor(kind, message) {
    super(message || kind);
    this.kind = kind;
  }
}

/** 붙여넣은 값에서 code 를 꺼낸다. 잘못된 입력은 KakaoError('InvalidRedirect'|'Denied'). */
export function parseCode(input) {
  let s = String(input == null ? '' : input).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1).trim();
  if (!s) throw new KakaoError('InvalidRedirect', '입력이 비어 있습니다');
  if (/\s/.test(s)) throw new KakaoError('InvalidRedirect', '공백이 섞여 있습니다 (한 줄로 붙여넣어 주세요)');

  if (!s.includes(':')) {
    if (/[?&#/]/.test(s)) throw new KakaoError('InvalidRedirect', 'code 형식이 아닙니다');
    return s;
  }

  if (s.includes('#')) throw new KakaoError('InvalidRedirect', '주소에 # 뒤 조각이 붙어 있습니다');
  const qAt = s.indexOf('?');
  const base = qAt === -1 ? s : s.slice(0, qAt);
  const query = qAt === -1 ? '' : s.slice(qAt + 1);

  const baseOk = base === KAKAO_REDIRECT_URI || base === `${KAKAO_REDIRECT_URI}/`;
  if (!baseOk) throw new KakaoError('InvalidRedirect', `리다이렉트 주소가 ${KAKAO_REDIRECT_URI} 가 아닙니다`);

  const pairs = [...new URLSearchParams(query)];
  if (pairs.some(([k]) => k === 'error')) throw new KakaoError('Denied', '카카오 로그인이 취소/거부되었습니다');

  const codes = pairs.filter(([k]) => k === 'code').map(([, v]) => v);
  if (codes.length === 1 && codes[0] && !/\s/.test(codes[0])) return codes[0];
  throw new KakaoError('InvalidRedirect', 'code 값을 찾지 못했습니다');
}

/** code → id_token (카카오 토큰 엔드포인트) */
export async function exchangeCode(code, verifier, timeoutMs = 30000) {
  const body = formBody([
    ['grant_type', 'authorization_code'],
    ['client_id', KAKAO_NATIVE_APP_KEY],
    ['redirect_uri', KAKAO_REDIRECT_URI],
    ['code', code],
    ['code_verifier', verifier],
    ['ios_bundle_id', KAKAO_IOS_BUNDLE_ID],
  ]);
  let res;
  try {
    res = await fetch(KAKAO_TOKEN_URL, {
      method: 'POST',
      headers: { ka: KAKAO_KA, 'content-type': 'application/x-www-form-urlencoded' },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Error(`카카오 토큰 요청 실패(네트워크): ${e.name === 'TimeoutError' ? '시간 초과' : e.message}`);
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`카카오가 로그인을 거부했습니다 (HTTP ${res.status})`);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('카카오 응답을 읽지 못했습니다');
  }
  if (!json || !json.id_token) throw new Error('카카오 응답에 id_token 이 없습니다');
  return json.id_token;
}

// ── 윈도우 URL 스킴 임시 등록/복구 ─────────────────────────────────────────────

const isWin = process.platform === 'win32';

function run(file, args, timeout = 15000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${file} 실패: ${String(stderr || error.message).trim()}`));
      else resolve(String(stdout || ''));
    });
  });
}

async function regExists(key) {
  try {
    await run('reg', ['query', key]);
    return true;
  } catch {
    return false;
  }
}

async function regGet(key) {
  try {
    const out = await run('reg', ['query', key, '/ve']);
    const line = out.split(/\r?\n/).find((l) => l.includes('REG_SZ'));
    if (!line) return null;
    return line.slice(line.indexOf('REG_SZ') + 'REG_SZ'.length).replace(/^\s/, '');
  } catch {
    return null;
  }
}

async function regAdd(key, args, value) {
  await run('reg', ['add', key, ...args, '/d', value == null ? '' : value, '/f']);
}

/**
 * 카카오 리다이렉트(kakao41aa...://)를 이 프로그램의 로컬 서버로 넘기도록 등록한다.
 * 원래 값이 있었다면 되돌릴 정보를 함께 돌려준다.
 */
export async function registerScheme({ nodeExe, callbackScript, port }) {
  if (!isWin) return { supported: false };
  const existed = await regExists(REG_KEY);
  const backup = {
    exists: existed,
    root: existed ? await regGet(REG_KEY) : null,
    protocol: existed ? await regGet(`${REG_KEY}\\URL Protocol`) : null,
    command: existed ? await regGet(`${REG_KEY}\\shell\\open\\command`) : null,
  };
  const command = `"${nodeExe}" "${callbackScript}" --scheme-forward ${port} "%1"`;
  await regAdd(REG_KEY, ['/ve'], 'URL:KakaoPickleLogin');
  await regAdd(REG_KEY, ['/v', 'URL Protocol'], '');
  await regAdd(`${REG_KEY}\\shell\\open\\command`, ['/ve'], command);
  return { supported: true, backup };
}

export async function restoreScheme(info) {
  if (!info || !info.supported || !isWin) return;
  const { backup } = info;
  try {
    if (!backup || !backup.exists) {
      await run('reg', ['delete', REG_KEY, '/f']).catch(() => {});
      return;
    }
    if (backup.root !== null) await regAdd(REG_KEY, ['/ve'], backup.root).catch(() => {});
    if (backup.protocol !== null) await regAdd(REG_KEY, ['/v', 'URL Protocol'], backup.protocol).catch(() => {});
    if (backup.command !== null) await regAdd(`${REG_KEY}\\shell\\open\\command`, ['/ve'], backup.command).catch(() => {});
  } catch {}
}

/** 기본 브라우저로 주소 열기 (테스트에서는 열지 않는다) */
export function openBrowser(url) {
  if (process.env.LARATALK_NO_BROWSER === '1') return false;
  try {
    if (isWin) {
      const child = spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${url}"`], {
        windowsVerbatimArguments: true,
        windowsHide: true,
        detached: true,
        stdio: 'ignore',
      });
      child.on('error', () => {
        execFile('rundll32', ['url.dll,FileProtocolHandler', url], { windowsHide: true }, () => {});
      });
      child.unref();
      return true;
    }
    const bin = process.platform === 'darwin' ? 'open' : 'xdg-open';
    execFile(bin, [url], () => {});
    return true;
  } catch {
    return false;
  }
}

/** URL 스킴이 열 때 실행되는 아주 짧은 실행: 받은 주소를 로컬 서버로 넘기고 끝난다. */
export async function forwardToLocalServer(port, url) {
  const { request } = await import('node:http');
  return new Promise((resolve) => {
    const payload = Buffer.from(String(url == null ? '' : url), 'utf8');
    const req = request(
      {
        host: '127.0.0.1',
        port: Number(port),
        path: '/api/auth/callback',
        method: 'POST',
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'content-length': payload.length,
          'x-raratalk': '1', 'x-laratalk': '1',
        },
        timeout: 10000,
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(true));
      },
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.end(payload);
  });
}

export function callbackScriptPath(dir) {
  return path.join(dir, 'callback.mjs');
}

export function dirOf(url) {
  return path.dirname(new URL(url).pathname);
}

export function fileExists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}
