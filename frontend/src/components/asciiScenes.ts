/**
 * 10-Stage Pure 7-Bit ASCII STEM Sculpture Engine & Particle-Swarm Morph Renderer.
 *
 * Strictly uses printable 7-bit ASCII characters (0x20..0x7E) on a 41x15 Z-buffered
 * framebuffer. Cycles continuously through:
 *   Atom -> Cell -> DNA -> Protein -> Leaf -> Flask -> Microscope -> Telescope -> Rocket -> Math -> Atom
 */

export const COLS = 41;
export const ROWS = 15;

export type CellRole = "empty" | "dim" | "structure" | "accent" | "bright";

export interface AsciiCell {
  char: string;
  z: number;
  role: CellRole;
  intensity: number;
}

export interface PointerOffset {
  x: number;
  y: number;
}

export interface StemScene {
  id: string;
  label: string;
  render: (time: number, pointer: PointerOffset) => AsciiCell[][];
}

const DECODE_ASCII = [".", ",", ":", "-", "=", "+", "*", "/", "\\"];
const MORPH_SPARKS = ["*", "+", ":", ".", "/", "\\", "-", "~"];

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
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
    cell.intensity = clamp(intensity, 0.12, 1);
  }
}

/** Draw an ASCII bitmap centered at (cx, cy) with optional parallax shift. */
function stampArt(
  grid: AsciiCell[][],
  lines: string[],
  offsetX: number,
  offsetY: number,
  roleMap: (char: string, c: number, r: number) => { role: CellRole; intensity: number },
  z = 0,
): void {
  const h = lines.length;
  const w = Math.max(...lines.map((l) => l.length));
  const startRow = Math.round((ROWS - h) / 2 + offsetY);
  const startCol = Math.round((COLS - w) / 2 + offsetX);

  for (let r = 0; r < h; r++) {
    const line = lines[r];
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === " ") continue;
      const { role, intensity } = roleMap(ch, c, r);
      plot(grid, startCol + c, startRow + r, ch, role, intensity, z);
    }
  }
}

function rotateCamera(
  p: { x: number; y: number; z: number },
  camRx: number,
  camRy: number,
): { x: number; y: number; z: number } {
  const cosY = Math.cos(camRy);
  const sinY = Math.sin(camRy);
  const x1 = p.x * cosY + p.z * sinY;
  const z1 = -p.x * sinY + p.z * cosY;

  const cosX = Math.cos(camRx);
  const sinX = Math.sin(camRx);
  const y2 = p.y * cosX - z1 * sinX;
  const z2 = p.y * sinX + z1 * cosX;

  return { x: x1, y: y2, z: z2 };
}

function projectToCell(
  p: { x: number; y: number; z: number },
): { col: number; row: number; z: number; sx: number; sy: number } {
  const persp = 2.8 / (2.8 - p.z * 0.42);
  const sx = p.x * persp;
  const sy = p.y * persp;
  const col = Math.round((sx / 1.28) * ((COLS - 1) / 2) + (COLS - 1) / 2);
  const row = Math.round((sy / 1.12) * ((ROWS - 1) / 2) + (ROWS - 1) / 2);
  return { col, row, z: p.z, sx, sy };
}

function pickSlopeChar(dx: number, dy: number, depthNorm: number): string {
  const adx = Math.abs(dx) * 1.1;
  const ady = Math.abs(dy) * 0.58;

  if (depthNorm < 0.36) {
    if (ady > adx * 1.4) return ":";
    return dy * dx < 0 ? "'" : ".";
  }
  if (ady < adx * 0.36) return depthNorm > 0.65 ? "-" : "~";
  if (adx < ady * 0.42) return depthNorm > 0.62 ? "|" : ":";
  return dx * dy > 0 ? "\\" : "/";
}

// ============================================================================
// 1. ATOM — 3D Z-buffered nucleus, 3 tilted orbits, orbiting electrons + trails
// ============================================================================
const ATOM_ORBITS = [
  { roll: 0, tiltX: 1.16, speed: 2.25, phase: 0.4, radius: 1.04 },
  { roll: Math.PI / 3, tiltX: 1.16, speed: -2.45, phase: 2.5, radius: 1.04 },
  { roll: -Math.PI / 3, tiltX: 1.16, speed: 1.95, phase: 4.6, radius: 1.04 },
];

const ATOM_TRAIL = ["*", "+", "=", ":", "-", ".", "."];

