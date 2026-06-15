// foam3d.js — generates a 3D-printable foam model from face measurements
// Uses Three.js (loaded globally) + custom binary STL writer

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Build foam geometry and return as a Three.js BufferGeometry.
 * @param {object} measurements  - output of extractMeasurements()
 * @param {object} headset       - entry from HEADSETS
 * @returns {THREE.BufferGeometry}
 */
function buildFoamGeometry(measurements, headset) {
  const {
    foamWidth, foamHeight, foamCornerRadius,
    lensRadius, lensIPD, lensOffsetY,
    noseCutWidth, noseCutHeight, noseCutOffsetY,
    minThickness, maxThickness,
  } = headset;

  // Scale thickness to face depth measurements
  const depthScale = clamp(measurements.faceDepthRatio, 0, 1);
  const baseThickness = lerp(minThickness, maxThickness, depthScale);

  // ── 1. Build 2-D outline with holes ───────────────────────────────────────
  const outerShape = roundedRect(foamWidth, foamHeight, foamCornerRadius);

  // Eye holes — slightly larger than lens for clearance
  const clearance = 1.5;
  const leftEye  = circleHole(-lensIPD / 2, lensOffsetY, lensRadius + clearance);
  const rightEye = circleHole( lensIPD / 2, lensOffsetY, lensRadius + clearance);
  outerShape.holes.push(leftEye, rightEye);

  // Nose cutout — arch shape
  const noseCut = archHole(0, noseCutOffsetY, noseCutWidth, noseCutHeight);
  outerShape.holes.push(noseCut);

  // ── 2. Extrude flat ───────────────────────────────────────────────────────
  const extrudeSettings = {
    depth: baseThickness,
    bevelEnabled: false,
    steps: 4,        // more steps = smoother depth deformation
  };

  const geometry = new THREE.ExtrudeGeometry(outerShape, extrudeSettings);
  geometry.computeVertexNormals();

  // ── 3. Deform the back face to match face contour ─────────────────────────
  deformBackFace(geometry, measurements, headset, baseThickness);

  // ── 4. Clean up and centre ────────────────────────────────────────────────
  geometry.computeVertexNormals();
  geometry.center();

  return geometry;
}

/**
 * Export a Three.js BufferGeometry to a binary STL Blob.
 */
function exportSTL(geometry) {
  // Three.js STLExporter from the addons (loaded separately) or inline:
  if (typeof THREE !== 'undefined' && THREE.STLExporter) {
    const exporter = new THREE.STLExporter();
    const mesh = new THREE.Mesh(geometry);
    const result = exporter.parse(mesh, { binary: true });
    return new Blob([result], { type: 'model/stl' });
  }
  // Inline fallback — write binary STL directly from geometry
  return writeBinarySTL(geometry);
}

// ─── Internal helpers ────────────────────────────────────────────────────────

function roundedRect(w, h, r) {
  const hw = w / 2, hh = h / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-hw + r, -hh);
  shape.lineTo( hw - r, -hh);
  shape.quadraticCurveTo( hw, -hh,  hw, -hh + r);
  shape.lineTo( hw,  hh - r);
  shape.quadraticCurveTo( hw,  hh,  hw - r,  hh);
  shape.lineTo(-hw + r,  hh);
  shape.quadraticCurveTo(-hw,  hh, -hw,  hh - r);
  shape.lineTo(-hw, -hh + r);
  shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  return shape;
}

function circleHole(cx, cy, r, segments = 48) {
  const path = new THREE.Path();
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    i === 0 ? path.moveTo(x, y) : path.lineTo(x, y);
  }
  path.closePath();
  return path;
}

function archHole(cx, cy, w, h) {
  const hw = w / 2, r = hw;
  const path = new THREE.Path();
  path.moveTo(cx - hw, cy);
  path.lineTo(cx - hw, cy + h - r);
  path.quadraticCurveTo(cx - hw, cy + h, cx, cy + h);
  path.quadraticCurveTo(cx + hw, cy + h, cx + hw, cy + h - r);
  path.lineTo(cx + hw, cy);
  path.closePath();
  return path;
}

/**
 * Deform back-face vertices so the foam follows the face contour.
 * The ExtrudeGeometry puts z=0 on the front (headset side) and z=depth on the back (face side).
 * We push back-face vertices inward to create a contoured depression.
 */
