#!/usr/bin/env python3
"""라라랜드 가족 일러스트(라라톡 아이콘)로 PC 판 아이콘 파일을 만든다.

    python tools/make_app_icons.py            # 기본 원본: ../estimate-studio-repo/icon-512.png
    python tools/make_app_icons.py --source "C:/.../icon-512.png"

만드는 것 (모두 저장소의 assets/ 에 넣는다 — 자동 업데이트가 그대로 내려받는다)
    assets/laratalk-icon.png       512×512  (화면 탭·작업표시줄 큰 아이콘)
    assets/laratalk-icon-192.png   192×192  (탭 아이콘)
    assets/laratalk-icon-180.png   180×180  (아이폰 홈 화면용 apple-touch-icon)
    assets/laratalk.ico            16·32·48·64·128·256 (윈도우 바로가기·작업 표시줄)
    public/icon-192.png            192×192  (예전 경로 호환)

하는 일
  1. 원본 그림에서 동그라미(가족 일러스트 테두리)의 중심·반지름을 찾는다.
  2. 동그라미 바깥의 흰 여백을 투명하게 바꾼다(어두운 작업 표시줄에서도 흰 네모가 안 보이게).
     · 가장자리는 4×4 로 나눠 몇 %가 동그라미 안인지 재어 부드럽게 만든다.
     · 미리 곱한(premultiplied) 값으로 줄여야 투명 가장자리에 흰 테가 생기지 않는다.
  3. 크기별로 줄여 PNG 로, .ico 는 16~256 여섯 크기를 한 파일에 담는다.

외부 패키지는 Pillow 와 numpy 만 쓴다(개발용 — 배포본에는 tools/ 를 넣지 않는다).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
APP = HERE.parent  # laratalk-pc

PNG_SIZES = [(512, 'laratalk-icon.png'), (192, 'laratalk-icon-192.png'), (180, 'laratalk-icon-180.png')]
ICO_SIZES = [16, 32, 48, 64, 128, 256]
WHITE = 245  # 이보다 밝으면 여백으로 본다
TRIM = 1.5  # 원본 가장자리의 흰 번짐(안티에일리어싱)을 잘라 내려고 반지름에서 조금 줄인다


def log(msg: str) -> None:
    print(msg, flush=True)


def find_circle(px: np.ndarray) -> tuple[float, float, float]:
    """동그라미의 (중심x, 중심y, 반지름). 흰 여백이 아닌 픽셀의 외곽 상자로 잰다."""
    bright = px[:, :, :3].min(axis=2) > WHITE
    ys, xs = np.where(~bright)
    if len(xs) == 0:
        raise SystemExit('그림에서 동그라미를 찾지 못했습니다(전부 흰색).')
    cx = (xs.min() + xs.max()) / 2.0
    cy = (ys.min() + ys.max()) / 2.0
    r = min(xs.max() - xs.min(), ys.max() - ys.min()) / 2.0
    return cx, cy, r


def circle_alpha(size: int, cx: float, cy: float, r: float, scale: float, samples: int = 4) -> np.ndarray:
    """size×size 픽셀마다 동그라미 안인 비율(0~1)을 돌려준다(가장자리 부드럽게)."""
    offs = (np.arange(samples) + 0.5) / samples
    acc = np.zeros((size, size), dtype=np.float32)
    for dy in offs:
        for dx in offs:
            x = (np.arange(size)[None, :] + dx) * scale
            y = (np.arange(size)[:, None] + dy) * scale
            acc += ((x - cx) ** 2 + (y - cy) ** 2) <= r * r
    return acc / (samples * samples)


def rounded_rgba(src: Image.Image, size: int, circle: tuple[float, float, float]) -> Image.Image:
    """원본(512)을 size 로 줄이고, 동그라미 바깥을 투명하게 만든 그림.

    흰 여백을 그대로 줄이면 투명 가장자리에 흰 테가 남는다. 그래서
      1) 바깥을 테두리(남색) 색으로 먼저 칠하고 →  2) 줄이고 →  3) 그 크기에서
    동그라미 모양 알파를 씌운다. 가장자리는 남색이 옅어지며 사라져 어떤 배경에서도 깔끔하다.
    """
    rgb = np.asarray(src.convert('RGB'), dtype=np.float32)
    cx, cy, r = circle
    inside = circle_alpha(src.width, cx, cy, r, scale=1.0, samples=1) >= 0.5
    # 테두리(남색) 색: 동그라미 선 바로 안쪽 띠의 가운데 값. 이 색으로 바깥을 칠해 두면
    # 반투명해지는 가장자리가 남색으로 사라진다(흰 테가 안 생긴다).
    yy, xx = np.mgrid[0 : src.height, 0 : src.width]
    dist = np.hypot(xx - cx, yy - cy)
    band = (dist > r - 4.0) & (dist < r - 1.0)
    rim = np.median(rgb[band], axis=0) if band.any() else np.array([15.0, 39.0, 71.0], dtype=np.float32)
    filled = rgb.copy()
    filled[~inside] = rim
    if size == src.width:
        color = filled
    else:
        color = np.asarray(
            Image.fromarray(filled.astype(np.uint8), 'RGB').resize((size, size), Image.LANCZOS),
            dtype=np.float32,
        )
    scale = src.width / float(size)
    alpha = circle_alpha(size, cx / scale, cy / scale, r / scale, scale=1.0, samples=8)
    out = np.dstack([np.clip(color, 0, 255), alpha[:, :, None] * 255.0]).astype(np.uint8)
    img = Image.fromarray(out, 'RGBA')
    # 작은 크기(16~128)에서는 원본의 남색 테두리가 1픽셀도 안 되어 사라진다.
    # 그대로 두면 테두리가 흐릿한 회색 고리처럼 보이므로, 같은 남색으로 테두리를 다시 그려 준다.
    if size <= 128:
        width = 1 if size < 64 else 2
        draw = ImageDraw.Draw(img)
        pad = width / 2.0
        draw.ellipse([pad, pad, size - 1 - pad, size - 1 - pad], outline=tuple(int(v) for v in rim) + (255,), width=width)
    return img


def main() -> int:
    ap = argparse.ArgumentParser(description='라라톡 PC 아이콘 만들기')
    ap.add_argument('--source', default=str(APP.parent / 'estimate-studio-repo' / 'icon-512.png'))
    ap.add_argument('--app', default=str(APP), help='laratalk-pc 폴더(기본: 이 스크립트의 한 단계 위)')
    args = ap.parse_args()

    src_path = Path(args.source)
    if not src_path.is_file():
        raise SystemExit(f'원본 그림이 없습니다: {src_path}\n(--source 로 라라톡 icon-512.png 경로를 주세요)')
    app = Path(args.app).resolve()
    assets = app / 'assets'
    assets.mkdir(parents=True, exist_ok=True)

    src = Image.open(src_path).convert('RGB')
    if src.width != src.height:
        raise SystemExit(f'정사각형 그림이 아닙니다: {src.size}')
    cx, cy, r = find_circle(np.asarray(src))
    circle = (cx, cy, r - TRIM)
    log(f'원본: {src_path} ({src.width}×{src.height})')
    log(f'동그라미: 중심 ({circle[0]:.1f}, {circle[1]:.1f})  반지름 {circle[2]:.1f}')

    made: list[Path] = []
    for size, name in PNG_SIZES:
        img = rounded_rgba(src, size, circle)
        out = assets / name
        img.save(out, 'PNG', optimize=True)
        made.append(out)
        log(f'  {out.relative_to(app)}  {size}×{size}  ({out.stat().st_size:,} bytes)')

    # 예전 경로(public/icon-192.png)도 같은 그림으로 맞춰 둔다
    compat = app / 'public' / 'icon-192.png'
    if compat.parent.is_dir():
        rounded_rgba(src, 192, circle).save(compat, 'PNG', optimize=True)
        log(f'  {compat.relative_to(app)}  192×192  ({compat.stat().st_size:,} bytes)')

    # .ico — 크기마다 직접 만든 그림을 넣는다(Pillow 가 다시 줄이면 흰 테가 생긴다)
    frames = [rounded_rgba(src, s, circle) for s in ICO_SIZES]
    ico = assets / 'laratalk.ico'
    big = frames[ICO_SIZES.index(256)]
    big.save(ico, 'ICO', sizes=[(s, s) for s in ICO_SIZES], append_images=frames, bitmap_format='bmp')
    made.append(ico)
    with Image.open(ico) as chk:
        got = sorted(chk.ico.sizes())
    want = sorted((s, s) for s in ICO_SIZES)
    if got != want:
        raise SystemExit(f'.ico 크기가 기대와 다릅니다: {got} (기대 {want})')
    log(f'  {ico.relative_to(app)}  {", ".join(f"{s}×{s}" for s in ICO_SIZES)}  ({ico.stat().st_size:,} bytes)')

    log('')
    log('완성: ' + ', '.join(p.name for p in made))
    return 0


if __name__ == '__main__':
    sys.exit(main())
