#!/usr/bin/env python3
"""Create a reproducible YOLO dataset by compositing lens cutouts on backgrounds.

Input: raw_backgrounds/* and transparent RGBA PNGs in raw_lenses/*.
Output: dataset_yolo/{images,labels}/{train,val} and data.yaml.
"""
from __future__ import annotations

import argparse
import random
from pathlib import Path

import cv2
import numpy as np

IMAGE_SIZE = 320
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


def image_files(folder: Path, extensions: set[str]) -> list[Path]:
    return sorted(p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in extensions)


def augment_lens(lens: np.ndarray, rng: random.Random) -> np.ndarray:
    if lens.ndim != 3 or lens.shape[2] < 4:
        raise ValueError("lens cutout must be RGBA with an alpha channel")
    lens = lens[:, :, :4].copy()
    if rng.random() < 0.5:
        lens = cv2.flip(lens, 1)
    h, w = lens.shape[:2]
    angle = rng.uniform(-25, 25)
    matrix = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    lens = cv2.warpAffine(lens, matrix, (w, h), flags=cv2.INTER_LINEAR,
                          borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))
    rgb = lens[:, :, :3].astype(np.float32)
    rgb = np.clip(rgb * rng.uniform(0.65, 1.35) + rng.uniform(-25, 25), 0, 255).astype(np.uint8)
    if rng.random() > 0.4:
        k = rng.choice((3, 5))
        rgb = cv2.GaussianBlur(rgb, (k, k), 0)
    return np.dstack((rgb, lens[:, :, 3]))


def prepare_background(path: Path, rng: random.Random) -> np.ndarray:
    bg = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if bg is None:
        raise ValueError(f"cannot read background: {path}")
    h, w = bg.shape[:2]
    side = min(h, w)
    # Random square crop (when possible) avoids forcing extreme aspect ratios.
    if side > 1 and (h != w or rng.random() > 0.4):
        crop = rng.randint(max(1, int(side * 0.55)), side)
        x = rng.randint(0, w - crop) if w > crop else 0
        y = rng.randint(0, h - crop) if h > crop else 0
        bg = bg[y:y + crop, x:x + crop]
    return cv2.resize(bg, (IMAGE_SIZE, IMAGE_SIZE), interpolation=cv2.INTER_AREA)


def overlay_rgba(bg: np.ndarray, fg: np.ndarray, x: int, y: int) -> None:
    h, w = fg.shape[:2]
    alpha = fg[:, :, 3].astype(np.float32) / 255.0
    alpha = cv2.GaussianBlur(alpha, (3, 3), 0)[:, :, None]
    roi = bg[y:y + h, x:x + w].astype(np.float32)
    blended = roi * (1.0 - alpha) + fg[:, :, :3].astype(np.float32) * alpha
    bg[y:y + h, x:x + w] = np.clip(blended, 0, 255).astype(np.uint8)


def write_sample(out: Path, index: int, split: str, bg: np.ndarray,
                 labels: list[str]) -> None:
    stem = f"sample_{index:05d}"
    img_path = out / "images" / split / f"{stem}.jpg"
    label_path = out / "labels" / split / f"{stem}.txt"
    if not cv2.imwrite(str(img_path), bg, [cv2.IMWRITE_JPEG_QUALITY, 92]):
        raise OSError(f"failed to write image {img_path}")
    label_path.write_text("\n".join(labels) + ("\n" if labels else ""), encoding="utf-8")