const ATOM_NUCLEONS = (() => {
  const list: Array<{ x: number; y: number; z: number; isProton: boolean }> = [
    { x: 0, y: 0, z: 0, isProton: true },
  ];
  const count = 10;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const th = golden * i;
    const rad = 0.175 + (i % 2) * 0.03;
    list.push({
      x: Math.cos(th) * r * rad,
      y: y * rad,
      z: Math.sin(th) * r * rad,
      isProton: i % 2 === 0,
    });
  }
  return list;
})();

function orbitPoint3D(
  orbit: (typeof ATOM_ORBITS)[number],
  theta: number,
): { x: number; y: number; z: number } {
  const lx = Math.cos(theta) * orbit.radius;
  const ly = Math.sin(theta) * orbit.radius;
  const tx = lx;
  const ty = ly * Math.cos(orbit.tiltX);
  const tz = ly * Math.sin(orbit.tiltX);
  const cosR = Math.cos(orbit.roll);
  const sinR = Math.sin(orbit.roll);
  return { x: tx * cosR - ty * sinR, y: tx * sinR + ty * cosR, z: tz };
}

function renderAtom(time: number, pointer: PointerOffset): AsciiCell[][] {
  const grid = createGrid();
  const camRx = 0.22 + Math.sin(time * 0.55) * 0.08 + pointer.y * 0.38;
  const camRy = Math.sin(time * 0.4) * 0.16 + pointer.x * 0.48;

  for (const orbit of ATOM_ORBITS) {
    for (let i = 0; i < 112; i++) {
      const th = (i / 112) * Math.PI * 2;
      const p0 = rotateCamera(orbitPoint3D(orbit, th), camRx, camRy);
      const p1 = rotateCamera(orbitPoint3D(orbit, th + 0.06), camRx, camRy);
      const pr0 = projectToCell(p0);
      const pr1 = projectToCell(p1);
      const d = clamp((p0.z + 1.05) / 2.1, 0, 1);
      plot(
        grid,
        pr0.col,
        pr0.row,
        pickSlopeChar(pr1.sx - pr0.sx, pr1.sy - pr0.sy, d),
        d > 0.45 ? "structure" : "dim",
        0.26 + d * 0.56,
        pr0.z,
      );
    }
  }

  const nucRx = time * 0.95;
  const nucRy = time * 1.25;
  const breathe = 1 + Math.sin(time * 3.1) * 0.06;

  for (let i = 0; i < ATOM_NUCLEONS.length; i++) {
    const n = ATOM_NUCLEONS[i];
    const cosY = Math.cos(nucRy);
    const sinY = Math.sin(nucRy);
    const nx1 = (n.x * cosY + n.z * sinY) * breathe;
    const nz1 = (-n.x * sinY + n.z * cosY) * breathe;
    const cosX = Math.cos(nucRx);
    const sinX = Math.sin(nucRx);
    const ny2 = n.y * breathe * cosX - nz1 * sinX;
    const nz2 = n.y * breathe * sinX + nz1 * cosX;

    const w = rotateCamera({ x: nx1, y: ny2, z: nz2 }, camRx, camRy);
    const pr = projectToCell(w);
    const d = clamp((w.z + 0.25) / 0.5, 0, 1);
    const ch =
      i === 0
        ? Math.sin(time * 4) > 0
          ? "@"
          : "#"
        : n.isProton
          ? d > 0.55
            ? "#"
            : "+"
          : d > 0.55
            ? "%"
            : "o";
    plot(
      grid,
      pr.col,
      pr.row,
      ch,
      n.isProton ? "bright" : "structure",
      0.58 + d * 0.42,
      pr.z + 0.08,
    );
  }

  for (const orbit of ATOM_ORBITS) {
    const eTh = orbit.phase + time * orbit.speed;
    const dir = orbit.speed >= 0 ? 1 : -1;

    for (let k = ATOM_TRAIL.length; k >= 1; k--) {
      const w = rotateCamera(
        orbitPoint3D(orbit, eTh - dir * k * 0.115),
        camRx,
        camRy,
      );
      const pr = projectToCell(w);
      const d = clamp((w.z + 1.05) / 2.1, 0, 1);
      const fade = 1 - k / (ATOM_TRAIL.length + 1);
      plot(
        grid,
        pr.col,
        pr.row,
        ATOM_TRAIL[k - 1],
        "accent",
        0.28 + fade * 0.65 * (0.55 + d * 0.45),
        pr.z + 0.12,
      );
    }

    const ew = rotateCamera(orbitPoint3D(orbit, eTh), camRx, camRy);
    const ep = projectToCell(ew);
    const ed = clamp((ew.z + 1.05) / 2.1, 0, 1);
    plot(
      grid,
      ep.col,
      ep.row,
      ed > 0.62 ? "@" : ed > 0.35 ? "O" : "o",
      "bright",
      0.75 + ed * 0.25,
      ep.z + 0.22,
    );
  }

  return grid;
}

