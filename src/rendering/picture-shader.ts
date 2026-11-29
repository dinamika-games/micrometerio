// The WGSL shader of the picture layer. One full-screen pass computes, for
// every pixel: where it is in the camera picture and on the plate (through
// the homography, both ways), the camera colour, the metric grid, the
// effects on the markers (the code read off every marker found, revealed
// cell by cell; the plate's missing ones), the ripple when the plate is found, the loupe and
// a vignette.
//
// The grid is exact under perspective because every pixel is mapped to the
// plate. Subdivisions fade out when a cell is smaller than a few pixels on
// the screen, and also when it is smaller than a few pixels of the *camera
// picture* (the ratio of the screen-space derivatives of the image and plate
// coordinates): zooming in digitally never shows finer lines than the camera
// resolved.

export const MAX_MARKERS = 8;
/** Raw detections drawn (the plates have at most 8 markers; a few spare for stray ones). */
export const MAX_DETECTIONS = 12;
/** The first vec4 of the detections in the uniform buffer. */
export const DETECTIONS_AT = 17 + 2 * MAX_MARKERS;
/** Floats in the uniform buffer (vec4 each). */
export const UNIFORM_VEC4S = DETECTIONS_AT + 4 * MAX_DETECTIONS;

export const PICTURE_SHADER = /* wgsl */ `
struct U {
  viewport: vec4f,   // width, height (device px), time (s), mode (0 image, 1 flat)
  view: vec4f,       // offset x, offset y, scale (device px per content unit), searching
  image: vec4f,      // image width, height, has image, plate valid
  h0: vec4f, h1: vec4f, h2: vec4f,   // image px -> plate mm
  g0: vec4f, g1: vec4f, g2: vec4f,   // plate mm -> image px
  grid: vec4f,       // minor (mm), major (mm), opacity, visible
  gridColour: vec4f, // rgb, line width (device px)
  plate: vec4f,      // kind (0 square, 1 ring), outer (half or radius), inner radius, lock age (s)
  loupe: vec4f,      // centre x, y, radius (device px), magnification (0: off)
  loupeSrc: vec4f,   // source x, y (device px), device pixel ratio, marker count
  scale: vec4f,      // printer scale x, y, _, _
  counts: vec4f,     // detection count, _, _, _
  pad1: vec4f,
  markers: array<vec4f, ${2 * MAX_MARKERS}>, // (cx, cy, size, rotation), (state 1 seen 2 missing 3 rejected, age, _, _)
  // Per detection: image px -> marker uv (0..1 over the marker, as printed) in three rows, then (code, age, fade, rejected).
  detections: array<vec4f, ${4 * MAX_DETECTIONS}>,
};

@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

fn hmap(r0: vec4f, r1: vec4f, r2: vec4f, p: vec2f) -> vec3f {
  let q = vec3f(p, 1.0);
  return vec3f(dot(r0.xyz, q), dot(r1.xyz, q), dot(r2.xyz, q));
}

fn over(dst: vec3f, colour: vec3f, alpha: f32) -> vec3f {
  return mix(dst, colour, clamp(alpha, 0.0, 1.0));
}

fn sdBox(p: vec2f, half: vec2f) -> f32 {
  let q = abs(p) - half;
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
}

// Overshoots a little and settles: a spring. (No pow(): it is undefined for a negative base.)
fn springOut(t0: f32) -> f32 {
  let a = clamp(t0, 0.0, 1.0) - 1.0;
  let s = 2.0;
  return 1.0 + (s + 1.0) * a * a * a + s * a * a;
}

// Antialiased grid lines of one spacing: returns (coverage, distance in px).
fn gridLines(plate: vec2f, rate: vec2f, spacing: f32, width: f32) -> vec2f {
  let d = abs(fract(plate / spacing + 0.5) - 0.5) * spacing;  // mm to the nearest line, per axis
  let dpx = d / max(rate, vec2f(1e-6));                       // in device px
  let m = min(dpx.x, dpx.y);
  return vec2f(1.0 - smoothstep(width * 0.5 - 0.6, width * 0.5 + 0.6, m), m);
}

@fragment
fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let frag = position.xy;
  let time = u.viewport.z;
  let isFlat = u.viewport.w > 0.5;
  let dpr = u.loupeSrc.z;

  // The loupe: inside it, look at the magnified neighbourhood of the source point.
  let loupeOn = u.loupe.w > 0.0;
  let dl = distance(frag, u.loupe.xy);
  let inLoupe = loupeOn && dl < u.loupe.z;
  let q = select(frag, u.loupeSrc.xy + (frag - u.loupe.xy) / max(u.loupe.w, 1.0), inLoupe);
  let content = (q - u.view.xy) / u.view.z;

  // Image and plate coordinates of this pixel.
  let pi = hmap(u.h0, u.h1, u.h2, content);
  let ip = hmap(u.g0, u.g1, u.g2, content);
  let plateValid = u.image.w > 0.5;
  let plate = select(pi.xy / pi.z, content, isFlat);
  let img = select(content, ip.xy / ip.z, isFlat);
  let inFront = select(true, ip.z > 0.0, isFlat) && select(pi.z > 0.0, true, isFlat);

  // Derivatives in uniform control flow.
  let px = dpdx(plate);
  let py = dpdy(plate);
  let ix = dpdx(img);
  let iy = dpdy(img);
  let rate = vec2f(length(vec2f(px.x, py.x)), length(vec2f(px.y, py.y))); // mm per device px, per axis
  let plateArea = abs(px.x * py.y - px.y * py.x);
  let imageArea = abs(ix.x * iy.y - ix.y * iy.x);
  let opticalPxPerMm = sqrt(imageArea / max(plateArea, 1e-12));

  let uv = img / max(u.image.xy, vec2f(1.0));
  let sampled = textureSample(tex, samp, uv).rgb;
  let inImage = u.image.z > 0.5 && all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0)) && inFront && (plateValid || !isFlat);

  var colour = vec3f(0.06, 0.08, 0.09);
  // A faint dotted backdrop outside the picture.
  let dots = step(0.82, fract(frag.x / (14.0 * dpr))) * step(0.82, fract(frag.y / (14.0 * dpr)));
  colour = colour + dots * 0.03;
  colour = select(colour, sampled, inImage);

  // Where the plate is, relative to its outline (mm; negative inside).
  let kind = u.plate.x;
  let outer = u.plate.y;
  let r = length(plate);
  let outside = select(max(abs(plate.x), abs(plate.y)) - outer, r - outer, kind > 0.5);

  if (plateValid) {
    // In the flat view, dim everything beyond the plate.
    if (isFlat) {
      colour = colour * (1.0 - 0.45 * smoothstep(0.0, outer * 0.08, outside));
    }

    // The ripple when the plate is found.
    let lock = u.plate.w;
    let front = lock * outer * 1.8;
    let reveal = select(1.0, 1.0 - smoothstep(front - outer * 0.08, front + outer * 0.08, r), lock < 2.0);
    let ringBand = exp(-pow((r - front) / (outer * 0.05), 2.0)) * (1.0 - smoothstep(0.6, 1.6, lock));
    colour = over(colour, vec3f(0.55, 1.0, 0.9), 0.55 * ringBand);

    // The grid, fading away from the plate.
    if (u.grid.w > 0.5) {
      let fadeOut = 1.0 - smoothstep(0.0, outer * 0.06, outside);
      let width = u.gridColour.w;
      let tint = u.gridColour.rgb;
      let minorS = u.grid.x;
      let majorS = u.grid.y;
      let cellMinor = minorS / max(max(rate.x, rate.y), 1e-6);
      let cellMajor = majorS / max(max(rate.x, rate.y), 1e-6);
      let fadeMinor = smoothstep(5.0 * dpr, 14.0 * dpr, cellMinor) * smoothstep(2.0, 4.0, minorS * opticalPxPerMm);
      let fadeMajor = smoothstep(5.0 * dpr, 14.0 * dpr, cellMajor) * smoothstep(2.0, 4.0, majorS * opticalPxPerMm);
      let a = gridLines(plate, rate, minorS, width);
      let b = gridLines(plate, rate, majorS, width * 1.7);
      let axes = 1.0 - smoothstep(width * 1.3 - 0.6, width * 1.3 + 0.6, min(abs(plate.x) / max(rate.x, 1e-6), abs(plate.y) / max(rate.y, 1e-6)));
      // A gentle shimmer running across the plate.
      let sweep = fract(time * 0.12);
      let shimmer = 1.0 + 0.6 * exp(-pow(((plate.x + plate.y) / (4.0 * outer) + 0.5) - (sweep * 1.6 - 0.3), 2.0) * 120.0);
      let alpha = u.grid.z * fadeOut * reveal;
      let minorA = a.x * fadeMinor * 0.55;
      let majorA = b.x * fadeMajor;
      let axisA = axes * 0.9 * fadeMajor;
      let glow = exp(-b.y / (3.0 * dpr)) * fadeMajor * 0.22;
      colour = colour + tint * glow * alpha * shimmer;
      colour = over(colour, tint, max(max(minorA, majorA), axisA) * alpha * min(shimmer, 1.25));
    }

    // The plate's markers that are not read (or not trusted): a dashed outline
    // that calls for attention. The ones read are drawn below, as detections.
    let count = i32(u.loupeSrc.w);
    for (var k = 0; k < ${MAX_MARKERS}; k = k + 1) {
      if (k >= count) { break; }
      let m0 = u.markers[2 * k];
      let m1 = u.markers[2 * k + 1];
      let c = cos(-m0.w);
      let s = sin(-m0.w);
      let d = plate - m0.xy;
      let local = vec2f(c * d.x - s * d.y, s * d.x + c * d.y) / m0.z;    // marker units, centre 0
      let state = m1.x;
      let aa = max(max(rate.x, rate.y) / m0.z, 1e-4) * 1.5;
      if (state > 1.5) {
        // Missing (2) or rejected (3).
        let sd = sdBox(local, vec2f(0.54));
        let edge = 1.0 - smoothstep(0.0, aa + 0.015, abs(sd));
        let perimeter = atan2(local.y, local.x);
        let dash = step(0.5, fract(perimeter * 3.0 / 3.14159 + time * 0.5));
        let warm = select(vec3f(1.0, 0.55, 0.25), vec3f(1.0, 0.3, 0.35), state > 2.5);
        let pulse = 0.55 + 0.45 * sin(time * 4.0);
        colour = over(colour, warm, edge * dash * pulse * 0.9);
      }
    }
  }

  // The markers as the detector reads them, with or without a plate: brackets
  // lock on, the code read pops out large and springs back onto the marker,
  // its cells lighting up one after the other under a sweeping line, and a
  // ring pings outward. Teal when read, red when rejected by the plate.
  let canDraw = u.image.z > 0.5 && inFront && (plateValid || !isFlat);
  let nDetections = i32(u.counts.x);
  for (var k = 0; k < ${MAX_DETECTIONS}; k = k + 1) {
    if (k >= nDetections) { break; }
    let r0 = u.detections[4 * k];
    let r1 = u.detections[4 * k + 1];
    let r2 = u.detections[4 * k + 2];
    let p = u.detections[4 * k + 3];
    let hq = hmap(r0, r1, r2, img);
    if (!canDraw || hq.z <= 0.0) { continue; }
    let uv = hq.xy / hq.z;
    if (max(abs(uv.x - 0.5), abs(uv.y - 0.5)) > 1.8) { continue; }
    // How much uv changes over a device pixel (for antialiasing), through the image derivatives.
    let hx = hmap(r0, r1, r2, img + ix);
    let hy = hmap(r0, r1, r2, img + iy);
    let fw = max(length(hx.xy / hx.z - uv), length(hy.xy / hy.z - uv)) + 1e-5;

    let code = u32(p.x + 0.5);
    let age = p.y;
    let fade = p.z;
    let tint = select(vec3f(0.2, 1.0, 0.75), vec3f(1.0, 0.3, 0.35), p.w > 0.5);
    let hot = vec3f(1.0, 0.98, 0.85);
    let ink = vec3f(0.02, 0.07, 0.12);
    let d = sdBox(uv - 0.5, vec2f(0.5));

    // A soft glow around the marker, breathing a little.
    let breathe = 0.8 + 0.2 * sin(time * 4.0 + f32(k));
    colour = colour + tint * (0.3 * exp(-max(d, 0.0) * 6.0) * step(0.0, d) * breathe * fade);

    // The ping: a ring that runs outward when the marker is first found.
    let ring = 0.05 + age * 1.3;
    let ringWidth = 0.05 + 1.5 * fw;
    colour = over(colour, hot, fade * (1.0 - smoothstep(0.0, 0.5, age)) * (1.0 - smoothstep(0.0, ringWidth, abs(d - ring))));

    // The code as it was read: it pops out large, then springs back onto the marker.
    let pop = mix(2.0, 1.0, springOut(age / 0.55));
    let cuv = (uv - 0.5) / pop + 0.5;
    let inCode = sdBox(cuv - 0.5, vec2f(0.5));
    if (inCode < 0.0) {
      let cell = clamp(vec2i(floor(cuv * 6.0)), vec2i(0), vec2i(5));
      let border = cell.x == 0 || cell.y == 0 || cell.x == 5 || cell.y == 5;
      let index = select((cell.y - 1) * 4 + (cell.x - 1), 0, border);
      let revealAt = 0.06 + f32(index) * 0.02;
      let shown = smoothstep(revealAt, revealAt + 0.06, age);
      let flash = step(revealAt, age) * exp(-max(age - revealAt, 0.0) * 10.0);
      // Strong while it pops, then calm, so that the picture shows through.
      let strength = mix(0.3, 0.92, 1.0 - smoothstep(0.6, 1.6, age)) * shown * fade;
      let lines = 0.85 + 0.15 * sin(cuv.y * 60.0 - time * 9.0);
      let white = !border && ((code >> u32(15 - index)) & 1u) == 1u;
      if (white) {
        colour = over(colour, mix(tint, hot, 0.2 + 0.7 * flash) * lines, strength);
      } else {
        colour = over(colour, ink, strength * 0.85);
      }
      // The sweep: a bright line running down over the code as it is read.
      let sweepY = (age - 0.04) / 0.4;
      let band = exp(-abs(cuv.y - sweepY) * 30.0) * (1.0 - smoothstep(0.95, 1.15, sweepY)) * step(sweepY, 1.15);
      colour = over(colour, hot, 0.9 * band * fade);
    }
    // The outline of the code.
    let outline = 1.0 - smoothstep(0.0, 0.03 + 1.2 * fw / pop, abs(inCode));
    colour = over(colour, tint, outline * 0.9 * fade);

    // The brackets at the corners, locking on from far out.
    let unlocked = 1.0 - smoothstep(0.0, 0.3, age);
    let lock = 1.0 - unlocked * unlocked * unlocked;
    let scale = mix(2.4, 1.16, lock);
    let b = abs(uv - 0.5) / scale;
    let edge = abs(max(b.x, b.y) - 0.5);
    let width = 0.045 + 1.5 * fw / scale;
    let bracket = (1.0 - smoothstep(width * 0.5, width, edge)) * step(0.27, min(b.x, b.y));
    colour = over(colour, mix(tint, hot, 0.25 + 0.5 * (1.0 - lock)), bracket * fade);
  }

  // Searching: a soft scan line sweeping down.
  if (u.view.w > 0.5) {
    let y = frag.y / u.viewport.y;
    let sweepY = fract(time * 0.35) * 1.3 - 0.15;
    let band = exp(-pow((y - sweepY) * 18.0, 2.0));
    colour = colour + vec3f(0.25, 0.9, 0.8) * band * 0.18;
  }

  // Vignette.
  let sv = frag / u.viewport.xy - 0.5;
  colour = colour * (1.0 - 0.35 * pow(length(sv) * 1.35, 3.0));

  // The loupe's glass: rim, shadow and crosshair.
  if (loupeOn) {
    let rim = 1.0 - smoothstep(1.5 * dpr, 3.0 * dpr, abs(dl - u.loupe.z));
    let shadow = (1.0 - smoothstep(u.loupe.z, u.loupe.z + 14.0 * dpr, dl)) * step(u.loupe.z, dl) * 0.45;
    colour = colour * (1.0 - shadow);
    let rel = frag - u.loupe.xy;
    let gap = 7.0 * dpr;
    let hair = (1.0 - smoothstep(0.6 * dpr, 1.4 * dpr, min(abs(rel.x), abs(rel.y)))) * step(gap, max(abs(rel.x), abs(rel.y)));
    let hairA = select(0.0, hair * 0.9, inLoupe);
    colour = over(colour, vec3f(1.0, 0.25, 0.4), hairA);
    let dot = 1.0 - smoothstep(1.2 * dpr, 2.2 * dpr, length(rel));
    colour = over(colour, vec3f(1.0, 0.25, 0.4), dot);
    // A touch of glassy highlight.
    let hl = exp(-pow(distance(frag, u.loupe.xy + vec2f(-0.4, -0.45) * u.loupe.z) / (0.35 * u.loupe.z), 2.0)) * 0.12;
    colour = colour + select(0.0, hl, inLoupe);
    colour = over(colour, vec3f(1.0, 1.0, 1.0), rim);
  }

  return vec4f(colour, 1.0);
}
`;

export const MIPMAP_SHADER = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
struct V { @builtin(position) p: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: V;
  o.p = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
@fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(src, samp, v.uv); }
`;
