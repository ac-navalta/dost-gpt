/**
 * High-Resolution 65x25 True-3D Z-Buffered Pure 7-Bit ASCII STEM Sculpture Engine.
 *
 * Every sculpture is built from real 3D geometry (surfaces of revolution, shaded
 * spheres, tapered cylinders, 3D curves, extruded bars) with directional lighting,
 * Z-buffer occlusion, full interactive 3D cursor orbit, and 3D particle-swarm morphing.
 *
 * Strictly uses printable 7-bit ASCII characters (0x20..0x7E) — zero Unicode glyphs.
 * Cycles smoothly through:
 *   Atom -> Cell -> DNA -> Protein -> Leaf -> Flask -> Microscope -> Telescope -> Rocket -> Math -> Atom
 */

export const COLS = 65;
export const ROWS = 25;

export type CellRole = "empty" | "dim" | "structure" | "accent" | "bright";

export interface AsciiCell {
  char: string;
  z: number;
  role: CellRole;
  intensity: number;
}

export interface PointerState {
  x: number; // -1..1 normalized cursor offset
  y: number; // -1..1 normalized cursor offset
  active: boolean;
}

export interface StemScene {
  id: string;
  label: string;
  render: (time: number, pointer: PointerState) => AsciiCell[][];
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

const SHADE_RAMP = [".", ",", "-", ":", ";", "=", "+", "*", "#", "%", "@"];
const DECODE_ASCII = [".", ",", ":", "-", "=", "+", "*", "/", "\\"];
const MORPH_SPARKS = ["*", "+", ":", ".", "/", "\\", "-", "~"];

// Directional 3D key light (upper-front-right)
const LIGHT_DIR: Vec3 = normalize3({ x: 0.45, y: -0.52, z: 0.73 });

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function createGrid(): AsciiCell[][] {
  return Array.from({ length: ROWS }, () =>
    Array.from({ length: COLS }, () => ({
      char: " ",
      z: -999,
      role: "empty" as CellRole,
      intensity: 0,
    })),
  );
}

function plot(
  grid: AsciiCell[][],
  col: number,
  row: number,
  char: string,
  role: CellRole,
  intensity: number,
  z = 0,
): void {
  const c = Math.round(col);
  const r = Math.round(row);
  if (c < 0 || c >= COLS || r < 0 || r >= ROWS) return;
  const cell = grid[r][c];
  if (z >= cell.z) {
    cell.char = char;
    cell.z = z;
    cell.role = role;
    cell.intensity = clamp(intensity, 0.14, 1);
  }
}

function rotate3D(p: Vec3, rx: number, ry: number, rz = 0): Vec3 {
  let { x, y, z } = p;
  if (rz !== 0) {
    const cz = Math.cos(rz);
    const sz = Math.sin(rz);
    const nx = x * cz - y * sz;
    const ny = x * sz + y * cz;
    x = nx;
    y = ny;
  }
  // Yaw around Y
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  // Pitch around X
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const y2 = y * cx - z1 * sx;
  const z2 = y * sx + z1 * cx;
  return { x: x1, y: y2, z: z2 };
}

function projectPoint(p: Vec3): { col: number; row: number; z: number; sx: number; sy: number } {
  const persp = 3.2 / (3.2 - p.z * 0.48);
  const sx = p.x * persp;
  const sy = p.y * persp;
  // Aspect-ratio corrected mapping so a unit sphere looks circular on monospace 65x25
  const col = sx * 22.5 + (COLS - 1) / 2;
  const row = sy * 10.6 + (ROWS - 1) / 2;
  return { col, row, z: p.z, sx, sy };
}

function shadeChar(lum: number): string {
  const idx = clamp(Math.floor(lum * (SHADE_RAMP.length - 1)), 0, SHADE_RAMP.length - 1);
  return SHADE_RAMP[idx];
}

function pickSlopeChar(dx: number, dy: number, depthNorm: number): string {
  const adx = Math.abs(dx) * 1.08;
  const ady = Math.abs(dy) * 0.56;
  if (depthNorm < 0.34) {
    if (ady > adx * 1.4) return ":";
    return dy * dx < 0 ? "'" : ".";
  }
  if (ady < adx * 0.35) return depthNorm > 0.62 ? "-" : "~";
  if (adx < ady * 0.4) return depthNorm > 0.6 ? "|" : ":";
  return dx * dy > 0 ? "\\" : "/";
}

/** Plot a 3D shaded sphere (or translucent rim-lit shell when rimOnly = true). */
function drawSphere3D(
  grid: AsciiCell[][],
  center: Vec3,
  radius: number,
  uSteps: number,
  vSteps: number,
  camRx: number,
  camRy: number,
  role: CellRole,
  options?: { rimOnly?: boolean; zBias?: number; wobble?: (u: number, v: number) => number },
): void {
  const rimOnly = options?.rimOnly ?? false;
  const zBias = options?.zBias ?? 0;

  for (let iv = 0; iv <= vSteps; iv++) {
    const v = (iv / vSteps) * Math.PI; // 0..pi
    const sinV = Math.sin(v);
    const cosV = Math.cos(v);
    for (let iu = 0; iu < uSteps; iu++) {
      const u = (iu / uSteps) * Math.PI * 2;
      const rad = options?.wobble ? radius * options.wobble(u, v) : radius;
      const nx = Math.cos(u) * sinV;
      const ny = cosV;
      const nz = Math.sin(u) * sinV;

      const world = rotate3D(
        {
          x: center.x + nx * rad,
          y: center.y + ny * rad,
          z: center.z + nz * rad,
        },
        camRx,
        camRy,
      );
      const wn = rotate3D({ x: nx, y: ny, z: nz }, camRx, camRy);
      if (wn.z < -0.25 && !rimOnly) continue;

      const pr = projectPoint(world);
      if (rimOnly) {
        // Glass/membrane Fresnel rim: crisp outline around silhouette, transparent center
        const facing = Math.abs(wn.z);
        if (facing > 0.52) continue;
        const rim = 1 - facing / 0.52;
        const depthNorm = clamp((world.z + 1.2) / 2.4, 0, 1);
        const ch = rim > 0.72 ? (depthNorm > 0.45 ? "#" : ":") : rim > 0.4 ? "=" : ".";
        plot(grid, pr.col, pr.row, ch, role, 0.25 + rim * 0.65 * (0.45 + depthNorm * 0.55), pr.z + zBias);
      } else {
        const lum = clamp(dot3(wn, LIGHT_DIR) * 0.72 + 0.34, 0.08, 1);
        plot(grid, pr.col, pr.row, shadeChar(lum), role, 0.35 + lum * 0.65, pr.z + zBias);
      }
    }
  }
}

/** Plot a shaded 3D tapered cylinder / frustum / tube between 3D points pA and pB. */
function drawCylinder3D(
  grid: AsciiCell[][],
  pA: Vec3,
  pB: Vec3,
  rA: number,
  rB: number,
  rings: number,
  segs: number,
  camRx: number,
  camRy: number,
  role: CellRole,
  options?: { glass?: boolean; zBias?: number },
): void {
  const axis = normalize3({ x: pB.x - pA.x, y: pB.y - pA.y, z: pB.z - pA.z });
  const ref: Vec3 = Math.abs(axis.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const t1 = normalize3(cross3(axis, ref));
  const t2 = normalize3(cross3(axis, t1));
  const glass = options?.glass ?? false;
  const zBias = options?.zBias ?? 0;

  for (let i = 0; i <= rings; i++) {
    const f = i / rings;
    const r = rA + (rB - rA) * f;
    const cx = pA.x + (pB.x - pA.x) * f;
    const cy = pA.y + (pB.y - pA.y) * f;
    const cz = pA.z + (pB.z - pA.z) * f;

    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const nx = t1.x * ca + t2.x * sa;
      const ny = t1.y * ca + t2.y * sa;
      const nz = t1.z * ca + t2.z * sa;

      const world = rotate3D({ x: cx + nx * r, y: cy + ny * r, z: cz + nz * r }, camRx, camRy);
      const wn = rotate3D({ x: nx, y: ny, z: nz }, camRx, camRy);
      const pr = projectPoint(world);

      if (glass) {
        const facing = Math.abs(wn.z);
        // Translucent glass shell: strong rim + subtle top specular glint
        if (facing > 0.56) continue;
        const rim = 1 - facing / 0.56;
        const ch = rim > 0.72 ? "|" : rim > 0.42 ? ":" : ".";
        plot(grid, pr.col, pr.row, ch, role, 0.28 + rim * 0.65, pr.z + zBias);
      } else {
        if (wn.z < -0.2) continue;
        const lum = clamp(dot3(wn, LIGHT_DIR) * 0.74 + 0.32, 0.1, 1);
        plot(grid, pr.col, pr.row, shadeChar(lum), role, 0.34 + lum * 0.66, pr.z + zBias);
      }
    }
  }
}

/** Plot a thick 3D line/beam segment between two 3D points. */
function drawSegment3D(
  grid: AsciiCell[][],
  pA: Vec3,
  pB: Vec3,
  steps: number,
  camRx: number,
  camRy: number,
  char: string,
  role: CellRole,
  intensity = 0.85,
  zBias = 0,
): void {
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const w = rotate3D(
      {
        x: pA.x + (pB.x - pA.x) * f,
        y: pA.y + (pB.y - pA.y) * f,
        z: pA.z + (pB.z - pA.z) * f,
      },
      camRx,
      camRy,
    );
    const pr = projectPoint(w);
    const d = clamp((w.z + 1.2) / 2.4, 0, 1);
    plot(grid, pr.col, pr.row, char, role, intensity * (0.45 + d * 0.55), pr.z + zBias);
  }
}

