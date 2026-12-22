#!/usr/bin/env python3
"""포터블 zip 을 실제로 풀어서 켜지는지 확인한다 (CI 와 개발 PC 가 같은 코드로 검사).

    python .github/portable/verify_portable.py dist/laratalk-pc-portable-win-x64.zip --repo .

검사 항목
  1. zip 안에 절대 경로·상위 폴더(..) 이름이 없다.
  2. 프로그램 파일·실행 엔진(runtime)·data 폴더가 다 들어 있다.
  3. 개인정보·개발용 파일(session.json·token·test/·tools/·.git 등)이 섞이지 않았다.
  4. 압축을 푼 폴더의 실행 엔진으로 저장소 테스트(unit·update)가 통과한다.
  5. 그 엔진으로 압축 푼 폴더의 server.mjs 를 띄우면 /api/health 가 raratalk-pc 로 답하고,
     종료 요청에 스스로 내려간다. (실행 파일이 이 PC 에서 돌 수 있을 때만)
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

REQUIRED = [
    "server.mjs",
    "launch.mjs",
    "update.mjs",
    "shortcut.mjs",
    "callback.mjs",
    "README.txt",
    "라라톡PC.bat",
    "라라톡PC_엣지.bat",
    "업데이트.bat",
    "종료.bat",
    "바탕화면_바로가기_만들기.bat",
    "public/index.html",
    "public/md.js",
    "public/lara-paths.js",
    "assets/laratalk.ico",
    "assets/laratalk-icon.png",
    "lib/shortcut.ps1",
    "lib/store.mjs",
    "lib/browser.mjs",
    "lib/codex.mjs",
    "lib/command-center.mjs",
    "lib/calendar.mjs",
    "lib/gemini.mjs",
    "lib/customer-care.mjs",
    "라라톡PC_엣지.bat",
    "data",
]
FORBIDDEN_NAMES = {"session.json", "github_token.txt", "laratalk.log", "raratalk.log", "server.out", "runtime.json", ".gitignore", ".DS_Store"}


def log(msg: str) -> None:
    print(msg, flush=True)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def http_json(url: str, method: str = "GET", headers: dict | None = None, timeout: float = 2.0):
    req = urllib.request.Request(url, method=method, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.loads(res.read().decode("utf-8"))


def find_engine(pkg: Path) -> Path | None:
    for rel in ("runtime/node.exe", "runtime/node"):
        p = pkg / rel
        if p.is_file():
            return p
    return None


def check_zip_names(zf: zipfile.ZipFile) -> list[str]:
    names = [i.filename for i in zf.infolist() if not i.is_dir()]
    bad = [n for n in names if n.startswith(("/", "\\")) or ".." in n.replace("\\", "/").split("/") or ":" in n[:2]]
    if bad:
        raise SystemExit("zip 안에 위험한 이름이 있습니다: " + ", ".join(bad))
    return names


def check_contents(pkg: Path, names: list[str]) -> None:
    missing = [rel for rel in REQUIRED if not (pkg / rel).exists()]
    if not find_engine(pkg):
        missing.append("runtime/node(.exe)")
    if missing:
        raise SystemExit("포터블 zip 에 빠진 것이 있습니다: " + ", ".join(missing))

    leaks = []
    for name in names:
        top = name.split("/")[0]
        base = name.split("/")[-1]
        if top in {".git", "test", "tools", ".github"} or base in FORBIDDEN_NAMES:
            leaks.append(name)
    if leaks:
        raise SystemExit("개인정보·개발용 파일이 섞였습니다: " + ", ".join(sorted(leaks)[:10]))
    log(f"내용 확인: 파일 {len(names)}개, 빠진 것 없음, 개인정보 없음")


def run_tests(repo: Path, engine: Path) -> None:
    tests = [repo / "test" / "unit.test.mjs", repo / "test" / "update.test.mjs", repo / "test" / "shortcut.test.mjs"]
    missing = [str(p) for p in tests if not p.is_file()]
    if missing:
        log(f"(건너뜀) 저장소 테스트 파일이 없습니다: {missing}")
        return
    log(f"테스트: {engine.name} --test unit·update·shortcut")
    proc = subprocess.run(
        [str(engine), "--test", *[str(t) for t in tests]],
        cwd=str(repo),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=600,
    )
    tail = (proc.stdout or "").strip().splitlines()[-8:]
    for line in tail:
        log("  " + line)
    if proc.returncode != 0:
        log(proc.stderr or "")
        raise SystemExit("포터블 실행 엔진으로 저장소 테스트가 실패했습니다.")


def run_server(pkg: Path, engine: Path) -> None:
    port = free_port()
    home = Path(tempfile.mkdtemp(prefix="laratalk-smoke-home-"))
    logf = open(home / "smoke.log", "w", encoding="utf-8")
    env = dict(os.environ)
    env.update(
        {
            "LARATALK_HOME": str(home),
            "LARATALK_PORT": str(port),
            "LARATALK_NO_BROWSER": "1",
        }
    )
    log(f"서버 켜기: {engine.name} server.mjs (포트 {port})")
    proc = subprocess.Popen(
        [str(engine), "server.mjs"],
        cwd=str(pkg),
        env=env,
        stdout=logf,
        stderr=logf,
    )
    try:
        health = None
        for _ in range(60):
            if proc.poll() is not None:
                break
            try:
                health = http_json(f"http://127.0.0.1:{port}/api/health", timeout=1.5)
                if health.get("app") in {"raratalk-pc", "laratalk-pc"}:
                    break
            except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError):
                health = None
            time.sleep(0.5)
        if not health or health.get("app") not in {"raratalk-pc", "laratalk-pc"}:
            logf.flush()
            log((home / "smoke.log").read_text(encoding="utf-8", errors="replace")[-3000:])
            raise SystemExit("포터블 폴더의 서버가 뜨지 않았습니다.")
        log(f"  /api/health 정상: version {health.get('version')}, phase {health.get('phase')}")

        http_json(
            f"http://127.0.0.1:{port}/api/local/shutdown",
            method="POST",
            headers={"x-laratalk": "1"},
            timeout=3.0,
        )
        for _ in range(40):
            if proc.poll() is not None:
                break
            time.sleep(0.25)
        if proc.poll() is None:
            raise SystemExit("종료 요청 뒤에도 서버가 내려가지 않았습니다.")
        log("  종료 요청으로 스스로 내려감 ✓")
    finally:
        if proc.poll() is None:
            proc.kill()
        logf.close()


def main() -> int:
    ap = argparse.ArgumentParser(description="포터블 zip 검증")
    ap.add_argument("zip_path")
    ap.add_argument("--repo", default=".", help="저장소 폴더(테스트 실행용)")
    ap.add_argument("--skip-run", action="store_true", help="실행 검사를 건너뛴다(다른 PC 용 zip 일 때)")
    args = ap.parse_args()

    zip_path = Path(args.zip_path).resolve()
    repo = Path(args.repo).resolve()
    if not zip_path.is_file():
        raise SystemExit(f"zip 이 없습니다: {zip_path}")

    tmp = Path(tempfile.mkdtemp(prefix="laratalk-portable-verify-"))
    pkg = tmp / "package"
    with zipfile.ZipFile(zip_path) as zf:
        names = check_zip_names(zf)
        zf.extractall(pkg)
    log(f"압축 풀기: {zip_path.name} → {pkg}")
    check_contents(pkg, names)

    engine = find_engine(pkg)
    assert engine is not None
    if sys.platform != "win32":
        # zip 에는 실행 권한이 담기지 않는다(윈도우는 상관없음) — 이 PC 에서 돌려 볼 때만 붙여 준다
        engine.chmod(engine.stat().st_mode | 0o111)
    runnable = not (engine.suffix == ".exe" and sys.platform != "win32")
    if not runnable or args.skip_run:
        log("(건너뜀) 이 PC 에서 실행할 수 없는 엔진입니다 — 실행 검사는 CI(윈도우)에서 합니다.")
        log("검증 통과 (내용만)")
        return 0

    ver = subprocess.run([str(engine), "--version"], capture_output=True, text=True, timeout=120)
    if ver.returncode != 0:
        raise SystemExit("실행 엔진이 동작하지 않습니다: " + (ver.stderr or ""))
    log(f"실행 엔진 동작: Node.js {ver.stdout.strip()}")
    run_tests(repo, engine)
    run_server(pkg, engine)
    log("")
    log("검증 통과 — zip 을 풀고 '라라톡PC.bat' 을 누르면 Node.js 설치 없이 켜집니다.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