// ============================================================================
// 2. CELL — Living eukaryotic cell with undulating membrane, nucleus & organelles
// ============================================================================
function renderCell(time: number, pointer: PointerOffset): AsciiCell[][] {
  const grid = createGrid();
  const cx = (COLS - 1) / 2 + pointer.x * 1.4;
  const cy = (ROWS - 1) / 2 + pointer.y * 0.8;

  // Outer & inner plasma membrane with organic breathing ripple
  const samples = 110;
  for (let i = 0; i < samples; i++) {
    const a = (i / samples) * Math.PI * 2;
    const wave =
      1 +
      0.06 * Math.sin(3 * a + time * 1.7) +
      0.035 * Math.cos(5 * a - time * 1.2);
    const rx = 14.5 * wave;
    const ry = 5.9 * wave;
    const x = cx + Math.cos(a) * rx;
    const y = cy + Math.sin(a) * ry;

    const dx = -Math.sin(a) * rx;
    const dy = Math.cos(a) * ry;
    const ch = pickSlopeChar(dx, dy, 0.72);
    plot(grid, x, y, ch, "structure", 0.82, 0.3);

    // Delicate inner phospholipid bilayer dot
    const ix = cx + Math.cos(a) * (rx - 1.5);
    const iy = cy + Math.sin(a) * (ry - 0.7);
    if (i % 3 === 0) {
      plot(grid, ix, iy, ".", "dim", 0.38, 0.1);
    }
  }

  // Central cell nucleus + glowing nucleolus
  const ncx = cx - 1.2 + Math.sin(time * 1.1) * 0.6;
  const ncy = cy + Math.cos(time * 0.9) * 0.3;
  for (let i = 0; i < 42; i++) {
    const a = (i / 42) * Math.PI * 2;
    const nx = ncx + Math.cos(a) * 4.2;
    const ny = ncy + Math.sin(a) * 2.0;
    const ch = pickSlopeChar(-Math.sin(a) * 4.2, Math.cos(a) * 2.0, 0.78);
    plot(grid, nx, ny, ch, "accent", 0.82, 0.6);
  }
  plot(grid, ncx, ncy, "@", "bright", 1, 0.9);
  plot(grid, ncx - 1, ncy, "#", "bright", 0.85, 0.85);
  plot(grid, ncx + 1, ncy, "#", "bright", 0.85, 0.85);

  // Drifting mitochondria & organelles inside cytoplasm
  const organelles = [
    { bx: 7.2, by: -2.0, spd: 1.3, ph: 0.4, glyph: "(=)" },
    { bx: 6.4, by: 2.3, spd: 1.0, ph: 2.2, glyph: "(~)" },
    { bx: -8.5, by: -1.8, spd: 1.2, ph: 4.1, glyph: "(o)" },
    { bx: -7.4, by: 2.4, spd: 0.9, ph: 1.5, glyph: "(=)" },
  ];
  for (const org of organelles) {
    const ox = cx + org.bx + Math.sin(time * org.spd + org.ph) * 0.9;
    const oy = cy + org.by + Math.cos(time * org.spd * 0.8 + org.ph) * 0.45;
    for (let k = 0; k < org.glyph.length; k++) {
      plot(
        grid,
        ox - 1 + k,
        oy,
        org.glyph[k],
        k === 1 ? "bright" : "accent",
        k === 1 ? 0.95 : 0.72,
        0.5,
      );
    }
  }

  // Ribosome sparkles drifting softly
  const ribs = [
    [-4.5, -3.5],
    [2.5, -3.4],
    [10.2, 0.2],
    [-10.4, 0.4],
    [1.8, 3.6],
    [-3.5, 3.3],
  ];
  ribs.forEach(([rx, ry], idx) => {
    const pulse = 0.45 + 0.55 * Math.sin(time * 2.6 + idx * 1.4);
    plot(
      grid,
      cx + rx + Math.sin(time + idx) * 0.4,
      cy + ry,
      pulse > 0.72 ? "+" : ":",
      pulse > 0.72 ? "accent" : "dim",
      0.35 + pulse * 0.5,
      0.25,
    );
  });

  return grid;
}

