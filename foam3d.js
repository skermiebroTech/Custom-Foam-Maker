'use strict';
// foam3d.js — Organic foam mesh from calibrated face scan data
//
// Coordinate system (foam space):
//   z = 0           : front face (headset contact side, flat)
//   z = thickness   : back face (face contact side, organic)
//   x = right, y = up (same as headset.lensOffsetY convention)
//
// Face depth map: z > 0 = protrudes toward headset (nose), z < 0 = recessed (eye sockets).
// Foam thickness at (x,y) = baseThickness − faceZ(x,y)
//   → thin at nose (faceZ large), thick at eye sockets (faceZ negative).

// ─── Public API ───────────────────────────────────────────────────────────────

function buildFoamGeometry(measurements, headset) {
  const {
    foamWidth, foamHeight, foamCornerRadius,
    lensRadius, lensIPD, lensOffsetY,
    noseCutWidth, noseCutHeight, noseCutOffsetY,
    minThickness, maxThickness,
  } = headset;

  const depthMap        = measurements.depthMap || [];
  const noseBridgeDepth = measurements.noseBridgeDepth || 12;

  // Base thickness = min + nose depth: cheeks get baseThickness, nose gets minThickness.
  // Cap at maxThickness so the foam still fits the goggle bay.
  const baseThickness = Math.min(maxThickness, minThickness + noseBridgeDepth * 0.9);

  // ── Boundary tests ──────────────────────────────────────────────────────────
  const lensR = lensRadius + 1.5;   // 1.5 mm clearance around lens housing

  function inFoam(x, y) {
    return inRoundedRect(x, y, foamWidth, foamHeight, foamCornerRadius)
        && !inCircle(x, y, -lensIPD / 2, lensOffsetY, lensR)
        && !inCircle(x, y,  lensIPD / 2, lensOffsetY, lensR)
        && !inNoseCutout(x, y, noseCutWidth, noseCutHeight, noseCutOffsetY);
  }

  // ── Face depth at (x, y) via IDW from calibrated depth map ─────────────────
  function faceDepth(x, y) {
    if (depthMap.length === 0) return 0;
    return idwDepth(x, y, depthMap, 8);
  }

  // Foam thickness at (x, y): clamp to headset range.
  // Add 6 mm headroom above maxThickness for deep eye socket recessions.
  function foamThick(x, y) {
    return clamp(baseThickness - faceDepth(x, y), minThickness, maxThickness + 6);
  }

  // ── Grid (≈ 1 mm per cell) ──────────────────────────────────────────────────
  const GW = Math.round(foamWidth);
  const GH = Math.round(foamHeight);
  const W1 = GW + 1, H1 = GH + 1;

  // Precompute grid positions
  const xs = new Float32Array(W1);
  const ys = new Float32Array(H1);
  for (let i = 0; i < W1; i++) xs[i] = (i / GW - 0.5) * foamWidth;
  for (let j = 0; j < H1; j++) ys[j] = (j / GH - 0.5) * foamHeight;

  // Active flag and back-face z for each grid vertex
  const act  = new Uint8Array(W1 * H1);
  const bzV  = new Float32Array(W1 * H1);
  for (let j = 0; j < H1; j++) {
    for (let i = 0; i < W1; i++) {
      const idx = j * W1 + i;
      if (inFoam(xs[i], ys[j])) {
        act[idx] = 1;
        bzV[idx] = foamThick(xs[i], ys[j]);
      }
    }
  }

  const verts = [];  // flat [x,y,z, ...] — 3 floats per vertex, 9 per triangle

  // ── Front face (z = 0, normal −z) ──────────────────────────────────────────
  // Winding for normal −z: BL,TL,BR and TL,TR,BR
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      if (!allActive(act, i, j, W1)) continue;
      const [x0, x1, y0, y1] = [xs[i], xs[i+1], ys[j], ys[j+1]];
      pushTri(verts, x0,y0,0,  x0,y1,0,  x1,y0,0);
      pushTri(verts, x0,y1,0,  x1,y1,0,  x1,y0,0);
    }
  }

  // ── Back face (z = foamThick(x,y), normal +z, organic) ─────────────────────
  // Winding for normal +z: BL,BR,TL and BR,TR,TL
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      if (!allActive(act, i, j, W1)) continue;
      const [x0, x1, y0, y1] = [xs[i], xs[i+1], ys[j], ys[j+1]];
      const bz00 = bzV[j*W1+i], bz10 = bzV[j*W1+i+1];
      const bz01 = bzV[(j+1)*W1+i], bz11 = bzV[(j+1)*W1+i+1];
      pushTri(verts, x0,y0,bz00, x1,y0,bz10, x0,y1,bz01);
      pushTri(verts, x1,y0,bz10, x1,y1,bz11, x0,y1,bz01);
    }
  }

  // ── Perimeter wall (outer boundary, outward-facing normals) ─────────────────
  const outerPts = sampleRoundedRect(foamWidth, foamHeight, foamCornerRadius, 400);
  addWall(verts, outerPts, foamThick, false /* outward */);

  // ── Lens hole walls (inward-facing) ─────────────────────────────────────────
  const lensL = sampleCircle(-lensIPD / 2, lensOffsetY, lensR, 80);
  const lensR_ = sampleCircle( lensIPD / 2, lensOffsetY, lensR, 80);
  addWall(verts, lensL,  foamThick, true /* inward */);
  addWall(verts, lensR_, foamThick, true);

  // ── Nose cutout wall (inward-facing) ────────────────────────────────────────
  const nosePts = sampleNoseCutout(noseCutWidth, noseCutHeight, noseCutOffsetY, 80);
  if (nosePts.length >= 2) addWall(verts, nosePts, foamThick, true);

  // ── Assemble BufferGeometry ─────────────────────────────────────────────────
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  geo.center();
  return geo;
}

