// 라라톡 PC가 쓰는 파일들: 세션(로그인) · 실행 정보(포트/pid) · 로그.
// 토큰은 화면에도 로그에도 찍지 않고, 이 폴더의 파일에만 둔다.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function homeDir(env = process.env) {
  if (env.LARATALK_HOME) return path.resolve(env.LARATALK_HOME);
  const base = env.USERPROFILE || env.HOME || os.homedir();
  const legacy = path.join(base, '.laratalk-pc');
  // 기존 세션·일정·업데이트 기록을 옮기거나 초기화하지 않는다.
  try { if (fs.statSync(legacy).isDirectory()) return legacy; } catch {}
  return path.join(base, '.raratalk-pc');
}

export function filePaths() {
  const home = homeDir();
  return {
    home,
    session: path.join(home, 'session.json'),
    runtime: path.join(home, 'runtime.json'),
    dashboard: path.join(home, 'dashboard.json'),
    archive: path.join(home, 'work-archive.json'),
    log: path.join(home, 'raratalk.log'),
  };
}

export function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {}
}

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 같은 파일을 쓰다가 반쯤 남지 않도록 임시 파일에 쓴 뒤 바꿔치기한다. */
export function writeJson(file, data, mode = 0o600) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode });
  try {
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.writeFileSync(file, JSON.stringify(data, null, 2), { encoding: 'utf8', mode });
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {}
    }
  }
}

export function removeFile(file) {
  try {
    fs.unlinkSync(file);
  } catch {}
}

let logStream = null;

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 로그 한 줄. 토큰·코드 같은 비밀값은 부르는 쪽에서 넘기지 않는다. */
export function log(...parts) {
  const line = `${stamp()} ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}`;
  try {
    if (!logStream) {
      ensureDir(homeDir());
      logStream = fs.createWriteStream(filePaths().log, { flags: 'a', mode: 0o600 });
      logStream.on('error', () => {
        logStream = null;
      });
    }
    logStream.write(line + '\n');
  } catch {}
  if (process.env.LARATALK_VERBOSE === '1') {
    try {
      process.stdout.write(line + '\n');
    } catch {}
  }
}