// ============================================================================
// 3. DNA — Rotating 3D horizontal double helix with base-pair rungs
// ============================================================================
function renderDna(time: number, pointer: PointerOffset): AsciiCell[][] {
  const grid = createGrid();
  const cy = (ROWS - 1) / 2 + pointer.y * 0.7;
  const startCol = 4;
  const endCol = COLS - 5;
  const twistRate = 0.33;
  const phaseShift = time * 2.25 + pointer.x * 1.3;

  for (let col = startCol; col <= endCol; col++) {
    const u = (col - startCol) / (endCol - startCol);
    const phi = (col - startCol) * twistRate - phaseShift;
    const amp = 4.65 * (0.88 + 0.12 * Math.sin(u * Math.PI));

    const y1 = cy + Math.sin(phi) * amp;
    const z1 = Math.cos(phi);
    const y2 = cy + Math.sin(phi + Math.PI) * amp;
    const z2 = Math.cos(phi + Math.PI);

    // Base-pair rung every 2 columns
    if ((col - startCol) % 2 === 0) {
      const minY = Math.min(y1, y2);
      const maxY = Math.max(y1, y2);
      const span = maxY - minY;
      if (span > 1.2) {
        const steps = Math.ceil(span);
        for (let s = 1; s < steps; s++) {
          const frac = s / steps;
          const ry = minY + frac * span;
          const rz = (z1 + z2) * 0.5 - 0.1;
          const isMid = Math.abs(frac - 0.5) < 0.22;
          const ch = isMid ? (Math.abs(z1) > 0.4 ? "+" : ":") : "|";
          plot(
            grid,
            col,
            ry,
            ch,
            isMid ? "accent" : "dim",
            isMid ? 0.78 : 0.42,
            rz,
          );
        }
      }
    }

    // Strand 1 backbone (cobalt highlight in front)
    const d1 = (z1 + 1) * 0.5;
    const ch1 = d1 > 0.72 ? "@" : d1 > 0.48 ? "O" : d1 > 0.25 ? "o" : ".";
    plot(
      grid,
      col,
      y1,
      ch1,
      d1 > 0.52 ? "bright" : "accent",
      0.34 + d1 * 0.66,
      z1 + 0.15,
    );

    // Strand 2 backbone (deep ink & slate contrast)
    const d2 = (z2 + 1) * 0.5;
    const ch2 = d2 > 0.72 ? "#" : d2 > 0.48 ? "%" : d2 > 0.25 ? "+" : ".";
    plot(
      grid,
      col,
      y2,
      ch2,
      d2 > 0.52 ? "structure" : "dim",
      0.32 + d2 * 0.66,
      z2 + 0.15,
    );
  }

  return grid;
}

// ============================================================================
// 4. PROTEIN — 3D folding polypeptide alpha-helix & ribbon knot
// ============================================================================
function renderProtein(time: number, pointer: PointerOffset): AsciiCell[][] {
  const grid = createGrid();
  const camRx = 0.28 + Math.sin(time * 0.6) * 0.14 + pointer.y * 0.42;
  const camRy = time * 0.85 + pointer.x * 0.55;

  // Classic 3D trefoil-ribbon protein fold with helical micro-coils
  const samples = 150;
  for (let i = 0; i < samples; i++) {
    const t = (i / samples) * Math.PI * 2;
    const baseX = (Math.sin(t) + 2 * Math.sin(2 * t)) * 0.34;
    const baseY = (Math.cos(t) - 2 * Math.cos(2 * t)) * 0.34;
    const baseZ = -Math.sin(3 * t) * 0.42;

    // Add alpha-helix micro-coil modulation
    const coil = 0.08 * Math.sin(t * 10 + time * 1.8);
    const p = rotateCamera(
      { x: baseX + coil, y: baseY + coil * 0.6, z: baseZ },
      camRx,
      camRy,
    );
    const pr = projectToCell(p);
    const d = clamp((p.z + 1.0) / 2.0, 0, 1);

    const isResidue = i % 11 === 0;
    const ch = isResidue
      ? d > 0.55
        ? "@"
        : "O"
      : d > 0.75
        ? "#"
        : d > 0.52
          ? "="
          : d > 0.3
            ? "+"
            : ":";

    plot(
      grid,
      pr.col,
      pr.row,
      ch,
      isResidue ? "bright" : d > 0.55 ? "accent" : "structure",
      0.34 + d * 0.66,
      pr.z + (isResidue ? 0.15 : 0),
    );

    // Subtle ribbon thickness neighbor for front segments
    if (d > 0.62 && i % 2 === 0) {
      plot(grid, pr.col + 1, pr.row, "-", "structure", 0.32 + d * 0.3, pr.z - 0.05);
    }
  }

  return grid;
}

