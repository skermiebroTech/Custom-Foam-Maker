'use strict';

// ── Landmark indices ──────────────────────────────────────────────────────────
const LM = {
  LEFT_PUPIL:   468,  // iris centre (refineLandmarks required)
  RIGHT_PUPIL:  473,
  NOSE_TIP:     4,
  NOSE_ROOT:    168,  // between the eyes — minimal z offset, good lateral ref
  LEFT_CHEEK:   234,
  RIGHT_CHEEK:  454,
  FOREHEAD:     10,
  CHIN:         152,
  LEFT_BROW:    105,
  RIGHT_BROW:   334,
};

// ── Step definitions ──────────────────────────────────────────────────────────
// MediaPipe coords: x=0 left edge, x=1 right edge of raw (non-mirrored) frame.
// For a person looking straight at the camera:
//   their anatomical LEFT cheek appears at x≈0.7 (right side of raw frame)
//   their anatomical RIGHT cheek appears at x≈0.3 (left side of raw frame)
// When they turn head LEFT: nose root & tip both shift toward x≈1 (image right)
//   noseRoot shifts because the face centre moves
//   noseTip shifts MORE because of its z-protrusion — that extra shift = depth signal
// When they turn RIGHT: nose root & tip shift toward x≈0.

const STEPS = [
  {
    key:      'left',
    icon:     '↺',
    title:    'Turn head LEFT',
    subhint:  'Slowly turn until you can see your right ear — keep eyes level',
    btnLabel: 'Capture Left View',
    guidePos: 'left',
    // Validation: nose tip shifted noticeably RIGHT of nose root in raw coords
    validate(lm) {
      if (!lm) return false;
      const shift = (lm[LM.NOSE_TIP]?.x ?? 0.5) - (lm[LM.NOSE_ROOT]?.x ?? 0.5);
      return shift > 0.04;
    },
  },
  {
    key:      'center',
    icon:     '⦿',
    title:    'Face Forward',
    subhint:  'Look straight into the camera, head level and still',
    btnLabel: 'Capture Front View',
    guidePos: 'center',
    validate(lm) {
      if (!lm) return false;
      const shift = Math.abs((lm[LM.NOSE_TIP]?.x ?? 0.5) - (lm[LM.NOSE_ROOT]?.x ?? 0.5));
      return shift < 0.025;
    },
  },
  {
    key:      'right',
    icon:     '↻',
    title:    'Turn head RIGHT',
    subhint:  'Slowly turn until you can see your left ear — keep eyes level',
    btnLabel: 'Capture Right View',
    guidePos: 'right',
    // Validation: nose tip shifted noticeably LEFT of nose root
    validate(lm) {
      if (!lm) return false;
      const shift = (lm[LM.NOSE_ROOT]?.x ?? 0.5) - (lm[LM.NOSE_TIP]?.x ?? 0.5);
      return shift > 0.04;
    },
  },
  {
    key:      'ipdNear',
    icon:     '👁',
    title:    'IPD — Look Near',
    subhint:  'Stare directly at the dot on screen — eyes focused on the phone',
    btnLabel: 'Capture Near',
    guidePos: 'ipd',
    validate(lm) { return !!lm?.[LM.LEFT_PUPIL] && !!lm?.[LM.RIGHT_PUPIL]; },
  },
  {
    key:      'ipdFar',
    icon:     '🎯',
    title:    'IPD — Look Far',
    subhint:  'Look at something 3+ metres away (a mark on the wall). Do not look at your phone.',
    btnLabel: 'Capture Far',
    guidePos: 'ipd',
    validate(lm) { return !!lm?.[LM.LEFT_PUPIL] && !!lm?.[LM.RIGHT_PUPIL]; },
  },
];

// ── App state ─────────────────────────────────────────────────────────────────
let selectedHeadset  = null;
let faceMesh         = null;
let videoStream      = null;
let latestLandmarks  = null;
let lastMeasurements = null;
let animFrameId      = null;
let currentStepIdx   = 0;

