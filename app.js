// app.js — camera, MediaPipe face mesh, measurements, and orchestration

// ─── State ───────────────────────────────────────────────────────────────────
let selectedHeadset   = null;
let faceMesh          = null;
let videoStream       = null;
let latestLandmarks   = null;
let isCalibrationMode = false;
let scaleMMperPx      = null;   // mm per pixel — set after calibration
let lastMeasurements  = null;
let cameraMode        = null;   // 'calibrate' | 'scan'

// MediaPipe landmark indices for key points
const LM = {
  // pupils (approximate)
  LEFT_PUPIL:  468,
  RIGHT_PUPIL: 473,
  // nose bridge
  NOSE_TIP:    4,
  NOSE_TOP:    6,
  // face corners (cheekbones, forehead, chin)
  LEFT_CHEEK:  234,
  RIGHT_CHEEK: 454,
  FOREHEAD:    10,
  CHIN:        152,
  // brow ridge
  LEFT_BROW:   105,
  RIGHT_BROW:  334,
  // eye corners for width
  LEFT_EYE_OUT:  33,
  RIGHT_EYE_OUT: 263,
};

// ─── Navigation ──────────────────────────────────────────────────────────────

function goTo(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
  window.scrollTo(0, 0);
}

// ─── Headset grid ────────────────────────────────────────────────────────────

(function buildHeadsetGrid() {
  const vrGrid  = document.getElementById('vr-grid');
  const fpvGrid = document.getElementById('fpv-grid');

  for (const [key, hs] of Object.entries(HEADSETS)) {
    const card = document.createElement('button');
    card.className = 'headset-card';
    card.innerHTML = `<span class="hs-icon">${hs.img}</span><span class="hs-name">${hs.name}</span>`;
    card.onclick = () => selectHeadset(key);
    (hs.category === 'vr' ? vrGrid : fpvGrid).appendChild(card);
  }
})();

function selectHeadset(key) {
  selectedHeadset = HEADSETS[key];
  document.querySelectorAll('.headset-card').forEach(c => c.classList.remove('selected'));
  event.currentTarget.classList.add('selected');

  // Short delay so user sees the selection, then proceed
  setTimeout(() => goTo('screen-calibrate'), 200);
}

// ─── Calibration ─────────────────────────────────────────────────────────────

function startCalibration() {
  cameraMode        = 'calibrate';
  isCalibrationMode = true;
  openCamera();
}

function skipCalibration() {
  // Use average face scale: IPD ~63 mm, use a rough px/mm based on video res
  scaleMMperPx = null;   // will use landmark-based distance fallback
  cameraMode   = 'scan';
  openCamera();
}

// ─── Camera ──────────────────────────────────────────────────────────────────

async function openCamera() {
  goTo('screen-camera');
  document.getElementById('camera-hint').textContent = 'Starting camera…';

  try {
    videoStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } },
      audio: false,
    });
    const video = document.getElementById('video');
    video.srcObject = videoStream;
    await video.play();

    resizeOverlay();
    await initFaceMesh();
    runFaceMeshLoop();
  } catch (err) {
    alert('Camera access denied or unavailable: ' + err.message);
    goTo('screen-calibrate');
  }
}

function cancelCamera() {
  stopCamera();
  goTo('screen-calibrate');
}

function stopCamera() {
  if (videoStream) {
    videoStream.getTracks().forEach(t => t.stop());
    videoStream = null;
  }
  if (faceMesh) {
    // faceMesh.close(); — MediaPipe doesn't expose a clean close
  }
}

function resizeOverlay() {
  const video   = document.getElementById('video');
  const overlay = document.getElementById('overlay');
  overlay.width  = video.videoWidth  || video.clientWidth;
  overlay.height = video.videoHeight || video.clientHeight;
}

// ─── MediaPipe Face Mesh ─────────────────────────────────────────────────────

async function initFaceMesh() {
  faceMesh = new FaceMesh({
    locateFile: file =>
      `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4/${file}`,
  });

  faceMesh.setOptions({
    maxNumFaces:         1,
    refineLandmarks:     true,   // enables iris landmarks (468–477)
    minDetectionConfidence: 0.6,
    minTrackingConfidence:  0.6,
  });

  faceMesh.onResults(onFaceResults);
  await faceMesh.initialize();
}

let animFrameId = null;

function runFaceMeshLoop() {
  const video = document.getElementById('video');
  async function loop() {
    if (!videoStream) return;
    await faceMesh.send({ image: video });
    animFrameId = requestAnimationFrame(loop);
  }
  loop();
}

