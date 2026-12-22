#!/usr/bin/env python3
"""라라톡 PC 무설치(포터블) 판을 만든다.

    python .github/portable/build_portable.py --target win-x64 --out dist

하는 일
  1. nodejs.org 의 index.json 에서 최신 LTS 중 요청한 플랫폼 zip 이 있는 버전을 고른다.
  2. 공식 zip 을 받아 node.exe(실행 엔진) 하나만 꺼내 runtime/ 에 넣는다 — 설치 필요 없음.
  3. 저장소의 프로그램 파일만 골라(개발용 test/·tools/·.github/ 제외) 한 폴더에 모은다.
  4. extras/ 의 포터블용 안내·단추를 얹고 빈 data/ 폴더(개인 데이터 보관)를 만든다.
  5. laratalk-pc-portable-win-x64.zip 으로 압축한다.

이 스크립트는 GitHub Actions(windows-latest)와 개발 PC 어디서나 같은 결과를 낸다.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path

INDEX_URL = "https://nodejs.org/dist/index.json"
DIST_URL = "https://nodejs.org/dist/{version}/node-{version}-{target}{ext}"
SUM_URL = "https://nodejs.org/dist/{version}/SHASUMS256.txt"

# 저장소에는 있어도 PC 프로그램 폴더에는 넣지 않는 것들
EXCLUDE_TOP = {".git", ".github", "test", "tools", "node_modules", "dist", "build", "runtime", "data", ".laratalk-pc", ".raratalk-pc"}
EXCLUDE_FILE_SUFFIX = (".zip", ".log")
EXCLUDE_FILES = {".gitignore", ".gitattributes", ".DS_Store"}

# 포터블 판에 반드시 들어가야 하는 파일(없으면 빌드를 실패시킨다)
REQUIRED_FILES = [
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
    "assets/laratalk-icon-192.png",
    "assets/laratalk-icon-180.png",
    "lib/store.mjs",
    "lib/browser.mjs",
    "lib/kakao.mjs",
    "lib/pickle.mjs",
    "lib/sse.mjs",
    "lib/dashboard.mjs",
    "lib/command-center.mjs",
    "lib/calendar.mjs",
    "lib/gemini.mjs",
    "lib/customer-care.mjs",
    "라라톡PC_엣지.bat",
    "lib/codex.mjs",
    "lib/shortcut.ps1",
]

ZIP_NAME = "laratalk-pc-portable-win-x64.zip"  # win-x64 는 이 고정 이름을 쓴다


def log(msg: str) -> None:
    print(msg, flush=True)


def archive_ext(target: str) -> str:
    """윈도우는 zip, 그 밖은 tar.xz 로 배포된다."""
    return ".zip" if target.startswith("win") else ".tar.xz"


def pick_node_version(target: str) -> str:
    """index.json 에서 최신 LTS 중 내려받을 수 있는 버전을 고른다(예: v22.14.0)."""
    need = f"{target}-zip" if target.startswith("win") else target
    with urllib.request.urlopen(INDEX_URL, timeout=60) as res:
        data = json.load(res)
    for row in data:
        if not row.get("lts"):
            continue
        if need in (row.get("files") or []):
            return row["version"]
    raise SystemExit(f"Node.js LTS 중 {need} 배포판이 있는 버전을 찾지 못했습니다.")


def download(url: str, dest: Path) -> Path:
    log(f"내려받기: {url}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(url, timeout=600) as res, open(dest, "wb") as out:
        shutil.copyfileobj(res, out)
    log(f"  → {dest} ({dest.stat().st_size:,} bytes)")
    return dest


def verify_checksum(version: str, archive: Path) -> None:
    """공식 SHASUMS256.txt 와 대조한다(받은 파일이 진짜 Node.js 배포판인지)."""
    with urllib.request.urlopen(SUM_URL.format(version=version), timeout=60) as res:
        text = res.read().decode("utf-8", "replace")
    want = ""
    for line in text.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[1] == archive.name:
            want = parts[0].lower()
            break
    if not want:
        raise SystemExit(f"SHASUMS256.txt 에 {archive.name} 가 없습니다.")
    got = hashlib.sha256(archive.read_bytes()).hexdigest()
    if got != want:
        raise SystemExit(f"{archive.name} 의 sha256 이 공식 값과 다릅니다. (기대 {want} / 실제 {got})")
    log(f"공식 sha256 확인: {archive.name} ✓")


def extract_engine(archive: Path, target: str, runtime_dir: Path) -> str:
    """노드 공식 배포판에서 실행 파일 하나만 꺼낸다."""
    name = "node.exe" if target.startswith("win") else "node"
    runtime_dir.mkdir(parents=True, exist_ok=True)
    out = runtime_dir / name
    if archive.suffix == ".zip":
        with zipfile.ZipFile(archive) as zf:
            for info in zf.infolist():
                parts = info.filename.split("/")
                if len(parts) == 2 and parts[1] == name and not info.is_dir():
                    out.write_bytes(zf.read(info))
                    break
            else:
                raise SystemExit(f"{archive.name} 안에 {name} 가 없습니다.")
    else:
        import tarfile

        with tarfile.open(archive, "r:*") as tf:
            for member in tf.getmembers():
                parts = member.name.split("/")
                if len(parts) == 3 and parts[1] == "bin" and parts[2] == name and member.isfile():
                    src = tf.extractfile(member)
                    if src is None:
                        continue
                    out.write_bytes(src.read())
                    break
            else:
                raise SystemExit(f"{archive.name} 안에 bin/{name} 가 없습니다.")
    if not target.startswith("win"):
        out.chmod(0o755)
    log(f"실행 엔진: runtime/{name} ({out.stat().st_size:,} bytes)")
    return name


def copy_program(repo: Path, pkg: Path, skip: tuple[Path, ...] = ()) -> None:
    """저장소 → 프로그램 폴더. 개발용 폴더·빌드 산출물은 빼고, 파일은 이름 그대로."""
    pkg.mkdir(parents=True, exist_ok=True)
    skip_abs = {p.resolve() for p in skip}
    for entry in sorted(repo.iterdir()):
        name = entry.name
        if name in EXCLUDE_TOP or entry.resolve() in skip_abs:
            continue
        if any(entry.resolve() == s or s in entry.resolve().parents for s in skip_abs):
            continue
        if name in EXCLUDE_FILES:
            continue
        if entry.is_dir():
            shutil.copytree(entry, pkg / name, dirs_exist_ok=True)
            log(f"폴더: {name}/")
            continue
        if entry.suffix.lower() in EXCLUDE_FILE_SUFFIX:
            continue
        shutil.copy2(entry, pkg / name)
        log(f"파일: {name}")


def copy_extras(portable_dir: Path, pkg: Path) -> None:
    """포터블 전용 안내문·단추·data 폴더."""
    extras = portable_dir / "extras"
    if not extras.is_dir():
        raise SystemExit(f"extras 폴더가 없습니다: {extras}")
    for entry in sorted(extras.rglob("*")):
        rel = entry.relative_to(extras)
        dest = pkg / rel
        if entry.is_dir():
            dest.mkdir(parents=True, exist_ok=True)
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(entry, dest)
            log(f"추가: {rel.as_posix()}")
    (pkg / "data").mkdir(parents=True, exist_ok=True)


def check_package(pkg: Path, engine: str) -> None:
    missing = [rel for rel in REQUIRED_FILES if not (pkg / rel).is_file()]
    if not (pkg / "runtime" / engine).is_file():
        missing.append(f"runtime/{engine}")
    if not (pkg / "data").is_dir():
        missing.append("data/")
    if missing:
        raise SystemExit("포터블 판에 빠진 것이 있습니다: " + ", ".join(missing))
    leaked = []
    for dirpath, dirnames, filenames in os.walk(pkg):
        rel_dir = Path(dirpath).relative_to(pkg).as_posix()
        for name in filenames:
            rel = name if rel_dir == "." else f"{rel_dir}/{name}"
            if rel.startswith((".git/", "test/", "tools/", ".github/")):
                leaked.append(rel)
            if name in {"session.json", "github_token.txt", "laratalk.log", "raratalk.log", "server.out", ".gitignore", "runtime.json"}:
                leaked.append(rel)
    if leaked:
        raise SystemExit("개인정보·개발용 파일이 섞였습니다: " + ", ".join(sorted(set(leaked))))


def make_zip(pkg: Path, out_zip: Path) -> list[str]:
    """프로그램 폴더 내용을 zip 최상위로 압축한다(풀면 폴더 안 파일이 바로 보이게)."""
    out_zip.parent.mkdir(parents=True, exist_ok=True)
    names: list[str] = []
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in sorted(pkg.rglob("*")):
            rel = path.relative_to(pkg).as_posix()
            if path.is_dir():
                continue
            zf.write(path, rel)
            names.append(rel)
    log(f"압축: {out_zip} ({out_zip.stat().st_size:,} bytes, {len(names)}개 파일)")
    return names


def main() -> int:
    here = Path(__file__).resolve().parent
    repo = here.parent.parent
    ap = argparse.ArgumentParser(description="라라톡 PC 무설치(포터블) 판 빌드")
    ap.add_argument("--repo", default=str(repo), help="저장소 폴더(기본: 이 스크립트의 두 단계 위)")
    ap.add_argument("--target", default="win-x64", help="노드 zip 플랫폼 이름(기본 win-x64)")
    ap.add_argument("--node-version", default="", help="Node.js 버전 고정(예: v22.14.0). 비우면 최신 LTS")
    ap.add_argument("--out", default=str(Path(repo) / "dist"), help="zip 을 둘 폴더")
    ap.add_argument("--work", default="", help="중간 작업 폴더(기본: <out>/build)")
    args = ap.parse_args()

    repo_dir = Path(args.repo).resolve()
    out_dir = Path(args.out).resolve()
    work = Path(args.work).resolve() if args.work else out_dir / "build"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True, exist_ok=True)
    pkg = work / "laratalk-pc-portable"

    version = args.node_version or pick_node_version(args.target)
    log(f"Node.js {version} ({args.target}) 로 만듭니다.")

    ext = archive_ext(args.target)
    node_arc = work / f"node-{version}-{args.target}{ext}"
    if not node_arc.is_file():
        download(DIST_URL.format(version=version, target=args.target, ext=ext), node_arc)
        verify_checksum(version, node_arc)
    engine = extract_engine(node_arc, args.target, pkg / "runtime")
    (pkg / "runtime" / "node-version.txt").write_text(f"{version} {args.target}\n", encoding="utf-8")

    copy_program(repo_dir, pkg, skip=(work, out_dir))
    copy_extras(here, pkg)
    check_package(pkg, engine)

    out_zip = out_dir / (ZIP_NAME if args.target == "win-x64" else f"laratalk-pc-portable-{args.target}.zip")
    if out_zip.exists():
        out_zip.unlink()
    names = make_zip(pkg, out_zip)

    log("")
    log(f"완성: {out_zip}")
    log(f"  실행: 압축을 풀고 '라라톡PC.bat'(또는 '라라톡_실행.bat') 더블클릭")
    log(f"  엔진: runtime/{engine} (Node.js {version})")
    log(f"  파일 {len(names)}개: " + ", ".join(names[:6]) + (" …" if len(names) > 6 else ""))
    print(f"NODE_VERSION={version}", flush=True)
    print(f"ZIP={out_zip}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