/** Draw an extruded 3D bar (used for 3D mathematical sculptures Sigma & Pi). */
function drawExtrudedBar3D(
  grid: AsciiCell[][],
  pA: Vec3,
  pB: Vec3,
  thickness: number,
  depth: number,
  steps: number,
  camRx: number,
  camRy: number,
  frontRole: CellRole,
  sideRole: CellRole,
): void {
  const dx = pB.x - pA.x;
  const dy = pB.y - pA.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;

  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const bx = pA.x + dx * f;
    const by = pA.y + dy * f;
    for (let t = -1; t <= 1; t++) {
      for (let dz = -1; dz <= 1; dz++) {
        const isFront = dz === 1;
        const w = rotate3D(
          {
            x: bx + nx * t * thickness * 0.5,
            y: by + ny * t * thickness * 0.5,
            z: pA.z + dz * depth * 0.5,
          },
          camRx,
          camRy,
        );
        const pr = projectPoint(w);
        const d = clamp((w.z + 1.1) / 2.2, 0, 1);
        const ch = isFront ? (d > 0.55 ? "#" : "=") : d > 0.5 ? "+" : ":";
        plot(
          grid,
          pr.col,
          pr.row,
          ch,
          isFront ? frontRole : sideRole,
          (isFront ? 0.55 : 0.35) + d * 0.45,
          pr.z + (isFront ? 0.05 : 0),
        );
      }
    }
  }
}

// ============================================================================
// 1. ATOM — High-res 3D nucleus cluster, 3 smooth orbits, zipping electrons
// ============================================================================
const ATOM_ORBITS = [
  { roll: 0, tiltX: 1.14, speed: 2.2, phase: 0.4, radius: 1.05 },
  { roll: Math.PI / 3, tiltX: 1.14, speed: -2.45, phase: 2.5, radius: 1.05 },
  { roll: -Math.PI / 3, tiltX: 1.14, speed: 1.95, phase: 4.6, radius: 1.05 },
];

const ATOM_TRAIL = ["@", "*", "*", "+", "+", "=", "=", ":", ":", "-", "-", ".", ".", "."];

const ATOM_NUCLEONS = (() => {
  const list: Array<{ pos: Vec3; isProton: boolean }> = [
    { pos: { x: 0, y: 0, z: 0 }, isProton: true },
  ];
  const count = 14;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const th = golden * i;
    const rad = 0.16 + (i % 2) * 0.045;
    list.push({
      pos: { x: Math.cos(th) * r * rad, y: y * rad, z: Math.sin(th) * r * rad },
      isProton: i % 2 === 0,
    });
  }
  return list;
})();

function atomOrbitPt(o: (typeof ATOM_ORBITS)[number], th: number): Vec3 {
  const lx = Math.cos(th) * o.radius;
  const ly = Math.sin(th) * o.radius;
  const ty = ly * Math.cos(o.tiltX);
  const tz = ly * Math.sin(o.tiltX);
  const cr = Math.cos(o.roll);
  const sr = Math.sin(o.roll);
  return { x: lx * cr - ty * sr, y: lx * sr + ty * cr, z: tz };
}

