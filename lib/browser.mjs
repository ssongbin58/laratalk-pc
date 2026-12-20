// 주소창 없는 전용 창(--app)을 열 브라우저 찾기.
//   Chrome 을 먼저, Edge 는 그다음(설치돼 있지만 안 쓰는 PC 가 있다).
//   Edge 를 먼저 잡으면 그 PC 에서 창이 렉에 걸려 곧바로 닫히는 일이 있었다.

import fs from 'node:fs';
import path from 'node:path';

const CHROME = 'Google\\Chrome\\Application\\chrome.exe';
const EDGE = 'Microsoft\\Edge\\Application\\msedge.exe';

/** 설치 위치 후보 — Chrome 3곳 먼저, Edge 3곳은 fallback. */
export function browserCandidates(env = process.env) {
  const list = [];
  const add = (base, rest) => {
    const p = base ? path.join(base, rest) : '';
    if (p && !list.includes(p)) list.push(p);
  };
  for (const rest of env.RARATALK_BROWSER === 'edge' ? [EDGE, CHROME] : [CHROME, EDGE]) {
    add(env.ProgramFiles, rest);
    add(env['ProgramFiles(x86)'], rest);
    add(env.LOCALAPPDATA, rest);
  }
  return list;
}

/** 실제로 있는 첫 후보. 없으면 ''. */
export function findBrowser(env = process.env) {
  for (const p of browserCandidates(env)) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return '';
}