def generate(bg_dir: Path, lens_dir: Path, out_dir: Path, total: int,
             hard_negative_ratio: float, seed: int) -> None:
    if total < 10:
        raise ValueError("total must be at least 10 to create train and val splits")
    if not 0 <= hard_negative_ratio <= 1:
        raise ValueError("hard_negative_ratio must be between 0 and 1")
    bg_paths = image_files(bg_dir, IMAGE_EXTS)
    lens_paths = image_files(lens_dir, {".png"})
    if len(bg_paths) < 2 or not lens_paths:
        raise RuntimeError(f"Add at least two backgrounds to {bg_dir} and transparent lens PNGs to {lens_dir}")
    rng = random.Random(seed)
    np_rng = np.random.default_rng(seed)
    lenses: list[np.ndarray] = []
    for path in lens_paths:
        item = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
        if item is not None and item.ndim == 3 and item.shape[2] >= 4 and np.any(item[:, :, 3]):
            lenses.append(item[:, :, :4])
    if not lenses:
        raise RuntimeError(f"No usable RGBA lens PNGs found in {lens_dir}")

    # Split by source background, not by generated sample, preventing near-duplicate
    # background leakage between training and validation.
    bg_order = bg_paths[:]
    rng.shuffle(bg_order)
    val_count = max(1, round(len(bg_order) * 0.1)) if len(bg_order) >= 2 else 0
    val_sources = set(bg_order[:val_count])
    dirs = [out_dir / kind / split for kind in ("images", "labels") for split in ("train", "val")]
    for folder in dirs:
        folder.mkdir(parents=True, exist_ok=True)
    counters = {"train": 0, "val": 0}

    for idx in range(total):
        split = "val" if idx % 10 == 0 and val_count else "train"
        candidates = [p for p in bg_paths if (p in val_sources) == (split == "val")]
        if not candidates:
            candidates = bg_paths
        bg = prepare_background(rng.choice(candidates), rng)
        labels: list[str] = []
        if rng.random() >= hard_negative_ratio:
            count = rng.choices((1, 2, 3), weights=(0.75, 0.20, 0.05), k=1)[0]
            for _ in range(count):
                lens = augment_lens(rng.choice(lenses), rng)
                target_h = rng.choices(
                    (rng.randint(10, 22), rng.randint(23, 50), rng.randint(51, 95)),
                    weights=(0.45, 0.40, 0.15), k=1)[0]
                aspect = lens.shape[1] / max(1, lens.shape[0])
                nw, nh = max(8, int(target_h * aspect)), max(8, target_h)
                if nw > IMAGE_SIZE - 10 or nh > IMAGE_SIZE - 10:
                    continue
                resized = cv2.resize(lens, (nw, nh), interpolation=cv2.INTER_AREA)
                x = rng.randint(5, IMAGE_SIZE - 5 - nw)
                y = rng.randint(5, IMAGE_SIZE - 5 - nh)
                overlay_rgba(bg, resized, x, y)
                labels.append(f"0 {(x + nw / 2) / IMAGE_SIZE:.6f} {(y + nh / 2) / IMAGE_SIZE:.6f} {nw / IMAGE_SIZE:.6f} {nh / IMAGE_SIZE:.6f}")
        if rng.random() > 0.5:
            noise = np_rng.normal(0, rng.uniform(2, 7), bg.shape).astype(np.float32)
            bg = np.clip(bg.astype(np.float32) + noise, 0, 255).astype(np.uint8)
        sample_idx = counters[split]
        counters[split] += 1
        write_sample(out_dir, sample_idx, split, bg, labels)

    yaml = (f"path: {out_dir.resolve().as_posix()}\n"
            "train: images/train\nval: images/val\nnc: 1\nnames: ['lens']\n")
    (out_dir / "data.yaml").write_text(yaml, encoding="utf-8")
    print(f"Generated {total} images ({counters['train']} train, {counters['val']} val) in {out_dir}")
    print("Backgrounds were split by source file; validation is not background-leaked.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backgrounds", type=Path, default=Path("raw_backgrounds"))
    parser.add_argument("--lenses", type=Path, default=Path("raw_lenses"))
    parser.add_argument("--out", type=Path, default=Path("dataset_yolo"))
    parser.add_argument("--total", type=int, default=3000)
    parser.add_argument("--hard-negative-ratio", type=float, default=0.25)
    parser.add_argument("--seed", type=int, default=20261204)
    args = parser.parse_args()
    generate(args.backgrounds, args.lenses, args.out, args.total, args.hard_negative_ratio, args.seed)


if __name__ == "__main__":
    main()