// ============================================================================
// 5. LEAF / PLANT — Swaying botanical leaf with midrib, veins & sparkles
// ============================================================================
function renderLeaf(time: number, pointer: PointerOffset): AsciiCell[][] {
  const grid = createGrid();
  const sway = Math.sin(time * 1.9) * 0.65 + pointer.x * 1.2;
  const cx = (COLS - 1) / 2;
  const cy = (ROWS - 1) / 2 + pointer.y * 0.6;

  // Stem from bottom-left into leaf base
  for (let i = 0; i <= 14; i++) {
    const u = i / 14;
    const sx = cx - 13 + u * 6.5 + sway * u * 0.25;
    const sy = cy + 5.2 - u * 2.2;
    plot(grid, sx, sy, u < 0.5 ? "/" : "-", "structure", 0.8, 0.4);
  }

  // Leaf blade along curved midrib from u = 0 (base) to u = 1 (pointed tip)
  const steps = 64;
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const mx = cx - 6.5 + u * 21.5 + sway * Math.pow(u, 1.3);
    const my = cy + 3.0 - u * 6.8 - Math.sin(u * Math.PI) * 1.4;

    // Central midrib
    const ribChar = u > 0.82 ? ">" : u > 0.4 ? "/" : "-";
    plot(grid, mx, my, ribChar, "accent", 0.88, 0.6);

    // Leaf width envelope (tapered base and sharp tip)
    const halfW = Math.pow(Math.sin(u * Math.PI), 0.78) * 5.2;
    if (halfW > 0.35) {
      // Perpendicular normal (rotated 90deg from tangent ~ (21.5, -6.8))
      const nx = 0.3;
      const ny = 0.95;

      // Upper & lower leaf margins
      const ux = mx - nx * halfW;
      const uy = my - ny * halfW * 0.85;
      const lx = mx + nx * halfW;
      const ly = my + ny * halfW * 0.85;

      const edgeCharU = u < 0.35 ? "/" : u < 0.72 ? "-" : "\\";
      const edgeCharL = u < 0.35 ? "\\" : u < 0.72 ? "_" : "/";
      plot(grid, ux, uy, edgeCharU, "structure", 0.9, 0.5);
      plot(grid, lx, ly, edgeCharL, "structure", 0.9, 0.5);

      // Lateral veins branching periodically off midrib
      if (i > 6 && i < steps - 6 && i % 10 === 0) {
        for (let v = 1; v <= 3; v++) {
          const vf = v / 3.5;
          plot(
            grid,
            mx - nx * halfW * vf + vf * 1.3,
            my - ny * halfW * 0.8 * vf,
            "-",
            "dim",
            0.55,
            0.3,
          );
          plot(
            grid,
            mx + nx * halfW * vf + vf * 1.3,
            my + ny * halfW * 0.8 * vf,
            "\\",
            "dim",
            0.55,
            0.3,
          );
        }
      }
    }
  }

  // Photosynthesis / morning dew sparkles around the leaf
  const sparkles = [
    [-2, -4],
    [7, -5],
    [13, -1],
    [4, 4],
    [-8, 0],
  ];
  sparkles.forEach(([dx, dy], idx) => {
    const p = 0.5 + 0.5 * Math.sin(time * 3.0 + idx * 1.7);
    if (p > 0.35) {
      plot(
        grid,
        cx + dx + sway * 0.3,
        cy + dy,
        p > 0.75 ? "*" : "+",
        "bright",
        0.3 + p * 0.65,
        0.7,
      );
    }
  });

  return grid;
}