function renderAtom(time: number, pointer: PointerState): AsciiCell[][] {
  const grid = createGrid();
  const camRx = 0.2 + Math.sin(time * 0.5) * 0.1 + pointer.y * 0.62;
  const camRy = time * 0.22 + pointer.x * 0.82;

  // High-res 3D orbital rings
  for (const orbit of ATOM_ORBITS) {
    const samples = 180;
    for (let i = 0; i < samples; i++) {
      const th = (i / samples) * Math.PI * 2;
      const p0 = rotate3D(atomOrbitPt(orbit, th), camRx, camRy);
      const p1 = rotate3D(atomOrbitPt(orbit, th + 0.04), camRx, camRy);
      const pr0 = projectPoint(p0);
      const pr1 = projectPoint(p1);
      const d = clamp((p0.z + 1.08) / 2.16, 0, 1);
      plot(
        grid,
        pr0.col,
        pr0.row,
        pickSlopeChar(pr1.sx - pr0.sx, pr1.sy - pr0.sy, d),
        d > 0.46 ? "structure" : "dim",
        0.24 + d * 0.56,
        pr0.z,
      );
    }
  }

  // Tumbling 3D nucleus sphere cluster
  const nRx = time * 0.9;
  const nRy = time * 1.25;
  const pulse = 1 + Math.sin(time * 3.0) * 0.05;
  for (const nuc of ATOM_NUCLEONS) {
    const local = rotate3D(
      { x: nuc.pos.x * pulse, y: nuc.pos.y * pulse, z: nuc.pos.z * pulse },
      nRx,
      nRy,
    );
    drawSphere3D(
      grid,
      local,
      0.085,
      10,
      6,
      camRx,
      camRy,
      nuc.isProton ? "bright" : "structure",
      { zBias: 0.06 },
    );
  }

  // Orbiting 3D electrons + lush 14-point curving ASCII comet trails
  for (const orbit of ATOM_ORBITS) {
    const eTh = orbit.phase + time * orbit.speed;
    const dir = orbit.speed >= 0 ? 1 : -1;

    for (let k = ATOM_TRAIL.length - 1; k >= 1; k--) {
      const w = rotate3D(atomOrbitPt(orbit, eTh - dir * k * 0.068), camRx, camRy);
      const pr = projectPoint(w);
      const d = clamp((w.z + 1.08) / 2.16, 0, 1);
      const fade = 1 - k / ATOM_TRAIL.length;
      plot(
        grid,
        pr.col,
        pr.row,
        ATOM_TRAIL[k],
        k <= 3 ? "bright" : "accent",
        0.25 + fade * 0.72 * (0.5 + d * 0.5),
        pr.z + 0.12,
      );
    }

    const ePos = atomOrbitPt(orbit, eTh);
    drawSphere3D(grid, ePos, 0.075, 10, 6, camRx, camRy, "bright", { zBias: 0.22 });
  }

  return grid;
}

// ============================================================================
// 2. CELL — Translucent 3D membrane sphere, inner 3D nucleus & organelles
// ============================================================================
function renderCell(time: number, pointer: PointerState): AsciiCell[][] {
  const grid = createGrid();
  const camRx = 0.22 + Math.sin(time * 0.45) * 0.12 + pointer.y * 0.62;
  const camRy = time * 0.42 + pointer.x * 0.85;

  // Undulating translucent outer lipid membrane shell
  drawSphere3D(grid, { x: 0, y: 0, z: 0 }, 0.96, 56, 28, camRx, camRy, "structure", {
    rimOnly: true,
    wobble: (u, v) =>
      1 +
      0.048 * Math.sin(3 * u + time * 1.6) * Math.sin(v) +
      0.032 * Math.cos(4 * v - time * 1.2),
  });

  // Inner 3D spherical nucleus + dense nucleolus
  const nucCenter: Vec3 = {
    x: -0.1 + Math.sin(time * 0.9) * 0.04,
    y: Math.cos(time * 0.8) * 0.03,
    z: 0.04,
  };
  drawSphere3D(grid, nucCenter, 0.34, 24, 14, camRx, camRy, "accent", {
    rimOnly: true,
    zBias: 0.04,
  });
  drawSphere3D(grid, nucCenter, 0.16, 16, 10, camRx, camRy, "bright", { zBias: 0.1 });

  // 3D bean-shaped mitochondria capsules floating inside cytoplasm
  const mitos: Array<{ a: Vec3; b: Vec3 }> = [
    { a: { x: 0.42, y: -0.32, z: 0.22 }, b: { x: 0.62, y: -0.14, z: 0.32 } },
    { a: { x: -0.58, y: 0.28, z: 0.18 }, b: { x: -0.38, y: 0.44, z: 0.06 } },
    { a: { x: 0.34, y: 0.36, z: -0.24 }, b: { x: 0.56, y: 0.24, z: -0.1 } },
    { a: { x: -0.48, y: -0.36, z: -0.22 }, b: { x: -0.26, y: -0.44, z: -0.08 } },
  ];
  mitos.forEach((m, idx) => {
    const bob = Math.sin(time * 1.4 + idx * 1.6) * 0.04;
    drawCylinder3D(
      grid,
      { x: m.a.x, y: m.a.y + bob, z: m.a.z },
      { x: m.b.x, y: m.b.y + bob, z: m.b.z },
      0.065,
      0.065,
      7,
      10,
      camRx,
      camRy,
      "bright",
      { zBias: 0.06 },
    );
  });

  // Drifting 3D ribosomes in cytoplasm
  for (let i = 0; i < 16; i++) {
    const th = i * 2.39996 + time * 0.25;
    const rad = 0.52 + (i % 3) * 0.13;
    const y = Math.sin(i * 1.7 + time * 0.6) * 0.55;
    const w = rotate3D({ x: Math.cos(th) * rad, y, z: Math.sin(th) * rad }, camRx, camRy);
    const pr = projectPoint(w);
    const d = clamp((w.z + 1) / 2, 0, 1);
    plot(grid, pr.col, pr.row, d > 0.6 ? "+" : ".", d > 0.6 ? "accent" : "dim", 0.35 + d * 0.5, pr.z);
  }

  return grid;
}

// ============================================================================
// 3. DNA — High-res rotating 3D double helix with shaded tubular strands
// ============================================================================
function renderDna(time: number, pointer: PointerState): AsciiCell[][] {
  const grid = createGrid();
  const camRx = 0.18 + Math.sin(time * 0.45) * 0.1 + pointer.y * 0.62;
  const camRy = Math.sin(time * 0.35) * 0.32 + pointer.x * 0.85;

  const helixSpin = time * 2.1;
  const steps = 76;
  const spanX = 1.18;
  const rad = 0.44;
  const turns = 2.4;

  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const x = (u - 0.5) * 2 * spanX;
    const phi = u * Math.PI * 2 * turns - helixSpin;

    const p1: Vec3 = { x, y: Math.sin(phi) * rad, z: Math.cos(phi) * rad };
    const p2: Vec3 = {
      x,
      y: Math.sin(phi + Math.PI) * rad,
      z: Math.cos(phi + Math.PI) * rad,
    };

    // Base-pair rung every 4 steps
    if (i % 4 === 0 && i > 1 && i < steps - 1) {
      const rungSteps = 14;
      for (let s = 1; s < rungSteps; s++) {
        const f = s / rungSteps;
        const w = rotate3D(
          {
            x,
            y: p1.y + (p2.y - p1.y) * f,
            z: p1.z + (p2.z - p1.z) * f,
          },
          camRx,
          camRy,
        );
        const pr = projectPoint(w);
        const d = clamp((w.z + 0.8) / 1.6, 0, 1);
        const isBond = Math.abs(f - 0.5) < 0.14;
        plot(
          grid,
          pr.col,
          pr.row,
          isBond ? "+" : d > 0.5 ? "=" : ":",
          isBond ? "bright" : f < 0.5 ? "accent" : "dim",
          0.32 + d * 0.58,
          pr.z - 0.02,
        );
      }
    }

    // Thick shaded sugar-phosphate backbone beads
    drawSphere3D(grid, p1, 0.072, 10, 6, camRx, camRy, "bright", { zBias: 0.08 });
    drawSphere3D(grid, p2, 0.072, 10, 6, camRx, camRy, "structure", { zBias: 0.08 });
  }

  return grid;
}

