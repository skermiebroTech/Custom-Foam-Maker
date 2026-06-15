// foam3d.js — 3D-printable foam mesh from multi-view face scan data

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Build a Three.js BufferGeometry for the foam.
 * measurements.depthMap is an array of {x, y, z} face landmark points in mm
 * (face-centred, z positive = toward camera = sticking out).
 */
function buildFoamGeometry(measurements, headset) {
  const {
    foamWidth, foamHeight, foamCornerRadius,
    lensRadius, lensIPD, lensOffsetY,
    noseCutWidth, noseCutHeight, noseCutOffsetY,
    minThickness, maxThickness,
  } = headset;

  const depthScale = clamp(measurements.faceDepthRatio, 0, 1);
  const baseThickness = lerp(minThickness, maxThickness, depthScale);

  // Build outer shape with holes
  const shape = roundedRect(foamWidth, foamHeight, foamCornerRadius);
  shape.holes.push(circleHole(-lensIPD / 2, lensOffsetY, lensRadius + 1.5));
  shape.holes.push(circleHole( lensIPD / 2, lensOffsetY, lensRadius + 1.5));
  shape.holes.push(archHole(0, noseCutOffsetY, noseCutWidth, noseCutHeight));

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: baseThickness,
    bevelEnabled: false,
    steps: 6,
  });

  // Deform the back face to match the real face surface
  deformBackFace(geometry, measurements, headset, baseThickness);

  geometry.computeVertexNormals();
  geometry.center();
  return geometry;
}

function exportSTL(geometry) {
  if (typeof THREE !== 'undefined' && THREE.STLExporter) {
    const result = new THREE.STLExporter().parse(new THREE.Mesh(geometry), { binary: true });
    return new Blob([result], { type: 'model/stl' });
  }
  return writeBinarySTL(geometry);
}

// ─── Shape helpers ────────────────────────────────────────────────────────────

function roundedRect(w, h, r) {
  const hw = w / 2, hh = h / 2;
  const s = new THREE.Shape();
  s.moveTo(-hw + r, -hh);
  s.lineTo( hw - r, -hh);  s.quadraticCurveTo( hw, -hh,  hw, -hh + r);
  s.lineTo( hw,  hh - r);  s.quadraticCurveTo( hw,  hh,  hw - r,  hh);
  s.lineTo(-hw + r,  hh);  s.quadraticCurveTo(-hw,  hh, -hw,  hh - r);
  s.lineTo(-hw, -hh + r);  s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  return s;
}

function circleHole(cx, cy, r, seg = 48) {
  const p = new THREE.Path();
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    i === 0 ? p.moveTo(cx + Math.cos(a)*r, cy + Math.sin(a)*r)
            : p.lineTo(cx + Math.cos(a)*r, cy + Math.sin(a)*r);
  }
  p.closePath();
  return p;
}

function archHole(cx, cy, w, h) {
  const hw = w / 2, r = hw;
  const p = new THREE.Path();
  p.moveTo(cx - hw, cy);
  p.lineTo(cx - hw, cy + h - r);
  p.quadraticCurveTo(cx - hw, cy + h, cx, cy + h);
  p.quadraticCurveTo(cx + hw, cy + h, cx + hw, cy + h - r);
  p.lineTo(cx + hw, cy);
  p.closePath();
  return p;
}

// ─── Face surface deformation ─────────────────────────────────────────────────

/**
 * ExtrudeGeometry places z=0 on the front face (headset contact side)
 * and z=baseThickness on the back face (face contact side).
 * We push back-face vertices along z to match the real face surface.
 *
 * If a depthMap array is available (from the multi-view scan), we interpolate
 * depth from actual face landmarks. Otherwise we use a parametric fallback.
 */
function deformBackFace(geometry, measurements, headset, baseThickness) {
  const pos = geometry.attributes.position;
  const { foamWidth, foamHeight } = headset;
  const backZ = baseThickness;

  // Build a fast lookup from the depthMap if provided
  const depthMap = measurements.depthMap;

  for (let i = 0; i < pos.count; i++) {
    if (Math.abs(pos.getZ(i) - backZ) > 0.5) continue; // only touch back face

    const x = pos.getX(i); // mm from foam centre
    const y = pos.getY(i);

    let delta;
    if (depthMap && depthMap.length > 0) {
      delta = interpolateDepth(x, y, depthMap, measurements, headset);
    } else {
      delta = parametricDepth(x, y, measurements, headset);
    }

    pos.setZ(i, backZ + delta);
  }
  pos.needsUpdate = true;
}