// ============================================================================
// 6. FLASK — Bubbling Erlenmeyer chemistry flask with sloshing reagent
// ============================================================================
function renderFlask(time: number, pointer: PointerOffset): AsciiCell[][] {
  const grid = createGrid();
  const ox = pointer.x * 1.2;
  const oy = pointer.y * 0.6;
  const cx = (COLS - 1) / 2 + ox;

  const flaskLines = [
    "       .=======.       ",
    "        |     |        ",
    "        |     |        ",
    "       /       \\       ",
    "      /         \\      ",
    "     /           \\     ",
    "    /             \\    ",
    "   /               \\   ",
    "  /                 \\  ",
    " /                   \\ ",
    " \\___________________/ ",
  ];

  stampArt(
    grid,
    flaskLines,
    ox,
    oy + 1.2,
    (ch) => ({
      role: ch === "=" ? "accent" : "structure",
      intensity: ch === "=" ? 0.9 : 0.86,
    }),
    0.6,
  );

  // Sloshing liquid fill inside lower half of flask (rows 8..12)
  for (let row = 8; row <= 12; row++) {
    const halfSpan = Math.min(9, 4 + (row - 7) * 1.15);
    for (let dc = -Math.floor(halfSpan); dc <= Math.floor(halfSpan); dc++) {
      const col = cx + dc;
      if (row === 8) {
        const wave = Math.sin(dc * 0.65 + time * 4.0);
        plot(
          grid,
          col,
          row + oy,
          wave > 0.2 ? "~" : "-",
          "bright",
          0.92,
          0.45,
        );
      } else {
        const shimmer = 0.5 + 0.5 * Math.sin(dc * 0.5 + row * 1.1 - time * 2.5);
        plot(
          grid,
          col,
          row + oy,
          shimmer > 0.65 ? "~" : ":",
          "accent",
          0.32 + shimmer * 0.42,
          0.25,
        );
      }
    }
  }

  // Rising reaction bubbles from liquid up through the neck & vapor sparks
  const bubbles = [
    { phase: 0.0, dx: -1.8, speed: 0.42 },
    { phase: 0.33, dx: 1.4, speed: 0.5 },
    { phase: 0.66, dx: -0.2, speed: 0.38 },
    { phase: 0.18, dx: 0.7, speed: 0.46 },
  ];

  for (const b of bubbles) {
    const prog = (time * b.speed + b.phase) % 1;
    const by = 12 - prog * 11.4 + oy;
    const squeeze = by < 7 ? 0.35 : 1.0;
    const bx = cx + b.dx * squeeze + Math.sin(time * 4 + b.phase * 9) * 0.45;
    const ch = by < 2.4 ? (prog > 0.9 ? "." : "*") : prog > 0.55 ? "O" : "o";
    plot(grid, bx, by, ch, "bright", 0.5 + (1 - prog) * 0.5, 0.85);
  }

  return grid;
}

// ============================================================================
// 7. MICROSCOPE — Optical lab microscope with animated illuminated specimen
// ============================================================================
function renderMicroscope(time: number, pointer: PointerOffset): AsciiCell[][] {
  const grid = createGrid();
  const ox = pointer.x * 1.2;
  const oy = pointer.y * 0.6;
  const cx = (COLS - 1) / 2 + ox;

  const scopeLines = [
    "        .==.           ",
    "       /  /            ",
    "      /  /  .---.      ",
    "     /  /  /     \\     ",
    "    [==]  |   (O) |    ",
    "     ||    \\     /     ",
    "    /||\\    '--. \\     ",
    "                | |    ",
    "   ======       | |    ",
    "     ..        /  /    ",
    "    (==)_____.'  /     ",
    "  .=============.      ",
  ];

  stampArt(
    grid,
    scopeLines,
    ox,
    oy,
    (ch) => {
      if (ch === "O") return { role: "bright", intensity: 0.96 };
      if (ch === "=" || ch === "[" || ch === "]")
        return { role: "accent", intensity: 0.88 };
      return { role: "structure", intensity: 0.84 };
    },
    0.5,
  );

  // Glowing illuminated specimen & shimmering condenser light beam
  const pulse = 0.5 + 0.5 * Math.sin(time * 4.2);
  plot(
    grid,
    cx - 6,
    9 + oy,
    pulse > 0.5 ? "*" : "+",
    "bright",
    0.65 + pulse * 0.35,
    0.9,
  );
  plot(
    grid,
    cx - 5,
    9 + oy,
    pulse > 0.7 ? "@" : "o",
    "bright",
    0.7 + pulse * 0.3,
    0.9,
  );
  plot(
    grid,
    cx - 6,
    10 + oy,
    pulse > 0.5 ? ":" : ".",
    "accent",
    0.45 + pulse * 0.45,
    0.7,
  );

  // Subtle focus shimmer near eyepiece
  if (pulse > 0.45) {
    plot(grid, cx - 2, 1 + oy, "*", "accent", 0.4 + pulse * 0.5, 0.8);
  }

  return grid;
}