// ============================================================================
// 4. PROTEIN — High-res 3D coiled trefoil alpha-helix ribbon & side chains
// ============================================================================
function renderProtein(time: number, pointer: PointerState): AsciiCell[][] {
  const grid = createGrid();
  const camRx = 0.26 + Math.sin(time * 0.5) * 0.14 + pointer.y * 0.65;
  const camRy = time * 0.72 + pointer.x * 0.88;

  const samples = 210;
  const curvePt = (t: number): Vec3 => {
    const bx = (Math.sin(t) + 2 * Math.sin(2 * t)) * 0.34;
    const by = (Math.cos(t) - 2 * Math.cos(2 * t)) * 0.34;
    const bz = -Math.sin(3 * t) * 0.44;
    // Alpha-helix micro-coils along the folded polypeptide backbone
    const coilA = t * 14 + time * 1.4;
    return {
      x: bx + Math.cos(coilA) * 0.065,
      y: by + Math.sin(coilA) * 0.065,
      z: bz + Math.cos(coilA * 0.7) * 0.04,
    };
  };

  for (let i = 0; i < samples; i++) {
    const t = (i / samples) * Math.PI * 2;
    const p = curvePt(t);
    const pNext = curvePt(t + 0.04);
    const tang = normalize3({ x: pNext.x - p.x, y: pNext.y - p.y, z: pNext.z - p.z });
    const ref: Vec3 = Math.abs(tang.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    const n1 = normalize3(cross3(tang, ref));
    const n2 = normalize3(cross3(tang, n1));

    // Shaded tubular ribbon cross-section
    const tubeR = 0.065;
    for (let j = 0; j < 7; j++) {
      const a = (j / 7) * Math.PI * 2;
      const nx = n1.x * Math.cos(a) + n2.x * Math.sin(a);
      const ny = n1.y * Math.cos(a) + n2.y * Math.sin(a);
      const nz = n1.z * Math.cos(a) + n2.z * Math.sin(a);
      const world = rotate3D({ x: p.x + nx * tubeR, y: p.y + ny * tubeR, z: p.z + nz * tubeR }, camRx, camRy);
      const wn = rotate3D({ x: nx, y: ny, z: nz }, camRx, camRy);
      if (wn.z < -0.15) continue;
      const pr = projectPoint(world);
      const lum = clamp(dot3(wn, LIGHT_DIR) * 0.74 + 0.32, 0.12, 1);
      const bandRole: CellRole = i % 35 < 18 ? "accent" : "structure";
      plot(grid, pr.col, pr.row, shadeChar(lum), bandRole, 0.34 + lum * 0.66, pr.z);
    }

    // Protruding amino-acid side-chain residue spheres
    if (i % 15 === 0) {
      const sidePos: Vec3 = {
        x: p.x + n1.x * 0.13,
        y: p.y + n1.y * 0.13,
        z: p.z + n1.z * 0.13,
      };
      drawSphere3D(grid, sidePos, 0.068, 10, 6, camRx, camRy, "bright", { zBias: 0.12 });
    }
  }

  return grid;
}

// ============================================================================
// 5. LEAF — True 3D arched botanical leaf surface with veins & dew sparkles
// ============================================================================
function renderLeaf(time: number, pointer: PointerState): AsciiCell[][] {
  const grid = createGrid();
  const camRx = 0.28 + Math.sin(time * 0.6) * 0.1 + pointer.y * 0.65;
  const camRy = Math.sin(time * 0.65) * 0.42 + pointer.x * 0.88;
  const breeze = Math.sin(time * 2.1) * 0.14;

  // Curved 3D stem entering from lower-left
  for (let i = 0; i <= 20; i++) {
    const f = i / 20;
    const p: Vec3 = {
      x: -1.08 + f * 0.42,
      y: 0.74 - f * 0.32 + Math.sin(f * Math.PI) * 0.05,
      z: -0.05 + f * 0.06,
    };
    drawSphere3D(grid, p, 0.032, 6, 4, camRx, camRy, "structure", { zBias: 0.02 });
  }

  // Parametric 3D arched & cupped leaf surface
  const uSteps = 54;
  const vSteps = 22;
  for (let iu = 0; iu <= uSteps; iu++) {
    const u = iu / uSteps; // 0 = base, 1 = pointed tip
    const halfW = Math.pow(Math.sin(u * Math.PI), 0.76) * 0.56;
    const mx = -0.66 + u * 1.66;
    const my = 0.42 - u * 0.94 - Math.sin(u * Math.PI) * 0.16;
    const mz = Math.sin(u * Math.PI) * 0.2 + breeze * u * u;

    for (let iv = -vSteps; iv <= vSteps; iv++) {
      const vf = iv / vSteps; // -1..1 across blade
      const absV = Math.abs(vf);
      // Perpendicular blade direction (~ tilted 30 deg) + gentle 3D cup curvature
      const px = mx + vf * halfW * 0.42;
      const py = my + vf * halfW * 0.9;
      const pz = mz - absV * absV * 0.16;

      // Approximate surface normal for crisp 3D lighting
      const normal = normalize3({
        x: -0.15 + vf * 0.25,
        y: -0.25 + vf * 0.35,
        z: 0.92,
      });
      const world = rotate3D({ x: px, y: py, z: pz }, camRx, camRy);
      const wn = rotate3D(normal, camRx, camRy);
      const pr = projectPoint(world);

      const isEdge = absV > 0.88;
      const isMidrib = absV < 0.09;
      const veinPattern = Math.abs(((u * 6.5 - absV * 1.8) % 1 + 1) % 1 - 0.5) < 0.065;

      // Keep interior slightly airy so veins & 3D midrib pop crisply
      if (!isEdge && !isMidrib && !veinPattern && (iu + iv) % 2 !== 0) continue;

      const lum = clamp(Math.abs(dot3(wn, LIGHT_DIR)) * 0.7 + 0.3, 0.15, 1);
      if (isMidrib) {
        plot(grid, pr.col, pr.row, "#", "bright", 0.95, pr.z + 0.08);
      } else if (isEdge) {
        plot(grid, pr.col, pr.row, lum > 0.55 ? "=" : "-", "structure", 0.9, pr.z + 0.05);
      } else if (veinPattern) {
        plot(grid, pr.col, pr.row, "/", "accent", 0.72, pr.z + 0.04);
      } else {
        plot(grid, pr.col, pr.row, shadeChar(lum * 0.55), "dim", 0.34 + lum * 0.32, pr.z);
      }
    }
  }

  // Orbiting photosynthesis / dew sparkles in 3D
  for (let i = 0; i < 8; i++) {
    const a = time * 0.9 + (i / 8) * Math.PI * 2;
    const pulse = 0.5 + 0.5 * Math.sin(time * 3.2 + i * 1.4);
    const w = rotate3D(
      { x: Math.cos(a) * 0.82, y: Math.sin(a * 1.3) * 0.55, z: Math.sin(a) * 0.5 },
      camRx,
      camRy,
    );
    const pr = projectPoint(w);
    plot(grid, pr.col, pr.row, pulse > 0.65 ? "*" : "+", "bright", 0.35 + pulse * 0.65, pr.z + 0.15);
  }

  return grid;
}

// ============================================================================
// 6. FLASK — True 3D revolved Erlenmeyer flask, sloshing liquid & rising bubbles
// ============================================================================
function renderFlask(time: number, pointer: PointerState): AsciiCell[][] {
  const grid = createGrid();
  const camRx = 0.22 + Math.sin(time * 0.55) * 0.08 + pointer.y * 0.62;
  const camRy = time * 0.45 + pointer.x * 0.85;

  // 1. Glass rim ring at top
  drawCylinder3D(
    grid,
    { x: 0, y: -0.92, z: 0 },
    { x: 0, y: -0.84, z: 0 },
    0.26,
    0.21,
    5,
    24,
    camRx,
    camRy,
    "accent",
    { zBias: 0.08 },
  );

  // 2. Cylindrical glass neck (translucent rim-lit)
  drawCylinder3D(
    grid,
    { x: 0, y: -0.84, z: 0 },
    { x: 0, y: -0.34, z: 0 },
    0.19,
    0.2,
    14,
    28,
    camRx,
    camRy,
    "structure",
    { glass: true, zBias: 0.05 },
  );

  // 3. Conical sloping glass body (translucent rim-lit)
  drawCylinder3D(
    grid,
    { x: 0, y: -0.34, z: 0 },
    { x: 0, y: 0.82, z: 0 },
    0.2,
    0.84,
    30,
    40,
    camRx,
    camRy,
    "structure",
    { glass: true, zBias: 0.05 },
  );

  // 4. Flat glass base rim
  for (let i = 0; i < 44; i++) {
    const a = (i / 44) * Math.PI * 2;
    const w = rotate3D({ x: Math.cos(a) * 0.84, y: 0.84, z: Math.sin(a) * 0.84 }, camRx, camRy);
    const pr = projectPoint(w);
    const d = clamp((w.z + 1) / 2, 0, 1);
    plot(grid, pr.col, pr.row, d > 0.45 ? "=" : "-", "structure", 0.35 + d * 0.55, pr.z + 0.06);
  }

  // 5. Sloshing 3D cobalt chemical reagent inside lower cone (y = 0.18..0.80)
  const sloshTilt = Math.sin(time * 2.8) * 0.08;
  drawCylinder3D(
    grid,
    { x: 0, y: 0.22, z: 0 },
    { x: 0, y: 0.79, z: 0 },
    0.48,
    0.78,
    14,
    32,
    camRx,
    camRy,
    "accent",
    { zBias: -0.02 },
  );

  // Shimmering liquid meniscus disc
  for (let ir = 1; ir <= 6; ir++) {
    const rf = (ir / 6) * 0.49;
    const segs = 8 + ir * 5;
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      const lx = Math.cos(a) * rf;
      const lz = Math.sin(a) * rf;
      const wave = Math.sin(lx * 7 + time * 4.2) * 0.03 + lx * sloshTilt;
      const w = rotate3D({ x: lx, y: 0.22 + wave, z: lz }, camRx, camRy);
      const pr = projectPoint(w);
      plot(grid, pr.col, pr.row, ir === 6 ? "~" : "-", "bright", ir === 6 ? 0.95 : 0.65, pr.z + 0.03);
    }
  }

  // 6. Rising 3D bubbles & vapor sparks popping above the rim
  for (let i = 0; i < 7; i++) {
    const prog = (time * (0.34 + (i % 3) * 0.09) + i * 0.17) % 1;
    const by = 0.72 - prog * 1.88;
    const maxR = by < -0.2 ? 0.08 : 0.28;
    const a = time * 2.4 + i * 2.1;
    const bx = Math.cos(a) * maxR * (0.4 + (i % 2) * 0.45);
    const bz = Math.sin(a) * maxR * (0.4 + (i % 2) * 0.45);
    const w = rotate3D({ x: bx, y: by, z: bz }, camRx, camRy);
    const pr = projectPoint(w);
    const ch = by < -0.92 ? (prog > 0.9 ? "." : "*") : prog > 0.5 ? "O" : "o";
    plot(grid, pr.col, pr.row, ch, "bright", 0.45 + (1 - prog) * 0.55, pr.z + 0.14);
  }

  return grid;
}

