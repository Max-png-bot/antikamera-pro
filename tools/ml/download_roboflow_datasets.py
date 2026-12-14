#!/usr/bin/env python3
"""Download selected public Roboflow datasets and merge their YOLO labels.

API key must be provided via ROBOFLOW_API_KEY environment variable. Dataset
images are kept in their published train/valid/test splits; classes are mapped
to the app's single `lens` class by default. This script does not train or
replace the production ONNX model unless explicitly requested with --train.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class DatasetSpec:
    workspace: str
    project: str
    version: int
    include_classes: tuple[str, ...] | None = None

    @property
    def slug(self) -> str:
        return f"{self.workspace}__{self.project}__v{self.version}"


DATASETS = (
    DatasetSpec("fyp-tom7w", "pinhole", 3),
    # Exclude phone/sticker categories; mapping those into `lens` would poison positives.
    DatasetSpec("daftenp", "camera-lens-detection", 3, ("lens_back", "lens_front")),
    DatasetSpec("hidden-camera-monlt", "hidden-camera-detection-udrw8", 3),
    DatasetSpec("object-detection-3fmys", "webcam-object-detect", 2),
    DatasetSpec("myworkspace-anl7e", "spy-cameras", 1),
)
SPLIT_NAMES = {"train": "train", "valid": "val", "val": "val", "test": "test"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


def parse_yolo_classes(dataset_dir: Path) -> list[str]:
    """Read class names from Roboflow's YAML, preferring PyYAML when installed."""
    yaml_path = dataset_dir / "data.yaml"
    if not yaml_path.is_file():
        raise FileNotFoundError(f"Missing Roboflow data.yaml: {yaml_path}")
    try:
        import yaml  # type: ignore
        data = yaml.safe_load(yaml_path.read_text(encoding="utf-8")) or {}
        names = data.get("names", [])
        if isinstance(names, dict):
            names = [names[k] for k in sorted(names, key=lambda x: int(x))]
        if isinstance(names, list):
            return [str(name) for name in names]
    except ImportError:
        pass
    except Exception as exc:
        raise ValueError(f"Could not parse class names in {yaml_path}: {exc}") from exc
    # Minimal fallback for common Roboflow YAML `names: [a, b]` or block list.
    import ast
    lines = yaml_path.read_text(encoding="utf-8").splitlines()
    for i, line in enumerate(lines):
        if line.strip().startswith("names:"):
            value = line.split(":", 1)[1].strip()
            if value:
                try:
                    parsed = ast.literal_eval(value)
                    if isinstance(parsed, (list, tuple)):
                        return [str(x) for x in parsed]
                except (SyntaxError, ValueError):
                    pass
            result = []
            for following in lines[i + 1:]:
                stripped = following.strip()
                if not stripped.startswith("-"):
                    if stripped:
                        break
                    continue
                result.append(stripped[1:].strip().strip("'\""))
            if result:
                return result
    raise ValueError(f"No parseable names list in {yaml_path}")


def remap_yolo_label(source: Path, target: Path, class_count: int,
                     included_ids: set[int] | None = None) -> int:
    """Validate YOLO box/segment rows; map chosen classes to class 0.

    YOLO segmentation polygons are conservatively converted to their enclosing
    axis-aligned box because the browser model consumes detection boxes only.
    """
    rows: list[str] = []
    if source.is_file():
        for line_no, line in enumerate(source.read_text(encoding="utf-8").splitlines(), 1):
            fields = line.split()
            if not fields:
                continue
            try:
                class_id = int(float(fields[0]))
                values = [float(value) for value in fields[1:]]
            except ValueError as exc:
                raise ValueError(f"{source}:{line_no}: invalid YOLO annotation") from exc
            if class_id < 0 or class_id >= class_count:
                raise ValueError(f"{source}:{line_no}: class id {class_id} outside 0..{class_count - 1}")
            if included_ids is not None and class_id not in included_ids:
                continue
            if len(values) == 4:
                cx, cy, width, height = values
            elif len(values) >= 6 and len(values) % 2 == 0:
                # Polygon x/y vertices -> enclosing detection rectangle.
                xs, ys = values[0::2], values[1::2]
                if any(not (0.0 <= value <= 1.0) for value in values):
                    raise ValueError(f"{source}:{line_no}: polygon coordinates must be normalized to [0,1]")
                x1, x2, y1, y2 = min(xs), max(xs), min(ys), max(ys)
                cx, cy, width, height = (x1 + x2) / 2, (y1 + y2) / 2, x2 - x1, y2 - y1
            else:
                raise ValueError(f"{source}:{line_no}: expected YOLO box (4 values) or polygon (>=6 even values), got {len(values)}")
            coords = [cx, cy, width, height]
            if any(not (0.0 <= value <= 1.0) for value in coords) or width <= 0 or height <= 0:
                raise ValueError(f"{source}:{line_no}: bbox must be normalized with positive width and height")
            rows.append("0 " + " ".join(f"{value:.6f}" for value in coords))
    target.write_text("\n".join(rows) + ("\n" if rows else ""), encoding="utf-8")
    return len(rows)


