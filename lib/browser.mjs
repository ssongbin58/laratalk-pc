// 주소창 없는 전용 창(--app)을 열 브라우저 찾기.
//   기본은 Chrome 을 먼저, Edge 는 그다음(설치돼 있지만 안 쓰는 PC 가 있다).
//   Edge 를 먼저 잡으면 그 PC 에서 창이 렉에 걸려 곧바로 닫히는 일이 있었다.
//   그래서 Edge 로 열고 싶은 사람만 "라라톡PC_엣지.bat"(LARATALK_BROWSER=edge)으로 켠다.
//   그때는 Edge 3곳을 Chrome 3곳보다 앞에 둔다(대소문자·앞뒤 공백은 가리지 않는다).

import fs from 'node:fs';
import path from 'node:path';

const CHROME = 'Google\\Chrome\\Application\\chrome.exe';
const EDGE = 'Microsoft\\Edge\\Application\\msedge.exe';

/** Edge 를 Chrome 보다 먼저 볼지 — LARATALK_BROWSER=edge(또는 옛 이름 RARATALK_BROWSER=edge)일 때만. */
export function edgeFirst(env = process.env) {
  const raw = env.LARATALK_BROWSER !== undefined && env.LARATALK_BROWSER !== '' ? env.LARATALK_BROWSER : env.RARATALK_BROWSER;
  return String(raw || '').trim().toLowerCase() === 'edge';
}

/** 설치 위치 후보 — 기본은 Chrome 3곳 먼저, Edge 3곳은 fallback. LARATALK_BROWSER=edge 면 그 반대. */
export function browserCandidates(env = process.env) {
  const list = [];
  const add = (base, rest) => {
    const p = base ? path.join(base, rest) : '';
    if (p && !list.includes(p)) list.push(p);
  };
  for (const rest of edgeFirst(env) ? [EDGE, CHROME] : [CHROME, EDGE]) {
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