// ============================================================================
// 7. MICROSCOPE — True 3D sculpted optical microscope + illuminated light cone
// ============================================================================
function renderMicroscope(time: number, pointer: PointerState): AsciiCell[][] {
  const grid = createGrid();
  const camRx = 0.16 + Math.sin(time * 0.45) * 0.08 + pointer.y * 0.58;
  const camRy = Math.sin(time * 0.55) * 0.48 + pointer.x * 0.88;

  // Angled eyepiece & main optical body tube
  drawCylinder3D(grid, { x: -0.05, y: -0.98, z: 0 }, { x: -0.14, y: -0.78, z: 0 }, 0.075, 0.075, 6, 14, camRx, camRy, "accent");
  drawCylinder3D(grid, { x: -0.14, y: -0.78, z: 0 }, { x: -0.34, y: -0.22, z: 0 }, 0.11, 0.11, 16, 18, camRx, camRy, "structure");

  // Revolving objective turret + objective lens pointing at specimen
  drawSphere3D(grid, { x: -0.36, y: -0.18, z: 0 }, 0.13, 14, 8, camRx, camRy, "accent", { zBias: 0.04 });
  drawCylinder3D(grid, { x: -0.38, y: -0.08, z: 0 }, { x: -0.4, y: 0.12, z: 0 }, 0.06, 0.045, 7, 12, camRx, camRy, "bright");

  // Curved 3D C-arm sweeping smoothly down the right side
  const armSteps = 28;
  for (let i = 0; i <= armSteps; i++) {
    const f = i / armSteps;
    const a = -1.25 + f * 2.55;
    const p: Vec3 = {
      x: 0.08 + Math.cos(a) * 0.46,
      y: 0.1 + Math.sin(a) * 0.64,
      z: 0,
    };
    drawSphere3D(grid, p, 0.075, 8, 6, camRx, camRy, "structure");
  }

  // Focus knob on C-arm
  drawCylinder3D(grid, { x: 0.48, y: -0.02, z: -0.16 }, { x: 0.48, y: -0.02, z: 0.16 }, 0.11, 0.11, 6, 16, camRx, camRy, "accent", { zBias: 0.06 });

  // Horizontal 3D specimen stage plate
  drawCylinder3D(grid, { x: -0.34, y: 0.34, z: 0 }, { x: -0.34, y: 0.4, z: 0 }, 0.38, 0.38, 4, 28, camRx, camRy, "structure");

  // Glowing animated specimen slide + rising volumetric light cone from condenser lamp
  const pulse = 0.5 + 0.5 * Math.sin(time * 4.0);
  drawSphere3D(grid, { x: -0.38, y: 0.31, z: 0 }, 0.07 + pulse * 0.02, 10, 6, camRx, camRy, "bright", { zBias: 0.14 });
  drawCylinder3D(grid, { x: -0.38, y: 0.42, z: 0 }, { x: -0.38, y: 0.72, z: 0 }, 0.05, 0.16, 10, 14, camRx, camRy, "accent", { glass: true });
  drawSphere3D(grid, { x: -0.38, y: 0.74, z: 0 }, 0.08, 10, 6, camRx, camRy, "bright", { zBias: 0.08 });

  // Sturdy 3D base
  drawCylinder3D(grid, { x: -0.58, y: 0.84, z: 0 }, { x: 0.48, y: 0.84, z: 0 }, 0.12, 0.14, 16, 16, camRx, camRy, "structure");

  return grid;
}

