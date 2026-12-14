#!/usr/bin/env python3
"""Train a one-class YOLO detector at 320px and export a browser-compatible ONNX."""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import onnxruntime as ort
from ultralytics import YOLO

EXPECTED_INPUT = (1, 3, 320, 320)
EXPECTED_OUTPUT = (1, 5, 2100)


def fixed_shape(shape: list[object]) -> tuple[int, ...]:
    if any(not isinstance(dim, int) for dim in shape):
        raise AssertionError(f"Expected a static ONNX shape, got {shape}")
    return tuple(shape)  # type: ignore[arg-type]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", default="dataset_yolo/data.yaml")
    parser.add_argument("--base", default="yolov8n.pt", help="Ultralytics base checkpoint")
    parser.add_argument("--project", default="runs_antikamera")
    parser.add_argument("--name", default="lens320")
    parser.add_argument("--epochs", type=int, default=90)
    parser.add_argument("--batch", type=int, default=32)
    parser.add_argument("--device", default="", help="e.g. 0 for CUDA, or cpu")
    parser.add_argument("--destination", default="site/ml/best.onnx")
    args = parser.parse_args()

    model = YOLO(args.base)
    train_args = dict(data=args.data, epochs=args.epochs, imgsz=320, batch=args.batch,
                      single_cls=True, patience=20, mosaic=0.5, scale=0.3,
                      fliplr=0.5, hsv_v=0.4, project=args.project, name=args.name)
    if args.device:
        train_args["device"] = args.device
    model.train(**train_args)

    best_pt = Path(args.project) / args.name / "weights" / "best.pt"
    if not best_pt.is_file():
        raise FileNotFoundError(f"Training did not produce {best_pt}")
    best_model = YOLO(str(best_pt))
    exported = Path(best_model.export(format="onnx", imgsz=320, opset=17,
                                      simplify=True, dynamic=False, half=False))
    session = ort.InferenceSession(str(exported), providers=["CPUExecutionProvider"])
    inp, out = session.get_inputs()[0], session.get_outputs()[0]
    input_shape, output_shape = fixed_shape(inp.shape), fixed_shape(out.shape)
    print(f"Input : name={inp.name}, shape={input_shape}, type={inp.type}")
    print(f"Output: name={out.name}, shape={output_shape}, type={out.type}")
    assert inp.name == "images", f"Expected input name 'images', got {inp.name!r}"
    assert input_shape == EXPECTED_INPUT, f"Expected {EXPECTED_INPUT}, got {input_shape}"
    assert inp.type == "tensor(float)", f"Expected float32 input, got {inp.type}"
    assert out.name == "output0", f"Expected output name 'output0', got {out.name!r}"
    assert output_shape == EXPECTED_OUTPUT, f"Expected {EXPECTED_OUTPUT}, got {output_shape}"
    assert out.type == "tensor(float)", f"Expected float32 output, got {out.type}"
    result = session.run([out.name], {inp.name: np.zeros(EXPECTED_INPUT, dtype=np.float32)})[0]
    assert tuple(result.shape) == EXPECTED_OUTPUT, f"Unexpected inference output {result.shape}"

    destination = Path(args.destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    # Copy only after all checks pass; never overwrite the app model with an
    # incompatible dynamic, multi-class, or non-320 export.
    import shutil
    shutil.copy2(exported, destination)
    print(f"Signature and dummy inference OK. Compatible export copied to {destination}")


if __name__ == "__main__":
    main()