/**
 * Inverse-distance weighted interpolation of face depth from landmark points.
 * depthMap points: {x mm, y mm, z mm} where z>0 = sticking toward camera.
 * We want vertices that stick toward camera to push the foam back face inward
 * (the foam is thinner there) — so delta = z of face at that point.
 */
function interpolateDepth(x, y, depthMap, measurements, headset) {
  // Find the K nearest landmarks and IDW-interpolate their z
  const K = 6;
  let pairs = [];
  for (const p of depthMap) {
    const dx = x - p.x, dy = y - p.y;
    const d2 = dx*dx + dy*dy;
    pairs.push({ z: p.z, d2 });
  }
  pairs.sort((a, b) => a.d2 - b.d2);
  pairs = pairs.slice(0, K);

  let wSum = 0, zSum = 0;
  for (const p of pairs) {
    const w = 1 / (p.d2 + 0.01);
    wSum += w;
    zSum += w * p.z;
  }
  const faceZ = zSum / wSum; // mm: positive = face surface closer to camera here

  // Normalise: the face surface ranges from ~0 (flat) to ~noseBridgeDepth (nose)
  // Push back face outward by faceZ so the foam cups the face correctly
  // Clamp to headset thickness range
  return clamp(faceZ * 0.4, 0, headset.maxThickness - headset.minThickness);
}

/** Parametric fallback when no depthMap is available */
function parametricDepth(x, y, measurements, headset) {
  const { foamWidth, foamHeight, lensOffsetY } = headset;
  const nx = x / (foamWidth / 2);
  const ny = y / (foamHeight / 2);

  const { noseBridgeDepth, browRidgeDepth, faceWidth } = measurements;

  const noseFactor  = Math.exp(-(nx*nx * 8 + (ny - 0.1)*(ny - 0.1) * 6));
  const browFactor  = Math.exp(-(nx*nx * 2 + (ny - 0.55)*(ny - 0.55) * 20));
  const domeFactor  = 1 - Math.sqrt(clamp(nx*nx * 0.7 + ny*ny * 0.5, 0, 1));
  const cheekFactor = Math.exp(-((Math.abs(nx) - 0.7)**2 * 8 + (ny + 0.3)**2 * 6))
                    * clamp(faceWidth / 140 - 0.6, 0, 1);

  return -noseBridgeDepth * noseFactor
       + browRidgeDepth   * browFactor
       + 2.5              * cheekFactor
       + 3.0              * domeFactor;
}

// ─── Inline binary STL writer ─────────────────────────────────────────────────

function writeBinarySTL(geometry) {
  const geo   = geometry.index ? geometry.toNonIndexed() : geometry;
  const pos   = geo.attributes.position;
  const tris  = pos.count / 3;
  const buf   = new ArrayBuffer(84 + tris * 50);
  const view  = new DataView(buf);
  const hdr   = 'Custom Foam Maker — foam3d.js';
  for (let i = 0; i < 80; i++) view.setUint8(i, i < hdr.length ? hdr.charCodeAt(i) : 0);
  view.setUint32(80, tris, true);

  let off = 84;
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
  const N = new THREE.Vector3(), CB = new THREE.Vector3(), AB = new THREE.Vector3();

  for (let i = 0; i < tris; i++) {
    A.fromBufferAttribute(pos, i*3);
    B.fromBufferAttribute(pos, i*3+1);
    C.fromBufferAttribute(pos, i*3+2);
    CB.subVectors(C, B); AB.subVectors(A, B);
    N.crossVectors(CB, AB).normalize();

    for (const v of [N, A, B, C]) {
      view.setFloat32(off, v.x, true); off += 4;
      view.setFloat32(off, v.y, true); off += 4;
      view.setFloat32(off, v.z, true); off += 4;
    }
    view.setUint16(off, 0, true); off += 2;
  }
  return new Blob([buf], { type: 'model/stl' });
}

// ─── Utilities ────────────────────────────────────────────────────────────────
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function lerp(a, b, t)    { return a + (b - a) * t; }