// ============================================================================
// 8. TELESCOPE — True 3D refracting telescope on 3D tripod + 3D starfield
// ============================================================================
function renderTelescope(time: number, pointer: PointerState): AsciiCell[][] {
  const grid = createGrid();
  const camRx = 0.16 + Math.sin(time * 0.45) * 0.08 + pointer.y * 0.58;
  const camRy = Math.sin(time * 0.5) * 0.46 + pointer.x * 0.88;

  // Main tapered 3D refracting optical barrel aimed upper-right
  drawCylinder3D(grid, { x: -0.78, y: 0.12, z: 0 }, { x: 0.62, y: -0.52, z: 0 }, 0.075, 0.17, 26, 20, camRx, camRy, "structure");
  // Dew shield / lens hood in cobalt accent
  drawCylinder3D(grid, { x: 0.56, y: -0.49, z: 0 }, { x: 0.82, y: -0.61, z: 0 }, 0.185, 0.21, 9, 22, camRx, camRy, "accent", { zBias: 0.05 });
  // Eyepiece at lower-left
  drawCylinder3D(grid, { x: -0.92, y: 0.18, z: 0 }, { x: -0.76, y: 0.11, z: 0 }, 0.048, 0.06, 6, 12, camRx, camRy, "bright");
  // Mini finder scope mounted parallel on top
  drawCylinder3D(grid, { x: -0.32, y: -0.24, z: 0.05 }, { x: 0.12, y: -0.44, z: 0.05 }, 0.032, 0.045, 10, 10, camRx, camRy, "accent");

  // Equatorial mount hub
  const hub: Vec3 = { x: -0.06, y: -0.06, z: 0 };
  drawSphere3D(grid, hub, 0.12, 12, 8, camRx, camRy, "bright", { zBias: 0.08 });

  // Three real 3D spreading tripod legs (1 forward, 2 rearward in 3D space!)
  const legs: Vec3[] = [
    { x: -0.58, y: 0.92, z: 0.36 },
    { x: 0.44, y: 0.92, z: 0.24 },
    { x: -0.04, y: 0.92, z: -0.52 },
  ];
  for (const foot of legs) {
    drawCylinder3D(grid, hub, foot, 0.04, 0.03, 18, 10, camRx, camRy, "structure");
  }

  // 3D parallax twinkling starfield in upper sky
  const stars: Array<{ p: Vec3; ph: number; spd: number }> = [
    { p: { x: 0.95, y: -0.82, z: 0.2 }, ph: 0.0, spd: 3.1 },
    { p: { x: 1.15, y: -0.45, z: -0.25 }, ph: 1.4, spd: 2.5 },
    { p: { x: 0.55, y: -0.94, z: -0.35 }, ph: 2.8, spd: 3.6 },
    { p: { x: -0.85, y: -0.78, z: -0.2 }, ph: 0.9, spd: 2.3 },
    { p: { x: 0.1, y: -0.92, z: 0.35 }, ph: 4.1, spd: 2.9 },
    { p: { x: 1.1, y: -0.08, z: 0.3 }, ph: 2.1, spd: 3.3 },
    { p: { x: -0.45, y: -0.68, z: 0.4 }, ph: 3.4, spd: 2.7 },
  ];
  for (const s of stars) {
    const tw = 0.5 + 0.5 * Math.sin(time * s.spd + s.ph);
    const w = rotate3D(s.p, camRx, camRy);
    const pr = projectPoint(w);
    const ch = tw > 0.76 ? "*" : tw > 0.45 ? "+" : ".";
    plot(grid, pr.col, pr.row, ch, tw > 0.58 ? "bright" : "accent", 0.32 + tw * 0.68, pr.z + 0.1);
  }

  return grid;
}