const captures = { left: null, center: null, right: null, ipdNear: null, ipdFar: null };

// ── Navigation ────────────────────────────────────────────────────────────────
function goTo(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
  window.scrollTo(0, 0);
}

// ── Headset grid ──────────────────────────────────────────────────────────────
(function buildHeadsetGrid() {
  for (const [key, hs] of Object.entries(HEADSETS)) {
    const card = document.createElement('button');
    card.className = 'headset-card';
    card.innerHTML = `<span class="hs-icon">${hs.img}</span><span class="hs-name">${hs.name}</span>`;
    card.onclick = () => selectHeadset(key, card);
    document.getElementById(hs.category === 'vr' ? 'vr-grid' : 'fpv-grid').appendChild(card);
  }
})();

function selectHeadset(key, card) {
  selectedHeadset = HEADSETS[key];
  document.querySelectorAll('.headset-card').forEach(c => c.classList.remove('selected'));
  card.classList.add('selected');
  setTimeout(() => startScan(), 250);
}

// ── Scan orchestration ────────────────────────────────────────────────────────
async function startScan() {
  // Reset captures and step counter
  Object.keys(captures).forEach(k => captures[k] = null);
  currentStepIdx = 0;

  goTo('screen-scan');
  buildStepDots();

  try {
    videoStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } },
      audio: false,
    });
    const video = document.getElementById('video');
    video.srcObject = videoStream;
    await video.play();
    resizeOverlay();

    if (!faceMesh) await initFaceMesh();
    runFaceMeshLoop();
    renderStep(currentStepIdx);
  } catch (err) {
    alert('Camera error: ' + err.message);
    goTo('screen-select');
  }
}

function cancelScan() {
  stopCamera();
  goTo('screen-select');
}

function restartScan() {
  stopCamera();
  startScan();
}

// ── Step UI ───────────────────────────────────────────────────────────────────
function buildStepDots() {
  const dotsEl = document.getElementById('step-dots');
  dotsEl.innerHTML = '';
  STEPS.forEach((_, i) => {
    const d = document.createElement('div');
    d.className = 'step-dot';
    d.id = `dot-${i}`;
    dotsEl.appendChild(d);
  });
}

function renderStep(idx) {
  const step = STEPS[idx];
  document.getElementById('step-counter').textContent = `Step ${idx + 1} / ${STEPS.length}`;
  document.getElementById('step-icon').textContent    = step.icon;
  document.getElementById('step-title').textContent   = step.title;
  document.getElementById('step-subhint').textContent = step.subhint;
  document.getElementById('capture-label').textContent = step.btnLabel;
  document.getElementById('btn-capture').disabled     = true;

  // Dots
  document.querySelectorAll('.step-dot').forEach((d, i) => {
    d.classList.toggle('done',   i < idx);
    d.classList.toggle('active', i === idx);
  });

  // Guide oval position
  const oval = document.getElementById('guide-oval');
  oval.className = 'guide-oval guide-' + step.guidePos;

  // IPD dot
  const dot = document.getElementById('ipd-dot');
  dot.classList.toggle('hidden', step.guidePos !== 'ipd');

  // Validation badge
  document.getElementById('validation-badge').classList.add('hidden');
}

// ── Camera ────────────────────────────────────────────────────────────────────
function stopCamera() {
  cancelAnimationFrame(animFrameId);
  animFrameId = null;
  if (videoStream) { videoStream.getTracks().forEach(t => t.stop()); videoStream = null; }
}

function resizeOverlay() {
  const v = document.getElementById('video');
  const o = document.getElementById('overlay');
  o.width  = v.videoWidth  || v.clientWidth;
  o.height = v.videoHeight || v.clientHeight;
}

