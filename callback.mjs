// 카카오 리다이렉트(kakao41aa...://oauth?code=...)를 받아 로컬 서버로 넘기는 아주 짧은 실행.
// 윈도우 레지스트리에 이 파일이 임시로 등록되며, 로그인이 끝나면 등록은 원래대로 되돌린다.
//   node callback.mjs --scheme-forward <포트> "<받은 주소>"

import { forwardToLocalServer } from './lib/kakao.mjs';

const mode = process.argv[2];
const port = process.argv[3];
const payload = process.argv[4];

if (mode === '--scheme-forward') {
  if (port && payload) await forwardToLocalServer(port, payload);
}

process.exit(0);