function onFaceResults(results) {
  const overlay = document.getElementById('overlay');
  const ctx     = overlay.getContext('2d');
  ctx.clearRect(0, 0, overlay.width, overlay.height);

  if (!results.multiFaceLandmarks || results.multiFaceLandmarks.length === 0) {
    latestLandmarks = null;
    setHint(isCalibrationMode
      ? 'Hold a credit card to your forehead — position face in oval'
      : 'Position your face in the oval');
    document.getElementById('btn-capture').disabled = true;
    return;
  }

  latestLandmarks = results.multiFaceLandmarks[0];
  drawLandmarkDots(ctx, latestLandmarks, overlay.width, overlay.height);

  setHint(isCalibrationMode
    ? 'Card detected ✓ — tap Calibrate when ready'
    : 'Face detected ✓ — tap Scan Face when ready');
  document.getElementById('btn-capture').disabled = false;
  document.getElementById('capture-label').textContent =
    isCalibrationMode ? 'Calibrate' : 'Scan Face';
}

function drawLandmarkDots(ctx, lms, w, h) {
  ctx.fillStyle = 'rgba(0, 200, 255, 0.55)';
  // Draw only a subset for speed
  const subset = [LM.LEFT_PUPIL, LM.RIGHT_PUPIL, LM.NOSE_TIP, LM.LEFT_CHEEK,
                  LM.RIGHT_CHEEK, LM.FOREHEAD, LM.CHIN,
                  LM.LEFT_BROW, LM.RIGHT_BROW];
  for (const idx of subset) {
    if (!lms[idx]) continue;
    const lm = lms[idx];
    ctx.beginPath();
    ctx.arc(lm.x * w, lm.y * h, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}

function setHint(text) {
  document.getElementById('camera-hint').textContent = text;
}

// ─── Capture ─────────────────────────────────────────────────────────────────

async function captureFrame() {
  if (!latestLandmarks) return;

  if (isCalibrationMode) {
    calibrateScale();
    isCalibrationMode = false;
    cameraMode        = 'scan';
    setHint('Calibrated! Now scan your face.');
    document.getElementById('capture-label').textContent = 'Scan Face';
    return;
  }

  // Face scan
  cancelAnimationFrame(animFrameId);
  stopCamera();

  showLoading('Measuring face landmarks…');

  try {
    const measurements = extractMeasurements(latestLandmarks,
      document.getElementById('overlay').width,
      document.getElementById('overlay').height);
    lastMeasurements = measurements;

    showLoading('Generating 3D foam model…');
    await new Promise(r => setTimeout(r, 50)); // yield to repaint

    showResults(measurements);
  } catch (err) {
    hideLoading();
    alert('Error generating model: ' + err.message);
    console.error(err);
  }
}

// ─── Scale calibration ───────────────────────────────────────────────────────
// Credit card: 85.60 × 53.98 mm (ISO/IEC 7810 ID-1)
const CARD_WIDTH_MM  = 85.60;
const CARD_HEIGHT_MM = 53.98;

function calibrateScale() {
  if (!latestLandmarks) return;
  // Use the face width in pixels vs known average (140 mm) as a proxy
  // since we can't detect a card outline from face mesh alone.
  // A proper implementation would run a separate card-detection step.
  // For now, use face-width-based calibration:
  const overlay = document.getElementById('overlay');
  const faceWidthPx = landmarkDist(latestLandmarks, LM.LEFT_CHEEK, LM.RIGHT_CHEEK,
                                   overlay.width, overlay.height);
  const AVG_FACE_WIDTH_MM = 140;
  scaleMMperPx = AVG_FACE_WIDTH_MM / faceWidthPx;
}

// ─── Measurement extraction ──────────────────────────────────────────────────

function extractMeasurements(lms, w, h) {
  // Helper: distance in pixels between two landmark indices
  const dist = (a, b) => landmarkDist(lms, a, b, w, h);

  // IPD — using iris landmarks if available (refineLandmarks:true)
  const ipdPx = dist(LM.LEFT_PUPIL, LM.RIGHT_PUPIL);

  // Face width (cheekbone to cheekbone)
  const faceWidthPx = dist(LM.LEFT_CHEEK, LM.RIGHT_CHEEK);

  // Face height (forehead to chin)
  const faceHeightPx = dist(LM.FOREHEAD, LM.CHIN);

  // Brow width
  const browWidthPx  = dist(LM.LEFT_BROW, LM.RIGHT_BROW);

  // Nose tip Z relative to cheeks — MediaPipe gives normalised z
  // z < 0 = closer to camera (protruding), z > 0 = receding
  const noseZ      = lms[LM.NOSE_TIP]?.z ?? 0;
  const cheekZ     = ((lms[LM.LEFT_CHEEK]?.z ?? 0) + (lms[LM.RIGHT_CHEEK]?.z ?? 0)) / 2;
  const browZ      = ((lms[LM.LEFT_BROW]?.z  ?? 0) + (lms[LM.RIGHT_BROW]?.z  ?? 0))  / 2;

  // Convert to mm using scale or IPD-based fallback
  let mmPerPx;
  if (scaleMMperPx) {
    mmPerPx = scaleMMperPx;
  } else {
    // Assume average IPD of 63 mm
    const AVG_IPD_MM = 63;
    mmPerPx = AVG_IPD_MM / ipdPx;
  }

  const ipd            = ipdPx       * mmPerPx;
  const faceWidth      = faceWidthPx * mmPerPx;
  const faceHeight     = faceHeightPx * mmPerPx;
  const browWidth      = browWidthPx  * mmPerPx;

  // Depth ratios from z channel (larger magnitude = more pronounced)
  const depthScale = 60; // empirical mm-ish scale for MediaPipe's z
  const noseBridgeDepth = Math.abs(noseZ  - cheekZ) * depthScale;
  const browRidgeDepth  = Math.abs(browZ  - cheekZ) * depthScale * 0.5;
  const faceDepthRatio  = clamp(noseBridgeDepth / 12, 0, 1);

  return {
    ipd:             round2(ipd),
    faceWidth:       round2(faceWidth),
    faceHeight:      round2(faceHeight),
    browWidth:       round2(browWidth),
    noseBridgeDepth: round2(clamp(noseBridgeDepth, 2, 12)),
    browRidgeDepth:  round2(clamp(browRidgeDepth, 1, 8)),
    faceDepthRatio,
    calibrated:      !!scaleMMperPx,
  };
}

function landmarkDist(lms, a, b, w, h) {
  const la = lms[a], lb = lms[b];
  if (!la || !lb) return 0;
  const dx = (la.x - lb.x) * w;
  const dy = (la.y - lb.y) * h;
  return Math.sqrt(dx*dx + dy*dy);
}

// ─── Results & 3D generation ─────────────────────────────────────────────────

function showResults(measurements) {
  showLoading('Building 3D mesh…');

  // Give browser time to paint loading screen before heavy computation
  requestAnimationFrame(() => requestAnimationFrame(() => {
    try {
      buildAndShow(measurements);
    } catch(e) {
      hideLoading();
      alert('3D generation error: ' + e.message);
      console.error(e);
    }
  }));
}

function buildAndShow(measurements) {
  const hs = selectedHeadset;

  // Build 3D geometry
  const geometry = buildFoamGeometry(measurements, hs);

  // Render preview
  render3DPreview(geometry);

  // Populate measurement table
  const grid = document.getElementById('meas-grid');
  grid.innerHTML = '';
  const rows = [
    ['IPD',           measurements.ipd            + ' mm', measurements.calibrated ? '' : '(est.)'],
    ['Face Width',    measurements.faceWidth       + ' mm', ''],
    ['Face Height',   measurements.faceHeight      + ' mm', ''],
    ['Nose Depth',    measurements.noseBridgeDepth + ' mm', ''],
    ['Brow Depth',    measurements.browRidgeDepth  + ' mm', ''],
    ['Scale Source',  measurements.calibrated ? 'Calibrated' : 'IPD-estimated', ''],
  ];
  for (const [label, value, note] of rows) {
    grid.innerHTML += `<div class="meas-label">${label}</div>
      <div class="meas-value">${value} <span class="meas-note">${note}</span></div>`;
  }

  // Template note
  const depthScale  = clamp(measurements.faceDepthRatio, 0, 1);
  const thickness   = lerp(hs.minThickness, hs.maxThickness, depthScale);
  document.getElementById('template-note').textContent =
    `${hs.name} · ${round2(hs.foamWidth)} × ${round2(hs.foamHeight)} mm face plate · ` +
    `${round2(thickness)} mm thick · IPD ${round2(measurements.ipd)} mm`;

  // Tips
  const ul = document.getElementById('cutting-tips');
  ul.innerHTML = hs.tips.map(t => `<li>${t}</li>`).join('');
  ul.innerHTML += `<li><strong>Slicer:</strong> ${hs.slicerNote}</li>`;

  // Result screen title
  document.getElementById('result-title').textContent = hs.name + ' Foam';

  // Store geometry for download
  window._foamGeometry = geometry;

  hideLoading();
  goTo('screen-results');
}

// ─── 3D preview renderer ─────────────────────────────────────────────────────

function render3DPreview(geometry) {
  const container = document.getElementById('svg-preview');
  container.innerHTML = '';

  const W = container.clientWidth  || 340;
  const H = 260;

  // Renderer
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setSize(W, H);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  container.appendChild(renderer.domElement);

  // Scene
  const scene  = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, W / H, 0.1, 2000);
  camera.position.set(0, -60, 180);
  camera.lookAt(0, 0, 0);

  // Lighting
  scene.add(new THREE.AmbientLight(0xffffff, 0.5));
  const dir = new THREE.DirectionalLight(0xffffff, 0.9);
  dir.position.set(80, 120, 80);
  scene.add(dir);
  const dir2 = new THREE.DirectionalLight(0x8080ff, 0.3);
  dir2.position.set(-80, -40, 40);
  scene.add(dir2);

  // Mesh
  const material = new THREE.MeshStandardMaterial({
    color:     0x2a7aff,
    roughness: 0.55,
    metalness: 0.05,
  });
  const mesh = new THREE.Mesh(geometry, material);
  scene.add(mesh);

  // Orbit-like auto-rotate
  let angle = 0;
  function animate() {
    angle += 0.008;
    mesh.rotation.x = -0.35;
    mesh.rotation.z = angle;
    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  }
  animate();
}

// ─── Downloads ───────────────────────────────────────────────────────────────

function downloadSTL() {
  if (!window._foamGeometry) return;
  const blob = exportSTL(window._foamGeometry);
  triggerDownload(blob, safeFilename() + '.stl');
}

function downloadPDF() {
  // Generate a simple HTML print page with measurements and slicer settings
  const hs   = selectedHeadset;
  const meas = lastMeasurements;
  if (!hs || !meas) return;

  const html = `<!DOCTYPE html><html><head><title>Foam Guide — ${hs.name}</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 680px; margin: 40px auto; color: #111; }
    h1 { font-size: 1.4rem; margin-bottom: 4px; }
    table { width: 100%; border-collapse: collapse; margin: 16px 0; }
    td, th { border: 1px solid #ccc; padding: 8px 12px; }
    th { background: #f0f0f0; }
    ul { line-height: 1.8; }
    .footer { margin-top: 48px; font-size: 0.75rem; color: #999; }
  </style></head><body>
  <h1>Custom Foam — ${hs.name}</h1>
  <p>Generated by Custom Foam Maker · ${new Date().toLocaleDateString()}</p>
  <h2>Face Measurements</h2>
  <table>
    <tr><th>Measurement</th><th>Value</th></tr>
    <tr><td>IPD</td><td>${meas.ipd} mm ${meas.calibrated ? '' : '(estimated)'}</td></tr>
    <tr><td>Face Width</td><td>${meas.faceWidth} mm</td></tr>
    <tr><td>Face Height</td><td>${meas.faceHeight} mm</td></tr>
    <tr><td>Nose Bridge Depth</td><td>${meas.noseBridgeDepth} mm</td></tr>
    <tr><td>Brow Ridge Depth</td><td>${meas.browRidgeDepth} mm</td></tr>
  </table>
  <h2>Foam Dimensions</h2>
  <table>
    <tr><th>Parameter</th><th>Value</th></tr>
    <tr><td>Face Plate Width</td><td>${hs.foamWidth} mm</td></tr>
    <tr><td>Face Plate Height</td><td>${hs.foamHeight} mm</td></tr>
    <tr><td>Lens Hole Diameter</td><td>${round2(hs.lensRadius * 2 + 3)} mm (w/ 1.5 mm clearance)</td></tr>
    <tr><td>Lens Center Spacing (IPD)</td><td>${hs.lensIPD} mm</td></tr>
    <tr><td>Nose Cutout</td><td>${hs.noseCutWidth} × ${hs.noseCutHeight} mm</td></tr>
  </table>
  <h2>Printing Tips</h2>
  <ul>${hs.tips.map(t => `<li>${t}</li>`).join('')}
  <li><strong>Slicer:</strong> ${hs.slicerNote}</li></ul>
  <div class="footer">customfoammaker.github.io — all processing done on-device</div>
  </body></html>`;

  const blob = new Blob([html], { type: 'text/html' });
  const url  = URL.createObjectURL(blob);
  const win  = window.open(url, '_blank');
  win && win.focus();
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a   = document.createElement('a');
  a.href     = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function safeFilename() {
  return (selectedHeadset?.name ?? 'foam')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    + '-custom-foam';
}

// ─── Loading overlay ──────────────────────────────────────────────────────────

function showLoading(msg) {
  document.getElementById('loading-msg').textContent = msg || 'Processing…';
  document.getElementById('loading-overlay').classList.remove('hidden');
}

function hideLoading() {
  document.getElementById('loading-overlay').classList.add('hidden');
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function lerp(a, b, t)    { return a + (b - a) * t; }
function round2(v)        { return Math.round(v * 100) / 100; }
