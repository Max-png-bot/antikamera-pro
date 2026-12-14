# Lens model data and training workflow

## Current production contract

The browser loads `site/ml/best.onnx` with ONNX Runtime Web and feeds float32 NCHW RGB tensors of shape `[1,3,320,320]`. `site/ml/lens-core.mjs` decodes the expected single-class output `[1,5,2100]`. Preserve this input/output signature when replacing the deployed model. The current repository does not include the private training dataset or original `.pt` checkpoint.

## 1. Prepare data

Create these local folders (they are git-ignored):

```text
raw_backgrounds/   room, wall, outlet, smoke detector, laptop, TV, curtains,
                   bedding, paintings, ceiling fixtures and spotlights
raw_lenses/        transparent RGBA PNG cutouts of actual camera lenses
```

Use diverse genuine photographs and lens cutouts you have permission to use. Put ceiling lights, spotlights, shiny surfaces, patterns and paintings in the backgrounds; the generator leaves 25% of generated images unlabeled by default. Do not put camera-like objects only in the positive cutouts: genuine negative examples are important. Synthetic compositing is useful for bootstrapping but cannot replace real held-out images and real camera negatives.

Install the generator dependency and create data:

```bash
python -m pip install opencv-python numpy
python tools/ml/generate_dataset.py --total 3000 --seed 20261204
```

The script saves 320×320 images, YOLO text labels and `dataset_yolo/data.yaml`. The validation split is made by **source background**, so generated variants of a single photo do not appear in both train and validation. Use at least two background files; a larger independent validation set is strongly preferred. Default output folders are ignored by git.

Options: `--backgrounds`, `--lenses`, `--out`, `--total`, `--hard-negative-ratio`, and `--seed`. PNG lens images must have a non-empty alpha channel.

## 2. Train and export

Run in a dedicated Python environment, Google Colab or a machine with a supported GPU:

```bash
python -m pip install -r tools/ml/requirements-train.txt
python tools/ml/train_and_export.py --device 0
```

Use `--device cpu` for CPU or omit `--device` to let Ultralytics choose. The script trains a YOLOv8n starting checkpoint at `imgsz=320`, then exports fixed-shape FP32 ONNX. It verifies the exported model by opening it in ONNX Runtime and running a dummy inference. It copies to `site/ml/best.onnx` **only after** these strict checks pass:

```text
images:  float32 [1,3,320,320]
output0: float32 [1,5,2100]
```

If the chosen Ultralytics/export version produces a different signature, the script stops without replacing the app model. Review validation metrics and test the ONNX on real held-out captures before deployment; a passing signature is compatibility, not accuracy.

Artifacts (`runs_antikamera/`, `.pt` checkpoints, generated data and `dataset_yolo/`) are local-only and git-ignored. Do not commit private source photos or unreviewed model weights.

## Runtime acceleration notes

`lens.worker.mjs` remains WASM-only. The checked-in ONNX Runtime Web bundle is the WASM build; declaring `webgpu`/`webgl` providers in the session would not make those backends available. WASM SIMD is selected by the bundled runtime automatically; there is no `ort.env.wasm.simd = true` switch to enable it. The worker now requests graph optimization and uses up to four WASM threads only when the browser reports cross-origin isolation and `SharedArrayBuffer`; if threaded initialization fails, it retries single-threaded. Current hosting does not configure COOP/COEP, so the normal deployment remains single-threaded. No 60–80 ms / 10–14 FPS performance guarantee is made: benchmark actual target phones/browsers and inspect end-to-end capture/inference timing before changing hosting headers or runtime providers.
