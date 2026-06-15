# Custom Foam Maker

A browser-based tool that scans your face and generates a 3D-printable foam gasket custom-fitted to your head, for VR headsets and FPV goggles. Runs entirely in Safari — no app download, no data leaves your device.

## How it works

Inspired by the Big Screen Beyond face scan process. Uses a 5-step guided capture:

| Step | What you do | What it measures |
|------|-------------|-----------------|
| 1 | Turn head left | Right-profile depth for nose reconstruction |
| 2 | Face forward | Face width, height, brow measurements |
| 3 | Turn head right | Left-profile depth for nose reconstruction |
| 4 | Look at the dot on screen | Pupil positions with eyes converged (near IPD) |
| 5 | Look at something 3m+ away | Pupil positions with eyes relaxed (far IPD) |

**Nose depth** is extracted geometrically: when the face rotates by angle α, the nose tip shifts laterally by `noseDepth × sin(α)` pixels relative to the nose root. sin(α) is estimated from how much the visible face width compresses.

**True far IPD** comes from the difference in pupil positions between steps 4 and 5 — the same two-photo technique used by Big Screen Beyond.

The resulting measurements drive a Three.js foam mesh whose back face is contoured to your face via inverse-distance-weighted interpolation across all 468 MediaPipe face landmarks. Download as a binary STL, slice in Cura or PrusaSlicer, print in TPU.

## Supported devices

**VR headsets**
- Meta Quest 2, 3, Pro
- Valve Index
- PlayStation VR2
- Pico 4

**FPV goggles**
- DJI Goggles 2, Integra, FPV V2
- HDZero Goggles (dimensions from official CAD faceplate)
- Fatshark HDO2, Recon 3
- Walksnail Avatar Goggles
- Skyzone Cobra X

## Files

```
index.html   — app shell (4 screens: landing, headset select, scan, results)
style.css    — dark mobile-first UI, iPhone safe areas
headsets.js  — foam dimensions, lens IPD, nose cutout specs for each device
app.js       — camera, MediaPipe orchestration, multi-view measurement extraction
foam3d.js    — Three.js foam mesh builder + binary STL exporter
_config.yml  — GitHub Pages config
```

## Deploy to GitHub Pages

```bash
git init
git add .
git commit -m "initial commit"
gh repo create custom-foam-maker --public --source=. --push
```

Then go to the repo → Settings → Pages → Branch: `main` → Save.

## Requirements

- iPhone or Android with a front-facing camera
- Safari (iOS) or Chrome (Android) — camera access required
- For best results: MediaPipe loads ~8 MB of model weights on first use (cached after)

## Printing tips

- **Material:** TPU 95A for most headsets; TPU 87A for extra squish on long sessions
- **Infill:** 15–25% gyroid
- **Layer height:** 0.2 mm — print face-contact side UP for smoothest surface
- **Supports:** not needed
- Run your slicer's mesh repair (Cura auto-detects; PrusaSlicer: Analysis → Fix through Netfabb) before slicing

## Privacy

All processing — camera feed, landmark detection, mesh generation — runs locally in your browser. No images, measurements, or personal data are transmitted anywhere.