// ============================================================================
// 9. ROCKET — True 3D revolved rocket with 4 delta fins, porthole & plasma plume
// ============================================================================
function renderRocket(time: number, pointer: PointerState): AsciiCell[][] {
  const grid = createGrid();
  const camRx = 0.14 + Math.sin(time * 0.6) * 0.08 + pointer.y * 0.58;
  const camRy = time * 0.65 + pointer.x * 0.88;
  const bob = Math.sin(time * 3.0) * 0.045;

  // Ogive 3D nosecone (smooth curved surface of revolution)
  const noseSteps = 12;
  for (let i = 0; i < noseSteps; i++) {
    const f0 = i / noseSteps;
    const f1 = (i + 1) / noseSteps;
    const r0 = Math.pow(f0, 0.68) * 0.24;
    const r1 = Math.pow(f1, 0.68) * 0.24;
    drawCylinder3D(
      grid,
      { x: 0, y: -0.98 + f0 * 0.44 + bob, z: 0 },
      { x: 0, y: -0.98 + f1 * 0.44 + bob, z: 0 },
      r0,
      r1,
      3,
      20,
      camRx,
      camRy,
      f0 < 0.42 ? "accent" : "structure",
    );
  }

  // Main cylindrical fuselage
  drawCylinder3D(
    grid,
    { x: 0, y: -0.54 + bob, z: 0 },
    { x: 0, y: 0.32 + bob, z: 0 },
    0.24,
    0.24,
    22,
    26,
    camRx,
    camRy,
    "structure",
  );

  // Recessed cobalt porthole window on front (+Z) & back (-Z)
  drawSphere3D(grid, { x: 0, y: -0.22 + bob, z: 0.21 }, 0.09, 12, 8, camRx, camRy, "bright", { zBias: 0.08 });
  drawSphere3D(grid, { x: 0, y: -0.22 + bob, z: -0.21 }, 0.09, 12, 8, camRx, camRy, "bright", { zBias: 0.08 });

  // 4 symmetric swept 3D delta stabilizer fins around tail
  for (let fIdx = 0; fIdx < 4; fIdx++) {
    const a = (fIdx / 4) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let u = 0; u <= 8; u++) {
      const uf = u / 8; // 0 = top of fin, 1 = bottom
      const y = -0.02 + uf * 0.44 + bob;
      const outerR = 0.24 + Math.pow(uf, 0.8) * 0.28;
      for (let rStep = 0; rStep <= 5; rStep++) {
        const rad = 0.24 + (outerR - 0.24) * (rStep / 5);
        const w = rotate3D({ x: ca * rad, y, z: sa * rad }, camRx, camRy);
        const pr = projectPoint(w);
        const d = clamp((w.z + 0.8) / 1.6, 0, 1);
        plot(grid, pr.col, pr.row, rStep === 5 ? "#" : "=", "accent", 0.45 + d * 0.55, pr.z + 0.04);
      }
    }
  }

  // Conical engine nozzle
  drawCylinder3D(
    grid,
    { x: 0, y: 0.32 + bob, z: 0 },
    { x: 0, y: 0.48 + bob, z: 0 },
    0.16,
    0.2,
    6,
    18,
    camRx,
    camRy,
    "structure",
  );

  // Dynamic 3D conical flickering cobalt plasma exhaust plume
  const flameChars = ["@", "#", "*", "+", ":", "."];
  for (let r = 0; r < 14; r++) {
    const frac = r / 13;
    const y = 0.5 + frac * 0.52 + bob;
    const rad = (1 - frac * 0.82) * 0.18;
    const pts = Math.max(4, Math.round(14 * (1 - frac * 0.6)));
    for (let j = 0; j < pts; j++) {
      const a = (j / pts) * Math.PI * 2 + time * 8;
      const jitter = Math.sin(r * 13.7 + j * 7.1 + Math.floor(time * 22)) * 0.03;
      const w = rotate3D({ x: Math.cos(a) * (rad + jitter), y, z: Math.sin(a) * (rad + jitter) }, camRx, camRy);
      const pr = projectPoint(w);
      const cIdx = clamp(Math.floor(frac * (flameChars.length - 1)), 0, flameChars.length - 1);
      plot(grid, pr.col, pr.row, flameChars[cIdx], frac < 0.45 ? "bright" : "accent", 0.95 - frac * 0.6, pr.z + 0.05);
    }
  }

  // Streaming 3D starfield passing downward
  for (let i = 0; i < 12; i++) {
    const spd = 0.35 + (i % 4) * 0.14;
    const sy = (((time * spd + i * 0.19) % 1) - 0.5) * 2.1;
    const a = i * 2.1;
    const rad = 0.75 + (i % 3) * 0.22;
    const w = rotate3D({ x: Math.cos(a) * rad, y: sy, z: Math.sin(a) * rad }, camRx * 0.4, camRy * 0.3);
    const pr = projectPoint(w);
    plot(grid, pr.col, pr.row, spd > 0.55 ? "|" : "+", spd > 0.55 ? "accent" : "dim", 0.35 + spd * 0.65, pr.z - 0.3);
  }

  return grid;
}

// ============================================================================
// 10. MATH — True 3D extruded Sigma & Pi + 3D sine ribbon + orbiting operators
// ============================================================================
function renderMath(time: number, pointer: PointerState): AsciiCell[][] {
  const grid = createGrid();
  const camRx = 0.16 + Math.sin(time * 0.5) * 0.1 + pointer.y * 0.6;
  const camRy = Math.sin(time * 0.6) * 0.48 + pointer.x * 0.88;

  // 3D Extruded Sigma (left-center)
  drawExtrudedBar3D(grid, { x: -0.88, y: -0.66, z: 0 }, { x: -0.22, y: -0.66, z: 0 }, 0.06, 0.14, 14, camRx, camRy, "bright", "accent");
  drawExtrudedBar3D(grid, { x: -0.86, y: -0.64, z: 0 }, { x: -0.44, y: -0.22, z: 0 }, 0.06, 0.14, 12, camRx, camRy, "structure", "dim");
  drawExtrudedBar3D(grid, { x: -0.44, y: -0.22, z: 0 }, { x: -0.86, y: 0.2, z: 0 }, 0.06, 0.14, 12, camRx, camRy, "structure", "dim");
  drawExtrudedBar3D(grid, { x: -0.88, y: 0.22, z: 0 }, { x: -0.22, y: 0.22, z: 0 }, 0.06, 0.14, 14, camRx, camRy, "bright", "accent");

  // 3D Extruded Pi (right-center)
  drawExtrudedBar3D(grid, { x: 0.16, y: -0.66, z: 0 }, { x: 0.94, y: -0.66, z: 0 }, 0.065, 0.14, 16, camRx, camRy, "bright", "accent");
  drawExtrudedBar3D(grid, { x: 0.36, y: -0.62, z: 0 }, { x: 0.36, y: 0.22, z: 0 }, 0.06, 0.14, 16, camRx, camRy, "structure", "dim");
  drawExtrudedBar3D(grid, { x: 0.74, y: -0.62, z: 0 }, { x: 0.74, y: 0.18, z: 0 }, 0.06, 0.14, 16, camRx, camRy, "structure", "dim");
  drawExtrudedBar3D(grid, { x: 0.74, y: 0.18, z: 0 }, { x: 0.88, y: 0.24, z: 0 }, 0.055, 0.12, 6, camRx, camRy, "accent", "dim");

  // Live 3D undulating sine-wave ribbon floating below
  for (let i = 0; i <= 68; i++) {
    const u = i / 68;
    const x = (u - 0.5) * 2.25;
    const ph = u * Math.PI * 4.2 - time * 3.0;
    for (let dz = -1; dz <= 1; dz++) {
      const y = 0.68 + Math.sin(ph + dz * 0.25) * 0.16;
      const z = dz * 0.14 + Math.cos(ph) * 0.08;
      const w = rotate3D({ x, y, z }, camRx, camRy);
      const pr = projectPoint(w);
      const crest = Math.abs(Math.sin(ph));
      plot(
        grid,
        pr.col,
        pr.row,
        dz === 0 ? (crest > 0.68 ? "=" : "~") : ".",
        dz === 0 && crest > 0.65 ? "bright" : "accent",
        (dz === 0 ? 0.55 : 0.3) + crest * 0.4,
        pr.z,
      );
    }
  }

  // Orbiting 3D pure-ASCII math operators
  const ops = ["+", "-", "*", "/", "=", "^", "%", "x"];
  ops.forEach((op, i) => {
    const a = time * 0.75 + (i / ops.length) * Math.PI * 2;
    const w = rotate3D(
      { x: Math.cos(a) * 1.12, y: -0.15 + Math.sin(a * 2) * 0.45, z: Math.sin(a) * 0.52 },
      camRx,
      camRy,
    );
    const pr = projectPoint(w);
    const d = clamp((w.z + 0.8) / 1.6, 0, 1);
    plot(grid, pr.col, pr.row, op, d > 0.55 ? "bright" : "accent", 0.35 + d * 0.65, pr.z + 0.12);
  });

  return grid;
}