// ============================================================================
// 8. TELESCOPE — Refracting observatory telescope on tripod + twinkling stars
// ============================================================================
function renderTelescope(time: number, pointer: PointerOffset): AsciiCell[][] {
  const grid = createGrid();
  const ox = pointer.x * 1.2;
  const oy = pointer.y * 0.6;
  const cx = (COLS - 1) / 2 + ox;

  const scopeLines = [
    "                .---/==|",
    "           .---'   /  / ",
    "      .---'  o    /  /  ",
    "  ==:'          .'--'   ",
    "      '---..__.'        ",
    "           (#)          ",
    "          / | \\         ",
    "         /  |  \\        ",
    "        /   |   \\       ",
    "       /    |    \\      ",
  ];

  stampArt(
    grid,
    scopeLines,
    ox - 2,
    oy + 1.2,
    (ch) => {
      if (ch === "#" || ch === "o") return { role: "bright", intensity: 0.95 };
      if (ch === "=" || ch === "(" || ch === ")")
        return { role: "accent", intensity: 0.88 };
      return { role: "structure", intensity: 0.85 };
    },
    0.55,
  );

  // Twinkling night sky starfield where the lens is aimed
  const stars = [
    { x: 10, y: 1.5, ph: 0.0, spd: 3.1 },
    { x: 14.5, y: 2.5, ph: 1.4, spd: 2.4 },
    { x: 12.5, y: 4.8, ph: 2.8, spd: 3.6 },
    { x: 6.5, y: 1.2, ph: 4.1, spd: 2.7 },
    { x: -12, y: 2.2, ph: 0.8, spd: 2.2 },
    { x: -8.5, y: 1.0, ph: 3.5, spd: 3.3 },
    { x: 15.5, y: 6.5, ph: 2.0, spd: 2.9 },
  ];

  for (const s of stars) {
    const tw = 0.5 + 0.5 * Math.sin(time * s.spd + s.ph);
    const ch = tw > 0.78 ? "*" : tw > 0.45 ? "+" : ".";
    plot(
      grid,
      cx + s.x,
      s.y + oy,
      ch,
      tw > 0.6 ? "bright" : "accent",
      0.32 + tw * 0.68,
      0.8,
    );
  }

  return grid;
}

// ============================================================================
// 9. ROCKET — Soaring space rocket with flickering plasma plume & starfield
// ============================================================================
function renderRocket(time: number, pointer: PointerOffset): AsciiCell[][] {
  const grid = createGrid();
  const bobY = Math.sin(time * 2.8) * 0.45 + pointer.y * 0.6;
  const ox = pointer.x * 1.3;
  const cx = (COLS - 1) / 2 + ox;

  const rocketLines = [
    "     ^     ",
    "    / \\    ",
    "   /   \\   ",
    "   |===|   ",
    "   |(O)|   ",
    "   |   |   ",
    "  /|   |\\  ",
    " /_|===|_\\ ",
    "   /___\\   ",
  ];

  stampArt(
    grid,
    rocketLines,
    ox,
    bobY - 1.4,
    (ch) => {
      if (ch === "O" || ch === "^") return { role: "bright", intensity: 0.98 };
      if (ch === "=" || ch === "(" || ch === ")")
        return { role: "accent", intensity: 0.9 };
      return { role: "structure", intensity: 0.88 };
    },
    0.7,
  );

  // Dynamic flickering ASCII exhaust plume below nozzle (rows 10..13)
  const flameGlyphs = ["V", "v", "*", "+", ":", "."];
  for (let r = 0; r < 4; r++) {
    const row = 10.5 + r + bobY;
    const spread = Math.max(0, 2 - Math.floor(r / 1.4));
    for (let dc = -spread; dc <= spread; dc++) {
      const hash = Math.abs(
        Math.floor(
          Math.sin((dc + 7) * 19.3 + r * 41.7 + Math.floor(time * 16)) * 43758.5,
        ),
      );
      const idx = Math.min(flameGlyphs.length - 1, r + (hash % 2));
      if (r === 3 && hash % 2 === 0 && dc !== 0) continue;
      plot(
        grid,
        cx + dc,
        row,
        flameGlyphs[idx],
        r < 2 ? "bright" : "accent",
        0.92 - r * 0.18,
        0.65,
      );
    }
  }

  // Passing starfield streaming downward to convey flight
  const stars = [
    { x: -13, phase: 0.1, spd: 0.35 },
    { x: -8.5, phase: 0.6, spd: 0.48 },
    { x: 9, phase: 0.3, spd: 0.42 },
    { x: 13.5, phase: 0.8, spd: 0.32 },
    { x: -11, phase: 0.85, spd: 0.28 },
    { x: 11.5, phase: 0.5, spd: 0.52 },
  ];
  for (const s of stars) {
    const sy = ((time * s.spd + s.phase) % 1) * (ROWS - 1);
    plot(
      grid,
      cx + s.x,
      sy,
      s.spd > 0.44 ? "|" : s.spd > 0.36 ? "+" : ".",
      s.spd > 0.44 ? "accent" : "dim",
      0.35 + s.spd * 0.9,
      0.2,
    );
  }

  return grid;
}