function exportSTL(geometry) {
  if (typeof THREE !== 'undefined' && THREE.STLExporter) {
    const result = new THREE.STLExporter().parse(new THREE.Mesh(geometry), { binary: true });
    return new Blob([result], { type: 'model/stl' });
  }
  return writeBinarySTL(geometry);
}

// ─── Grid helpers ─────────────────────────────────────────────────────────────

function allActive(act, i, j, W1) {
  return act[j*W1+i] && act[j*W1+i+1] && act[(j+1)*W1+i] && act[(j+1)*W1+i+1];
}

function pushTri(v, x0,y0,z0, x1,y1,z1, x2,y2,z2) {
  v.push(x0,y0,z0, x1,y1,z1, x2,y2,z2);
}

// ─── Face depth IDW ───────────────────────────────────────────────────────────

function idwDepth(x, y, depthMap, K) {
  // Sort landmarks by proximity to (x,y) and IDW-interpolate their z
  const pairs = [];
  for (const p of depthMap) {
    pairs.push({ z: p.z, d2: (x - p.x) ** 2 + (y - p.y) ** 2 });
  }
  pairs.sort((a, b) => a.d2 - b.d2);

  let wSum = 0, zSum = 0;
  for (let k = 0; k < Math.min(K, pairs.length); k++) {
    const w = 1 / (pairs[k].d2 + 0.25);   // 0.25 mm² prevents divide-by-zero
    wSum += w;
    zSum += w * pairs[k].z;
  }
  return wSum > 0 ? zSum / wSum : 0;
}

// ─── Boundary tests ───────────────────────────────────────────────────────────

function inRoundedRect(x, y, w, h, r) {
  const hw = w / 2, hh = h / 2;
  if (x < -hw || x > hw || y < -hh || y > hh) return false;
  const ixr = hw - r, iyr = hh - r;
  if (Math.abs(x) > ixr && Math.abs(y) > iyr) {
    return (Math.abs(x) - ixr) ** 2 + (Math.abs(y) - iyr) ** 2 <= r * r;
  }
  return true;
}

