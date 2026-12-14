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

## 2. Optional: import public Roboflow datasets

`download_roboflow_datasets.py` downloads the five public versions below through the Roboflow SDK, preserves their published train/valid/test splits, prefixes filenames to avoid collisions, validates YOLO annotations, and writes a `sources.json` attribution/class manifest. Camera Lens Detection maps only `lens_back` and `lens_front` to `lens` (phone/sticker categories are intentionally excluded). YOLO polygon segmentation labels are converted to enclosing rectangles; detection-box labels remain unchanged.

| Source/version | Images reported on the Universe page checked 2026-12-04 | License |
|---|---:|---|
| [Pinhole v3](https://universe.roboflow.com/fyp-tom7w/pinhole/dataset/3) | 1,191 | CC BY 4.0 |
| [Camera Lens Detection v3](https://universe.roboflow.com/daftenp/camera-lens-detection/dataset/3) | 1,911 | CC BY 4.0 |
| [Hidden Camera Detection v3](https://universe.roboflow.com/hidden-camera-monlt/hidden-camera-detection-udrw8/dataset/3) | 766 | CC BY 4.0 |
| [Webcam Object Detect v2](https://universe.roboflow.com/object-detection-3fmys/webcam-object-detect/dataset/2) | 286 | CC BY 4.0 |
| [Spy-Cameras v1](https://universe.roboflow.com/myworkspace-anl7e/spy-cameras/dataset/1) | 300 | CC BY 4.0 |

Counts can change if versions are re-generated. Note the supplied estimates are not all accurate: Pinhole v3 currently reports 1,191, not about 614; Spy-Cameras v1 reports 300, not 4,800 (the same project page lists newer versions, so update the pinned version only after reviewing its class semantics and license). These public photos may contain ordinary visible cameras or irrelevant object categories; mapping object categories to `lens` can therefore create false positives. In the downloaded Webcam Object Detect v2, source classes are `dice`, `mplayer`, and `sclock`; inspect those examples carefully before training. The merged run recorded 4,454 images total (3,868 train / 389 val / 197 test). Inspect the `merged_lens_dataset/sources.json` manifest, labels, and sample montages before training. Maintain attribution for CC BY 4.0 sources and check the terms for any derived model/product use.

Put your key in the environment, never in source code or command-line arguments:

```bash
export ROBOFLOW_API_KEY='…'
python -m pip install roboflow pyyaml
python tools/ml/download_roboflow_datasets.py --overwrite
```

The script only downloads and merges by default. To also train, add `--train --device 0`. The resulting model is staged at `artifacts/roboflow-merged-lens320.onnx`; it does **not** overwrite `site/ml/best.onnx`. Review sample predictions and metrics before any promotion. Validation and test splits are kept distinct; the test split is never silently folded into validation.

## 3. Train and export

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