// ── MediaPipe ─────────────────────────────────────────────────────────────────
async function initFaceMesh() {
  faceMesh = new FaceMesh({
    locateFile: f => `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4/${f}`,
  });
  faceMesh.setOptions({
    maxNumFaces:            1,
    refineLandmarks:        true,
    minDetectionConfidence: 0.6,
    minTrackingConfidence:  0.6,
  });
  faceMesh.onResults(onFaceResults);
  await faceMesh.initialize();
}

function runFaceMeshLoop() {
  const video = document.getElementById('video');
  const loop = async () => {
    if (!videoStream) return;
    await faceMesh.send({ image: video });
    animFrameId = requestAnimationFrame(loop);
  };
  loop();
}

function onFaceResults(results) {
  const overlay = document.getElementById('overlay');
  const ctx     = overlay.getContext('2d');
  ctx.clearRect(0, 0, overlay.width, overlay.height);

  if (!results.multiFaceLandmarks?.length) {
    latestLandmarks = null;
    document.getElementById('btn-capture').disabled = true;
    document.getElementById('validation-badge').classList.add('hidden');
    return;
  }

  latestLandmarks = results.multiFaceLandmarks[0];
  drawMesh(ctx, latestLandmarks, overlay.width, overlay.height);

  const step    = STEPS[currentStepIdx];
  const isValid = step.validate(latestLandmarks);

  document.getElementById('btn-capture').disabled = !isValid;
  document.getElementById('validation-badge').classList.toggle('hidden', !isValid);
}