// ============================================================================
// 10. MATH — Sculptural ASCII Sigma, Pi, live rippling sine wave & operators
// ============================================================================
function renderMath(time: number, pointer: PointerOffset): AsciiCell[][] {
  const grid = createGrid();
  const ox = pointer.x * 1.2;
  const oy = pointer.y * 0.6;
  const cx = (COLS - 1) / 2 + ox;

  const symbols = [
    "  .=====.       .=========.  ",
    "   \\               ||  ||    ",
    "    >              ||  ||    ",
    "   /               ||  ||    ",
    "  '====='          ||  '\\   ",
  ];

  stampArt(
    grid,
    symbols,
    ox,
    oy - 2.0,
    (ch) => ({
      role: ch === "=" || ch === ">" ? "bright" : "structure",
      intensity: ch === "=" || ch === ">" ? 0.95 : 0.88,
    }),
    0.7,
  );

  // Live oscillating sine wave across lower canvas
  const waveYBase = 11.2 + oy;
  for (let c = 4; c <= COLS - 5; c++) {
    const phase = c * 0.32 - time * 3.0;
    const wy = waveYBase + Math.sin(phase) * 1.55;
    const slope = Math.cos(phase);
    const ch = slope > 0.55 ? "\\" : slope < -0.55 ? "/" : "~";
    const crest = Math.abs(Math.sin(phase));
    plot(
      grid,
      c,
      wy,
      ch,
      crest > 0.72 ? "bright" : "accent",
      0.5 + crest * 0.45,
      0.6,
    );
  }

  // Orbiting pure-ASCII math operators (+, -, *, /, =, ^, %)
  const ops = [
    { ch: "+", x: -1.2, y: 4.5, ph: 0.2 },
    { ch: "=", x: -1.0, y: 7.2, ph: 1.5 },
    { ch: "*", x: -14.5, y: 3.0, ph: 2.6 },
    { ch: "/", x: 14.5, y: 3.2, ph: 3.9 },
    { ch: "^", x: 15.2, y: 7.5, ph: 4.8 },
    { ch: "%", x: -15.0, y: 7.6, ph: 5.5 },
  ];
  for (const op of ops) {
    const bob = Math.sin(time * 2.4 + op.ph) * 0.55;
    const glow = 0.5 + 0.5 * Math.sin(time * 3.1 + op.ph);
    plot(
      grid,
      cx + op.x,
      op.y + bob + oy,
      op.ch,
      glow > 0.58 ? "bright" : "accent",
      0.42 + glow * 0.55,
      0.75,
    );
  }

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
          angle: Math.atan2((r - cy) * 1.9, c - cx),
        });
      }
    }
  }
  // Sort radially by angle so morph trajectories swirl coherently instead of crossing chaotically
  pts.sort((a, b) => a.angle - b.angle);
  return pts;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Fluid particle-swarm morph between two live ASCII grids.
 * Active cells glide along gentle swirling arcs, glinting through pure-ASCII
 * sparks mid-flight before locking seamlessly into the target sculpture.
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

    // Base linear travel + gentle coherent swirl perpendicular to travel vector
    const dx = b.col - a.col;
    const dy = b.row - a.row;
    const swirl = arcBell * 0.24 * Math.sin(i * 0.7 + time * 3.0);

    const col = a.col + dx * ease - dy * swirl;
    const row = a.row + dy * ease + dx * swirl * 0.45;
    const z = a.cell.z * (1 - ease) + b.cell.z * ease + arcBell * 0.2;

    // Mid-flight ASCII energy spark, then cleanly resolve to target glyph
    let char: string;
    let role: CellRole;
    if (ease > 0.26 && ease < 0.74) {
      const sparkIdx = (i + Math.floor(time * 18)) % MORPH_SPARKS.length;
      char = MORPH_SPARKS[sparkIdx];
      role = sparkIdx < 2 ? "bright" : "accent";
    } else {
      const chosen = ease < 0.5 ? a.cell : b.cell;
      char = chosen.char;
      role = chosen.role;
    }

    const intensity =
      a.cell.intensity * (1 - ease) +
      b.cell.intensity * ease +
      arcBell * 0.12;

    plot(out, col, row, char, role, intensity, z);
  }

  return out;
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