export const STEM_SCENES: StemScene[] = [
  { id: "atom", label: "Atom", render: renderAtom },
  { id: "cell", label: "Cell", render: renderCell },
  { id: "dna", label: "DNA", render: renderDna },
  { id: "protein", label: "Protein", render: renderProtein },
  { id: "leaf", label: "Leaf", render: renderLeaf },
  { id: "flask", label: "Flask", render: renderFlask },
  { id: "microscope", label: "Microscope", render: renderMicroscope },
  { id: "telescope", label: "Telescope", render: renderTelescope },
  { id: "rocket", label: "Rocket", render: renderRocket },
  { id: "math", label: "Mathematics", render: renderMath },
];

interface ActivePoint {
  col: number;
  row: number;
  cell: AsciiCell;
  angle: number;
}

function extractPoints(grid: AsciiCell[][]): ActivePoint[] {
  const cx = (COLS - 1) / 2;
  const cy = (ROWS - 1) / 2;
  const pts: ActivePoint[] = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const cell = grid[r][c];
      if (cell.role !== "empty" && cell.char !== " ") {
        pts.push({
          col: c,
          row: r,
          cell,
          angle: Math.atan2((r - cy) * 2.1, c - cx),
        });
      }
    }
  }
  pts.sort((a, b) => a.angle - b.angle);
  return pts;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Fluid 3D particle-swarm morph between two 65x25 live ASCII sculptures.
 */
export function morphGrids(
  fromGrid: AsciiCell[][],
  toGrid: AsciiCell[][],
  progress: number,
  time: number,
): AsciiCell[][] {
  const p = clamp(progress, 0, 1);
  if (p <= 0.01) return fromGrid;
  if (p >= 0.99) return toGrid;

  const out = createGrid();
  const src = extractPoints(fromGrid);
  const dst = extractPoints(toGrid);
  if (src.length === 0) return toGrid;
  if (dst.length === 0) return fromGrid;

  const ease = easeInOutCubic(p);
  const arcBell = Math.sin(Math.PI * ease);
  const count = Math.max(src.length, dst.length);

  for (let i = 0; i < count; i++) {
    const a = src[Math.floor((i * src.length) / count)];
    const b = dst[Math.floor((i * dst.length) / count)];

    const dx = b.col - a.col;
    const dy = b.row - a.row;
    const swirl = arcBell * 0.22 * Math.sin(i * 0.45 + time * 3.2);

    const col = a.col + dx * ease - dy * swirl;
    const row = a.row + dy * ease + dx * swirl * 0.42;
    const z = a.cell.z * (1 - ease) + b.cell.z * ease + arcBell * 0.22;

    let char: string;
    let role: CellRole;
    if (ease > 0.24 && ease < 0.76) {
      const sparkIdx = (i + Math.floor(time * 20)) % MORPH_SPARKS.length;
      char = MORPH_SPARKS[sparkIdx];
      role = sparkIdx < 2 ? "bright" : "accent";
    } else {
      const chosen = ease < 0.5 ? a.cell : b.cell;
      char = chosen.char;
      role = chosen.role;
    }

    const intensity =
      a.cell.intensity * (1 - ease) + b.cell.intensity * ease + arcBell * 0.1;

    plot(out, col, row, char, role, intensity, z);
  }

  return out;
}

/** Subtle cursor proximity highlight that gently energizes nearby ASCII cells. */
export function applyCursorHighlight(
  grid: AsciiCell[][],
  pointer: PointerState,
): AsciiCell[][] {
  if (!pointer.active) return grid;
  const px = (pointer.x * 0.5 + 0.5) * (COLS - 1);
  const py = (pointer.y * 0.5 + 0.5) * (ROWS - 1);

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const cell = grid[r][c];
      if (cell.role === "empty") continue;
      const d = Math.hypot((c - px) * 0.55, r - py);
      if (d < 6.5) {
        const boost = (1 - d / 6.5) * 0.32;
        cell.intensity = clamp(cell.intensity + boost, 0.14, 1);
        if (boost > 0.2 && cell.role === "structure") {
          cell.role = "accent";
        }
      }
    }
  }
  return grid;
}

/** Boot-up center-outward pure-ASCII materialize reveal. */
export function applyBootReveal(
  grid: AsciiCell[][],
  reveal: number,
  time: number,
): AsciiCell[][] {
  if (reveal >= 0.999) return grid;
  const cx = (COLS - 1) / 2;
  const cy = (ROWS - 1) / 2;

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const cell = grid[r][c];
      if (cell.role === "empty") continue;
      const dist = Math.hypot((c - cx) / cx, (r - cy) / cy);
      const cellReveal = clamp((reveal * 1.45 - dist * 0.65) / 0.42, 0, 1);
      if (cellReveal <= 0.04) {
        cell.char = " ";
        cell.role = "empty";
      } else if (cellReveal < 0.84) {
        const hash = Math.abs(
          Math.floor(
            Math.sin(c * 12.9898 + r * 78.233 + Math.floor(time * 18)) *
              43758.5453,
          ),
        );
        cell.char = DECODE_ASCII[hash % DECODE_ASCII.length];
        cell.intensity *= cellReveal;
      }
    }
  }
  return grid;
}

const ROLE_PRIORITY: Record<CellRole, number> = {
  empty: 0,
  dim: 1,
  structure: 2,
  accent: 3,
  bright: 4,
};

/**
 * Downsample the 65x25 3D framebuffer into a crisp miniature pure-ASCII grid
 * (e.g. 21x9) using priority + depth preservation so thin 3D orbits, helices,
 * and silhouettes remain bold and legible at icon scale.
 */
export function downsampleGrid(
  grid: AsciiCell[][],
  targetCols = 21,
  targetRows = 9,
): AsciiCell[][] {
  const out: AsciiCell[][] = Array.from({ length: targetRows }, () =>
    Array.from({ length: targetCols }, () => ({
      char: " ",
      z: -999,
      role: "empty" as CellRole,
      intensity: 0,
    })),
  );

  for (let tr = 0; tr < targetRows; tr++) {
    const r0 = Math.floor((tr * ROWS) / targetRows);
    const r1 = Math.max(r0 + 1, Math.ceil(((tr + 1) * ROWS) / targetRows));

    for (let tc = 0; tc < targetCols; tc++) {
      const c0 = Math.floor((tc * COLS) / targetCols);
      const c1 = Math.max(c0 + 1, Math.ceil(((tc + 1) * COLS) / targetCols));

      let best: AsciiCell | null = null;
      let bestScore = -Infinity;

      for (let r = r0; r < Math.min(ROWS, r1); r++) {
        for (let c = c0; c < Math.min(COLS, c1); c++) {
          const cell = grid[r][c];
          if (cell.role === "empty" || cell.char === " ") continue;
          const score =
            ROLE_PRIORITY[cell.role] * 2.4 + cell.z * 0.9 + cell.intensity;
          if (score > bestScore) {
            bestScore = score;
            best = cell;
          }
        }
      }

      if (best) {
        out[tr][tc] = { ...best };
      }
    }
  }

  return out;
}