function drawMesh(ctx, lm, w, h) {
  // Draw key landmark dots
  const pts = [LM.LEFT_PUPIL, LM.RIGHT_PUPIL, LM.NOSE_TIP, LM.NOSE_ROOT,
               LM.LEFT_CHEEK, LM.RIGHT_CHEEK, LM.FOREHEAD, LM.CHIN,
               LM.LEFT_BROW, LM.RIGHT_BROW];
  ctx.fillStyle = 'rgba(0, 212, 255, 0.7)';
  for (const idx of pts) {
    if (!lm[idx]) continue;
    ctx.beginPath();
    ctx.arc(lm[idx].x * w, lm[idx].y * h, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  // Connect key lines
  ctx.strokeStyle = 'rgba(0, 212, 255, 0.3)';
  ctx.lineWidth = 1;
  const lines = [
    [LM.LEFT_CHEEK, LM.RIGHT_CHEEK],
    [LM.FOREHEAD, LM.CHIN],
    [LM.LEFT_PUPIL, LM.RIGHT_PUPIL],
    [LM.LEFT_BROW, LM.RIGHT_BROW],
    [LM.NOSE_ROOT, LM.NOSE_TIP],
  ];
  for (const [a, b] of lines) {
    if (!lm[a] || !lm[b]) continue;
    ctx.beginPath();
    ctx.moveTo(lm[a].x * w, lm[a].y * h);
    ctx.lineTo(lm[b].x * w, lm[b].y * h);
    ctx.stroke();
  }
}

// ── Step capture ──────────────────────────────────────────────────────────────
function captureStep() {
  if (!latestLandmarks) return;
  const step = STEPS[currentStepIdx];

  const overlay = document.getElementById('overlay');
  captures[step.key] = {
    landmarks: latestLandmarks.map(l => ({ x: l.x, y: l.y, z: l.z })), // snapshot
    videoW: overlay.width,
    videoH: overlay.height,
  };

  // Flash feedback
  flashCapture();

  currentStepIdx++;

  if (currentStepIdx < STEPS.length) {
    renderStep(currentStepIdx);
  } else {
    // All steps done — process
    stopCamera();
    processCaptures();
  }
}

function flashCapture() {
  const overlay = document.getElementById('overlay');
  const ctx = overlay.getContext('2d');
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.fillRect(0, 0, overlay.width, overlay.height);
  setTimeout(() => ctx.clearRect(0, 0, overlay.width, overlay.height), 120);
}

// ── Measurement reconstruction ────────────────────────────────────────────────
async function processCaptures() {
  showLoading('Reconstructing face geometry…');
  await tick();

  try {
    const meas = extractMeasurements(captures);
    lastMeasurements = meas;

    showLoading('Building 3D foam mesh…');
    await tick();

    buildAndShow(meas);
  } catch (err) {
    hideLoading();
    console.error(err);
    alert('Processing error: ' + err.message);
  }
}

function extractMeasurements({ left, center, right, ipdNear, ipdFar }) {
  const cLm = center.landmarks;
  const cW  = center.videoW;
  const cH  = center.videoH;

  // ── Scale from front view (face width) ──────────────────────────────────────
  // In MediaPipe raw coords, LEFT_CHEEK.x > RIGHT_CHEEK.x for a frontal face.
  const faceWidthPx  = pxDist(cLm, LM.LEFT_CHEEK, LM.RIGHT_CHEEK, cW, cH);
  const faceHeightPx = pxDist(cLm, LM.FOREHEAD, LM.CHIN, cW, cH);
  const browWidthPx  = pxDist(cLm, LM.LEFT_BROW,  LM.RIGHT_BROW,  cW, cH);

  // Initial mm/px estimate using average face width (140 mm)
  const AVG_FACE_W = 140;
  let mmPerPx = AVG_FACE_W / faceWidthPx;

  // ── True IPD via two-photo technique ────────────────────────────────────────
  // Near photo: eyes converged → pupils closer together
  // Far  photo: eyes nearly parallel → pupils further apart = true far IPD
  const ipdNearPx = pxDist(ipdNear.landmarks, LM.LEFT_PUPIL, LM.RIGHT_PUPIL, ipdNear.videoW, ipdNear.videoH);
  const ipdFarPx  = pxDist(ipdFar.landmarks,  LM.LEFT_PUPIL, LM.RIGHT_PUPIL, ipdFar.videoW,  ipdFar.videoH);

  // The far photo gives true far IPD in pixels; scale with our mmPerPx estimate
  const ipdFarMM  = ipdFarPx  * (pxDist(ipdFar.landmarks,  LM.LEFT_CHEEK, LM.RIGHT_CHEEK, ipdFar.videoW,  ipdFar.videoH) > 0
    ? AVG_FACE_W / pxDist(ipdFar.landmarks, LM.LEFT_CHEEK, LM.RIGHT_CHEEK, ipdFar.videoW, ipdFar.videoH)
    : mmPerPx);
  const ipdNearMM = ipdNearPx * (pxDist(ipdNear.landmarks, LM.LEFT_CHEEK, LM.RIGHT_CHEEK, ipdNear.videoW, ipdNear.videoH) > 0
    ? AVG_FACE_W / pxDist(ipdNear.landmarks, LM.LEFT_CHEEK, LM.RIGHT_CHEEK, ipdNear.videoW, ipdNear.videoH)
    : mmPerPx);

  // Sanity check: far IPD should be 50–80 mm, convergence 2–8 mm
  const ipd = clamp(ipdFarMM, 50, 80);
  const convergenceMM = clamp(ipdFarMM - ipdNearMM, 0, 10);

  // Re-calibrate scale using confirmed IPD (more accurate than avg face width)
  if (ipd > 55 && ipd < 75) {
    mmPerPx = ipd / ipdFarPx;
  }

  const faceWidthMM  = faceWidthPx  * mmPerPx;
  const faceHeightMM = faceHeightPx * mmPerPx;
  const browWidthMM  = browWidthPx  * mmPerPx;

  // ── Nose depth from side views ───────────────────────────────────────────────
  // When head turns by angle α, the nose protrusion (depth d) causes the nose tip
  // to shift by d·sin(α) pixels in image-x relative to the nose root.
  // We can estimate sin(α) by comparing visible face width in side view vs front view:
  //   visible_span_side / visible_span_front = cos(α)  →  sin(α) = √(1−cos²α)

  function sideNoseDepthPx(capSide) {
    const lm = capSide.landmarks;
    const w  = capSide.videoW;
    const h  = capSide.videoH;

    // Face x-span visible in this side view (smaller than front due to rotation)
    const sideSpanPx = pxDist(lm, LM.LEFT_CHEEK, LM.RIGHT_CHEEK, w, h);
    const cosA       = clamp(sideSpanPx / faceWidthPx, 0, 1);
    const sinA       = Math.sqrt(1 - cosA * cosA);
    if (sinA < 0.05) return 0;  // face not rotated enough for reliable reading

    // Lateral shift of nose tip vs nose root (both should be near face-centre at x=0)
    const shiftPx = Math.abs((lm[LM.NOSE_TIP]?.x ?? 0.5) - (lm[LM.NOSE_ROOT]?.x ?? 0.5)) * w;
    return shiftPx / sinA;
  }

  const noseDepthPxLeft  = sideNoseDepthPx(left);
  const noseDepthPxRight = sideNoseDepthPx(right);
  // Average the two; fall back to MediaPipe z if side views didn't rotate enough
  let noseBridgeDepthMM = ((noseDepthPxLeft + noseDepthPxRight) / 2) * mmPerPx;

  // MediaPipe z fallback: z is in the same scale as x (face width)
  const noseZ  = cLm[LM.NOSE_TIP]?.z  ?? 0;
  const cheekZ = ((cLm[LM.LEFT_CHEEK]?.z ?? 0) + (cLm[LM.RIGHT_CHEEK]?.z ?? 0)) / 2;
  const zDepthMM = Math.abs(noseZ - cheekZ) * faceWidthMM;

  if (noseBridgeDepthMM < 2 || noseBridgeDepthMM > 30) {
    noseBridgeDepthMM = zDepthMM; // fall back if side-view reading is out of range
  }
  noseBridgeDepthMM = clamp(noseBridgeDepthMM, 3, 25);

  // Brow depth from z channel (centre view, reliable for brow ridge)
  const browZ        = ((cLm[LM.LEFT_BROW]?.z ?? 0) + (cLm[LM.RIGHT_BROW]?.z ?? 0)) / 2;
  const browRidgeMM  = clamp(Math.abs(browZ - cheekZ) * faceWidthMM * 0.5, 1, 8);

  const faceDepthRatio = clamp(noseBridgeDepthMM / 20, 0, 1);

  return {
    ipd:             round2(ipd),
    convergenceMM:   round2(convergenceMM),
    faceWidth:       round2(faceWidthMM),
    faceHeight:      round2(faceHeightMM),
    browWidth:       round2(browWidthMM),
    noseBridgeDepth: round2(noseBridgeDepthMM),
    browRidgeDepth:  round2(browRidgeMM),
    faceDepthRatio,
    depthMap: buildDepthMap(center, faceWidthMM, mmPerPx, noseBridgeDepthMM),
  };
}

/**
 * Build a calibrated 3D point cloud from the front-view MediaPipe landmarks.
 * Each point: {x, y, z} in mm, face-centred.
 * z > 0 = protrudes toward the camera (toward the headset when worn).
 * z = 0 at the cheeks (reference plane).
 * Calibrated using noseBridgeDepthMM from side-view triangulation.
 */
function buildDepthMap(centerCap, faceWidthMM, mmPerPx, noseBridgeDepthMM) {
  const lm = centerCap.landmarks;
  const w  = centerCap.videoW;
  const h  = centerCap.videoH;

  // Face centre in pixel coords
  const cx = ((lm[LM.LEFT_CHEEK]?.x ?? 0.7) + (lm[LM.RIGHT_CHEEK]?.x ?? 0.3)) / 2 * w;
  const cy = ((lm[LM.FOREHEAD]?.y   ?? 0.2)  + (lm[LM.CHIN]?.y       ?? 0.8))  / 2 * h;

  // MediaPipe z convention: smaller z = closer to camera.
  // Cheeks are the flattest part of the face — use them as z=0 reference.
  const cheekZ = ((lm[LM.LEFT_CHEEK]?.z ?? 0) + (lm[LM.RIGHT_CHEEK]?.z ?? 0)) / 2;

  // Raw relative depth of nose tip vs cheeks (in MediaPipe face-width units).
  // cheekZ > noseZ  (nose is closer to camera, has smaller z in MediaPipe space).
  const noseZRaw = lm[LM.NOSE_TIP]?.z ?? cheekZ;
  const relNoseDepth = (cheekZ - noseZRaw) * faceWidthMM; // mm, uncalibrated

  // Scale all z values so that the nose depth matches the side-view measurement.
  const zScale = (relNoseDepth > 0.5) ? noseBridgeDepthMM / relNoseDepth : 1;

  const pts = [];
  for (const p of lm) {
    if (!p) continue;
    const px = (p.x * w - cx) * mmPerPx;     // mm from face centre, +x = right
    const py = -(p.y * h - cy) * mmPerPx;    // mm from face centre, +y = up (flip camera y)
    // z: positive = protrudes toward camera (toward headset)
    const pz = (cheekZ - p.z) * faceWidthMM * zScale;
    pts.push({ x: px, y: py, z: pz });
  }
  return pts;
}

// ── Pixel distance helper ─────────────────────────────────────────────────────
function pxDist(lm, a, b, w, h) {
  const la = lm[a], lb = lm[b];
  if (!la || !lb) return 1;
  const dx = (la.x - lb.x) * w;
  const dy = (la.y - lb.y) * h;
  return Math.sqrt(dx * dx + dy * dy);
}

// ── Build & show results ──────────────────────────────────────────────────────
function buildAndShow(meas) {
  const hs = selectedHeadset;

  const geometry = buildFoamGeometry(meas, hs);
  render3DPreview(geometry);
  window._foamGeometry = geometry;

  // Measurements table
  const grid = document.getElementById('meas-grid');
  grid.innerHTML = '';
  const rows = [
    ['Far IPD',         meas.ipd             + ' mm'],
    ['Convergence',     meas.convergenceMM   + ' mm'],
    ['Face Width',      meas.faceWidth       + ' mm'],
    ['Face Height',     meas.faceHeight      + ' mm'],
    ['Nose Depth',      meas.noseBridgeDepth + ' mm'],
    ['Brow Depth',      meas.browRidgeDepth  + ' mm'],
  ];
  for (const [label, value] of rows) {
    grid.innerHTML += `<div class="meas-label">${label}</div><div class="meas-value">${value}</div>`;
  }

  const depth = lerp(hs.minThickness, hs.maxThickness, meas.faceDepthRatio);
  document.getElementById('template-note').textContent =
    `${hs.name} · ${hs.foamWidth}×${hs.foamHeight} mm · ${round2(depth)} mm thick · IPD ${meas.ipd} mm`;

  document.getElementById('result-title').textContent = hs.name + ' Foam';

  const ul = document.getElementById('cutting-tips');
  ul.innerHTML = hs.tips.map(t => `<li>${t}</li>`).join('');
  ul.innerHTML += `<li><strong>Slicer:</strong> ${hs.slicerNote}</li>`;

  hideLoading();
  goTo('screen-results');
}

// ── 3D preview ────────────────────────────────────────────────────────────────
function render3DPreview(geometry) {
  const container = document.getElementById('svg-preview');
  container.innerHTML = '';
  const W = container.clientWidth || 340, H = 260;

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setSize(W, H);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  container.appendChild(renderer.domElement);

  const scene  = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, W / H, 0.1, 2000);
  camera.position.set(0, -55, 185);
  camera.lookAt(0, 0, 0);

  scene.add(new THREE.AmbientLight(0xffffff, 0.5));
  const d1 = new THREE.DirectionalLight(0xffffff, 0.9); d1.position.set(80, 120, 80); scene.add(d1);
  const d2 = new THREE.DirectionalLight(0x80a0ff, 0.3); d2.position.set(-80, -40, 40); scene.add(d2);

  const mat  = new THREE.MeshStandardMaterial({ color: 0x2a7aff, roughness: 0.55, metalness: 0.05 });
  const mesh = new THREE.Mesh(geometry, mat);
  scene.add(mesh);

  let angle = 0;
  const animate = () => {
    angle += 0.008;
    mesh.rotation.x = -0.35;
    mesh.rotation.z = angle;
    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  };
  animate();
}

// ── Downloads ─────────────────────────────────────────────────────────────────
function downloadSTL() {
  if (!window._foamGeometry) return;
  const blob = exportSTL(window._foamGeometry);
  triggerDownload(blob, safeFilename() + '.stl');
}

function downloadGuide() {
  const hs = selectedHeadset, m = lastMeasurements;
  if (!hs || !m) return;
  const html = `<!DOCTYPE html><html><head><title>Foam Guide — ${hs.name}</title>
<style>body{font-family:system-ui,sans-serif;max-width:680px;margin:40px auto;color:#111}
h2{margin-top:24px}table{width:100%;border-collapse:collapse;margin:12px 0}
td,th{border:1px solid #ccc;padding:8px 12px}th{background:#f0f0f0}
ul{line-height:1.9}.footer{margin-top:48px;font-size:.75rem;color:#999}</style></head><body>
<h1>Custom Foam — ${hs.name}</h1>
<p>Generated ${new Date().toLocaleDateString()} · customfoammaker.github.io</p>
<h2>Face Measurements</h2>
<table>
<tr><th>Measurement</th><th>Value</th><th>Method</th></tr>
<tr><td>Far IPD</td><td>${m.ipd} mm</td><td>Two-photo technique</td></tr>
<tr><td>Eye convergence</td><td>${m.convergenceMM} mm</td><td>Near vs far photo delta</td></tr>
<tr><td>Face width</td><td>${m.faceWidth} mm</td><td>Cheekbone to cheekbone</td></tr>
<tr><td>Face height</td><td>${m.faceHeight} mm</td><td>Forehead to chin</td></tr>
<tr><td>Nose bridge depth</td><td>${m.noseBridgeDepth} mm</td><td>Side-view triangulation</td></tr>
<tr><td>Brow ridge depth</td><td>${m.browRidgeDepth} mm</td><td>Landmark z-channel</td></tr>
</table>
<h2>Foam Dimensions</h2>
<table>
<tr><th>Parameter</th><th>Value</th></tr>
<tr><td>Face plate</td><td>${hs.foamWidth} × ${hs.foamHeight} mm</td></tr>
<tr><td>Lens hole ⌀</td><td>${round2(hs.lensRadius * 2 + 3)} mm (w/ 1.5 mm clearance)</td></tr>
<tr><td>Lens spacing</td><td>${hs.lensIPD} mm</td></tr>
<tr><td>Nose cutout</td><td>${hs.noseCutWidth} × ${hs.noseCutHeight} mm</td></tr>
</table>
<h2>Printing Tips</h2>
<ul>${hs.tips.map(t => `<li>${t}</li>`).join('')}
<li><strong>Slicer:</strong> ${hs.slicerNote}</li></ul>
<div class="footer">All processing done on-device — no data was uploaded.</div>
</body></html>`;
  const w = window.open(URL.createObjectURL(new Blob([html], { type: 'text/html' })), '_blank');
  w && w.focus();
}

function triggerDownload(blob, filename) {
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob), download: filename,
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function safeFilename() {
  return (selectedHeadset?.name ?? 'foam').toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-custom-foam';
}

// ── Loading ───────────────────────────────────────────────────────────────────
function showLoading(msg) {
  document.getElementById('loading-msg').textContent = msg;
  document.getElementById('loading-overlay').classList.remove('hidden');
}
function hideLoading() {
  document.getElementById('loading-overlay').classList.add('hidden');
}

// ── Utilities ─────────────────────────────────────────────────────────────────
const tick   = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function lerp(a, b, t)    { return a + (b - a) * t; }
function round2(v)        { return Math.round(v * 100) / 100; }