function deformBackFace(geometry, measurements, headset, baseThickness) {
  const pos = geometry.attributes.position;
  const { foamWidth, foamHeight, lensOffsetY } = headset;

  // Contour parameters derived from face measurements (mm)
  const noseBridgeDepth = clamp(measurements.noseBridgeDepth, 2, 12);    // how deep nose bridge dips in
  const cheekboneWidth  = clamp(measurements.faceWidth, 100, 180);       // mm
  const browRidgeDepth  = clamp(measurements.browRidgeDepth, 1, 8);

  const backZ = baseThickness; // which z-level is the back face

  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    // Only touch back-face vertices (z ≈ baseThickness)
    if (Math.abs(z - backZ) > 0.5) continue;

    const x = pos.getX(i);
    const y = pos.getY(i);

    // Normalised position on foam face
    const nx = x / (foamWidth  / 2);   // -1 to 1
    const ny = y / (foamHeight / 2);   // -1 to 1

    // 1. Nose bridge concavity — strongest at centre top
    const noseFactor = Math.exp(-(nx*nx * 8 + (ny - 0.1) * (ny - 0.1) * 6));
    const noseDepress = noseBridgeDepth * noseFactor;

    // 2. Brow ridge — slight protrusion above eyes
    const browFactor = Math.exp(-(nx*nx * 2 + (ny - 0.55) * (ny - 0.55) * 20));
    const browRaise = browRidgeDepth * browFactor;

    // 3. Cheek fill — push foam outward at cheekbone lateral edges
    const cheekFactor = Math.exp(-((Math.abs(nx) - 0.7) * (Math.abs(nx) - 0.7) * 8
                                 + (ny + 0.3) * (ny + 0.3) * 6));
    const cheekFill = 2.5 * cheekFactor * clamp(cheekboneWidth / 140 - 0.6, 0, 1);

    // 4. General spherical dome to cup the face
    const domeFactor = 1 - Math.sqrt(clamp(nx*nx * 0.7 + ny*ny * 0.5, 0, 1));
    const domeDepress = 3.0 * domeFactor;

    const delta = -noseDepress + browRaise + cheekFill + domeDepress;
    pos.setZ(i, z + delta);
  }

  pos.needsUpdate = true;
}

// ─── Inline binary STL writer ────────────────────────────────────────────────

function writeBinarySTL(geometry) {
  // Ensure non-indexed
  const geo = geometry.index ? geometry.toNonIndexed() : geometry;
  const positions = geo.attributes.position;
  const triCount  = positions.count / 3;

  const buffer = new ArrayBuffer(84 + triCount * 50);
  const view   = new DataView(buffer);

  // 80-byte header
  const header = 'Custom Foam Maker — foam3d.js';
  for (let i = 0; i < 80; i++) {
    view.setUint8(i, i < header.length ? header.charCodeAt(i) : 0);
  }
  view.setUint32(80, triCount, true);

  let offset = 84;
  const _v  = new THREE.Vector3();
  const _a  = new THREE.Vector3();
  const _b  = new THREE.Vector3();
  const _c  = new THREE.Vector3();
  const _n  = new THREE.Vector3();
  const _cb = new THREE.Vector3();
  const _ab = new THREE.Vector3();

  for (let i = 0; i < triCount; i++) {
    const base = i * 3;
    _a.fromBufferAttribute(positions, base);
    _b.fromBufferAttribute(positions, base + 1);
    _c.fromBufferAttribute(positions, base + 2);

    _cb.subVectors(_c, _b);
    _ab.subVectors(_a, _b);
    _n.crossVectors(_cb, _ab).normalize();

    view.setFloat32(offset,      _n.x, true); offset += 4;
    view.setFloat32(offset,      _n.y, true); offset += 4;
    view.setFloat32(offset,      _n.z, true); offset += 4;

    view.setFloat32(offset,      _a.x, true); offset += 4;
    view.setFloat32(offset,      _a.y, true); offset += 4;
    view.setFloat32(offset,      _a.z, true); offset += 4;

    view.setFloat32(offset,      _b.x, true); offset += 4;
    view.setFloat32(offset,      _b.y, true); offset += 4;
    view.setFloat32(offset,      _b.z, true); offset += 4;

    view.setFloat32(offset,      _c.x, true); offset += 4;
    view.setFloat32(offset,      _c.y, true); offset += 4;
    view.setFloat32(offset,      _c.z, true); offset += 4;

    view.setUint16(offset, 0, true); offset += 2; // attribute byte count
  }

  return new Blob([buffer], { type: 'model/stl' });
}

// ─── Utilities ───────────────────────────────────────────────────────────────

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function lerp(a, b, t)    { return a + (b - a) * t; }