function inCircle(x, y, cx, cy, r) {
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function inNoseCutout(x, y, w, h, offsetY) {
  // Arch opening upward from offsetY to offsetY + h, width w.
  // The arch top is a semicircle of radius hw. When h <= hw the arch occupies
  // an elliptical region so we test with a scaled ellipse instead.
  const hw = w / 2;
  if (x < -hw || x > hw) return false;
  const topY = offsetY + h;
  if (h <= hw) {
    // Pure ellipse: semi-axes hw (x) and h (y), centred at (0, offsetY)
    if (y < offsetY || y > topY) return false;
    return (x / hw) ** 2 + ((y - offsetY) / h) ** 2 <= 1;
  }
  const archCy = offsetY + h - hw;  // centre of top semicircle
  // Rectangular lower part
  if (y >= offsetY && y <= archCy) return true;
  // Semicircle upper part
  if (y > archCy && y <= topY) return x * x + (y - archCy) ** 2 <= hw * hw;
  return false;
}

// ─── Wall / perimeter generation ──────────────────────────────────────────────

/**
 * Add perimeter or hole wall triangles.
 * pts: array of {x, y} points tracing the boundary CCW from +z.
 * foamThick: function(x,y) → foam thickness at that point.
 * inward: if true, flip winding so normal faces inward (for holes).
 */
function addWall(verts, pts, foamThick, inward) {
  const N = pts.length;
  for (let n = 0; n < N; n++) {
    const p1 = pts[n], p2 = pts[(n + 1) % N];
    const bz1 = foamThick(p1.x, p1.y);
    const bz2 = foamThick(p2.x, p2.y);

    if (inward) {
      // Inward-facing (hole interior wall)
      // Winding: p1_front, p1_back, p2_front and p2_front, p1_back, p2_back
      pushTri(verts, p1.x,p1.y,0, p1.x,p1.y,bz1, p2.x,p2.y,0);
      pushTri(verts, p2.x,p2.y,0, p1.x,p1.y,bz1, p2.x,p2.y,bz2);
    } else {
      // Outward-facing (perimeter outer wall)
      // Winding: p1_front, p2_front, p1_back and p2_front, p2_back, p1_back
      pushTri(verts, p1.x,p1.y,0, p2.x,p2.y,0, p1.x,p1.y,bz1);
      pushTri(verts, p2.x,p2.y,0, p2.x,p2.y,bz2, p1.x,p1.y,bz1);
    }
  }
}

// ─── Boundary samplers ────────────────────────────────────────────────────────

function sampleRoundedRect(w, h, r, N) {
  const hw = w / 2, hh = h / 2;
  const pts = [];
  for (let n = 0; n < N; n++) {
    const angle = (n / N) * Math.PI * 2;  // CCW from +z
    pts.push(roundedRectPoint(angle, hw, hh, r));
  }
  return pts;
}

function roundedRectPoint(angle, hw, hh, r) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const absCos = Math.abs(cos), absSin = Math.abs(sin);

  if (absSin < 1e-9) return { x: Math.sign(cos) * hw, y: 0 };
  if (absCos < 1e-9) return { x: 0, y: Math.sign(sin) * hh };

  // Try horizontal (top/bottom) edge
  const tH = hh / absSin;
  const xH = cos * tH;
  if (Math.abs(xH) <= hw - r) return { x: xH, y: Math.sign(sin) * hh };

  // Try vertical (left/right) edge
  const tW = hw / absCos;
  const yW = sin * tW;
  if (Math.abs(yW) <= hh - r) return { x: Math.sign(cos) * hw, y: yW };

  // Corner arc
  const cx = Math.sign(cos) * (hw - r);
  const cy = Math.sign(sin) * (hh - r);
  const dot = cx * cos + cy * sin;
  const disc = dot * dot - (cx * cx + cy * cy - r * r);
  const t = dot + Math.sqrt(Math.max(0, disc));
  return { x: cos * t, y: sin * t };
}

function sampleCircle(cx, cy, r, N) {
  const pts = [];
  for (let n = 0; n < N; n++) {
    const a = (n / N) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
  return pts;
}

function sampleNoseCutout(w, h, offsetY, N) {
  // Traces the closed nose-cutout boundary CCW from +z.
  const hw = w / 2;
  const pts = [];

  if (h <= hw) {
    // Ellipse: semi-axes hw (x), h (y), centred at (0, offsetY)
    for (let n = 0; n < N; n++) {
      const a = (n / N) * Math.PI * 2;
      pts.push({ x: Math.cos(a) * hw, y: offsetY + Math.sin(a) * h });
    }
    return pts;
  }

  // Arch (rectangle + semicircle top), traced CCW:
  const archCy = offsetY + h - hw;  // centre of top semicircle
  const Narc   = Math.max(16, Math.round(N / 2));
  const Nside  = Math.max(4, Math.round(N * (h - hw) / (h + hw)));

  // Bottom edge: left to right
  pts.push({ x: -hw, y: offsetY });
  pts.push({ x:  hw, y: offsetY });

  // Right side: up
  for (let n = 1; n <= Nside; n++) {
    pts.push({ x: hw, y: lerp(offsetY, archCy, n / Nside) });
  }

  // Top semicircle: from angle 0 (right) to π (left)
  for (let n = 1; n <= Narc; n++) {
    const a = (n / Narc) * Math.PI;
    pts.push({ x: Math.cos(a) * hw, y: archCy + Math.sin(a) * hw });
  }

  // Left side: down
  for (let n = 1; n <= Nside; n++) {
    pts.push({ x: -hw, y: lerp(archCy, offsetY, n / Nside) });
  }

  return pts;
}

// ─── Inline binary STL writer ─────────────────────────────────────────────────

function writeBinarySTL(geometry) {
  const geo  = geometry.index ? geometry.toNonIndexed() : geometry;
  const pos  = geo.attributes.position;
  const tris = pos.count / 3;
  const buf  = new ArrayBuffer(84 + tris * 50);
  const view = new DataView(buf);
  const hdr  = 'Custom Foam Maker — foam3d.js';
  for (let i = 0; i < 80; i++) view.setUint8(i, i < hdr.length ? hdr.charCodeAt(i) : 0);
  view.setUint32(80, tris, true);

  let off = 84;
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
  const N = new THREE.Vector3(), CB = new THREE.Vector3(), AB = new THREE.Vector3();

  for (let i = 0; i < tris; i++) {
    A.fromBufferAttribute(pos, i * 3);
    B.fromBufferAttribute(pos, i * 3 + 1);
    C.fromBufferAttribute(pos, i * 3 + 2);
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