def merge_one_dataset(dataset_dir: Path, spec: DatasetSpec, output: Path,
                      counters: dict[str, int]) -> dict[str, object]:
    names = parse_yolo_classes(dataset_dir)
    if not names:
        raise ValueError(f"No classes listed in {dataset_dir / 'data.yaml'}")
    if spec.include_classes is None:
        included_ids = None
    else:
        missing = sorted(set(spec.include_classes) - set(names))
        if missing:
            raise ValueError(f"Configured classes missing from {spec.slug}: {missing}; found {names}")
        included_ids = {idx for idx, name in enumerate(names) if name in spec.include_classes}
    counts: dict[str, int] = {"images": 0, "boxes": 0}
    split_dirs = sorted(p for p in dataset_dir.iterdir() if p.is_dir() and p.name.lower() in SPLIT_NAMES)
    if not split_dirs:
        raise FileNotFoundError(f"No train/valid/test split folders under {dataset_dir}")
    for src_split_dir in split_dirs:
        split = SPLIT_NAMES[src_split_dir.name.lower()]
        images_dir = src_split_dir / "images"
        labels_dir = src_split_dir / "labels"
        if not images_dir.is_dir():
            # Some exports store images and labels directly under the split.
            images_dir = src_split_dir
            labels_dir = src_split_dir
        for image_path in sorted(p for p in images_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS):
            label_path = labels_dir / f"{image_path.stem}.txt"
            output_index = counters[split]
            counters[split] += 1
            stem = f"{spec.slug}_{output_index:07d}"
            image_dest = output / "images" / split / f"{stem}{image_path.suffix.lower()}"
            label_dest = output / "labels" / split / f"{stem}.txt"
            image_dest.parent.mkdir(parents=True, exist_ok=True)
            label_dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(image_path, image_dest)
            counts["boxes"] += remap_yolo_label(label_path, label_dest, len(names), included_ids)
            counts["images"] += 1
    return {"dataset": spec.slug, "url": f"https://universe.roboflow.com/{spec.workspace}/{spec.project}/dataset/{spec.version}",
            "license": "CC BY 4.0 (verify source page before redistribution)",
            "classes": names,
            "mapped_classes": [names[i] for i in sorted(included_ids)] if included_ids is not None else names,
            **counts}


def write_data_yaml(output: Path) -> None:
    lines = [f"path: {output.resolve().as_posix()}", "train: images/train", "val: images/val"]
    if any((output / "images" / "test").glob("*")):
        lines.append("test: images/test")
    lines += ["nc: 1", "names: ['lens']", ""]
    (output / "data.yaml").write_text("\n".join(lines), encoding="utf-8")


def download_and_merge(api_key: str, cache_dir: Path, output: Path,
                       specs: tuple[DatasetSpec, ...], overwrite: bool) -> dict[str, object]:
    if not api_key or api_key.strip() in {"ВСТАВЬТЕ_СЮДА_ВАШ_API_KEY", "YOUR_API_KEY"}:
        raise ValueError("Set a real Roboflow key in ROBOFLOW_API_KEY; do not hard-code it in source files.")
    if output.exists() and any(output.iterdir()):
        if not overwrite:
            raise FileExistsError(f"Output {output} is not empty; pass --overwrite to rebuild it")
        shutil.rmtree(output)
    output.mkdir(parents=True, exist_ok=True)
    # Import only after validating the key/paths; SDK is not required for tests.
    from roboflow import Roboflow  # type: ignore
    rf = Roboflow(api_key=api_key)
    summaries = []
    counters = {"train": 0, "val": 0, "test": 0}
    for spec in specs:
        print(f"Downloading {spec.workspace}/{spec.project} v{spec.version} …", flush=True)
        local = cache_dir / spec.slug
        local.parent.mkdir(parents=True, exist_ok=True)
        project = rf.workspace(spec.workspace).project(spec.project)
        dataset = project.version(spec.version).download("yolov8", location=str(local), overwrite=overwrite)
        dataset_dir = Path(dataset.location)
        summary = merge_one_dataset(dataset_dir, spec, output, counters)
        summaries.append(summary)
        print(f"  {summary['images']} images, {summary['boxes']} boxes; classes: {summary['classes']}", flush=True)
    if counters["train"] == 0 or counters["val"] == 0:
        raise RuntimeError(f"Need non-empty train and valid splits after merge; counts={counters}")
    write_data_yaml(output)
    report = {"datasets": summaries, "splits": counters, "data_yaml": str(output / "data.yaml")}
    (output / "sources.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=Path("roboflow_downloads"))
    parser.add_argument("--out", type=Path, default=Path("merged_lens_dataset"))
    parser.add_argument("--overwrite", action="store_true", help="replace existing merged output")
    parser.add_argument("--train", action="store_true", help="after merging, run existing trainer to a staged ONNX artifact")
    parser.add_argument("--api-key-env", default="ROBOFLOW_API_KEY", help="environment variable containing the key")
    parser.add_argument("--device", default="", help="training device passed to trainer, e.g. 0 or cpu")
    parser.add_argument("--epochs", type=int, default=90)
    parser.add_argument("--batch", type=int, default=32)
    args = parser.parse_args()
    key = os.environ.get(args.api_key_env, "")
    report = download_and_merge(key, args.cache, args.out, DATASETS, args.overwrite)
    print(f"Merged: {report['splits']}; YAML: {report['data_yaml']}")
    if args.train:
        command = [sys.executable, str(Path(__file__).with_name("train_and_export.py")),
                   "--data", str(args.out / "data.yaml"),
                   "--name", "roboflow_merged_lens320",
                   "--destination", "artifacts/roboflow-merged-lens320.onnx",
                   "--epochs", str(args.epochs), "--batch", str(args.batch)]
        if args.device:
            command += ["--device", args.device]
        print("Starting training; export will be staged under artifacts/, not installed as the live model.")
        subprocess.run(command, check=True)


if __name__ == "__main__":
    main()
