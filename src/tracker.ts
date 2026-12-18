import { clamp, PATCH_BYTES, type Point } from './protocol.ts';

/** Side of the square appearance template. A template is sent between peers as PATCH_BYTES grayscale bytes. */
export const PATCH_SIDE = 16;
if (PATCH_SIDE * PATCH_SIDE !== PATCH_BYTES) throw new Error('Template size must match the protocol');
const WORK_SIZE = 256;            // longest side of the working frame, in pixels
const MIN_NORM = 4.5 * PATCH_SIDE; // roughly 4.5 gray levels of texture; flatter patches cannot be told apart reliably
const MIN_SCORE = .6;             // normalized correlation needed to keep following
const REACQUIRE_SCORE = .7;       // stricter while searching, so a wrong look-alike is not adopted
const UPDATE_SCORE = .82;         // only a confident match is blended into the template
const LOST_AFTER_MS = 1200;       // no acceptable match for this long ends the lock

type Match = { score: number; x: number; y: number; s: number };
export type Region = { point: Point; width: number; height: number };

function center(values: Float32Array) {
  let mean = 0;
  for (let i = 0; i < values.length; i++) mean += values[i];
  mean /= values.length;
  let sum = 0;
  for (let i = 0; i < values.length; i++) { values[i] -= mean; sum += values[i] * values[i]; }
  return Math.sqrt(sum);
}
function scale(values: Float32Array, norm: number) { for (let i = 0; i < values.length; i++) values[i] /= norm; }
/** Zero-mean, unit-length copy in place. Returns the texture strength; flat patches are left unscaled. */
function normalize(values: Float32Array) {
  const norm = center(values);
  if (norm >= MIN_NORM) scale(values, norm);
  return norm;
}

/**
 * Small, fast appearance tracker for one item. Runs entirely on the device that owns the camera:
 * the guide sends a tap (and a tiny template) once, then only positions travel back.
 * It works on a grayscale copy of the frame, matches a 16x16 template by normalized correlation,
 * searches around the predicted position (coarse then fine), widens the search when the item is
 * briefly lost, and slowly adapts the template to lighting and angle changes.
 */
export class PatchTracker {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d', { willReadFrequently: true });
  private gray = new Uint8Array(0);
  private w = 0;
  private h = 0;
  private template: Float32Array | null = null;
  private candidate = new Float32Array(PATCH_BYTES);
  private point: Point = { x: .5, y: .5 };
  private width = .12;
  private height = .12;
  private baseWidth = .12;
  private baseHeight = .12;
  private vx = 0;
  private vy = 0;
  private missSince = 0;
  private lastScore = 0;

  private frame(video: HTMLVideoElement) {
    if (!this.ctx || !video.videoWidth || !video.videoHeight || video.readyState < 2) return false;
    const ratio = Math.min(1, WORK_SIZE / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.max(32, Math.round(video.videoWidth * ratio)), h = Math.max(32, Math.round(video.videoHeight * ratio));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    try {
      this.ctx.drawImage(video, 0, 0, w, h);
      const data = this.ctx.getImageData(0, 0, w, h).data;
      if (data.length < w * h * 4) return false;
      if (this.gray.length !== w * h) this.gray = new Uint8Array(w * h);
      const gray = this.gray;
      for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
      this.w = w; this.h = h;
      return true;
    } catch { this.stop(); return false; }
  }
  /** Reads a PATCH_SIDE x PATCH_SIDE grid covering the given region (working-frame pixels). */
  private sample(cx: number, cy: number, pw: number, ph: number, out: Float32Array) {
    const w = this.w, x0 = cx - pw / 2, y0 = cy - ph / 2;
    if (x0 < 0 || y0 < 0 || x0 + pw > w - 1 || y0 + ph > this.h - 1) return false;
    const gray = this.gray, sx = pw / (PATCH_SIDE - 1), sy = ph / (PATCH_SIDE - 1);
    for (let j = 0; j < PATCH_SIDE; j++) {
      const row = Math.round(y0 + j * sy) * w;
      for (let i = 0; i < PATCH_SIDE; i++) out[j * PATCH_SIDE + i] = gray[row + Math.round(x0 + i * sx)];
    }
    return true;
  }
  private score(template: Float32Array, cx: number, cy: number, pw: number, ph: number) {
    const candidate = this.candidate;
    if (!this.sample(cx, cy, pw, ph, candidate) || normalize(candidate) < MIN_NORM) return -1;
    let score = 0;
    for (let i = 0; i < PATCH_BYTES; i++) score += candidate[i] * template[i];
    return score;
  }
  private search(template: Float32Array, cx: number, cy: number, radius: number, step: number, pw: number, ph: number): Match {
    let best: Match = { score: -1, x: cx, y: cy, s: 1 };
    const x0 = Math.round(cx), y0 = Math.round(cy);
    for (let y = y0 - radius; y <= y0 + radius; y += step) for (let x = x0 - radius; x <= x0 + radius; x += step) {
      const score = this.score(template, x, y, pw, ph);
      if (score > best.score) best = { score, x, y, s: 1 };
    }
    return best;
  }
  /** Fine pass around a coarse match, optionally trying slightly different sizes. A size change must clearly win. */
  private refine(template: Float32Array, from: Match, radius: number, scales: number[], pw: number, ph: number): Match {
    let best = from, bestAdjusted = from.score;
    for (const s of scales) for (let y = from.y - radius; y <= from.y + radius; y++) for (let x = from.x - radius; x <= from.x + radius; x++) {
      const score = this.score(template, x, y, pw * s, ph * s), adjusted = score - (s === 1 ? 0 : .02);
      if (adjusted > bestAdjusted) { bestAdjusted = adjusted; best = { score, x, y, s }; }
    }
    return best;
  }
  /** Normalized region for a tap or a dragged box, on a frame of the given size. */
  private static region(w: number, h: number, p: Point, size?: { width: number; height: number }): Region {
    const width = clamp(size?.width ?? 36 / w, 16 / w, .55), height = clamp(size?.height ?? 36 / h, 16 / h, .55);
    return { width, height, point: { x: clamp(p.x, width / 2 + .01, 1 - width / 2 - .01), y: clamp(p.y, height / 2 + .01, 1 - height / 2 - .01) } };
  }

  /**
   * Guide side: captures the tapped region from the live picture so the camera device can find the same
   * item in its own frame. `patch` is null when the region is too plain; the camera device then locks on its own.
   */
  static capture(video: HTMLVideoElement, p: Point, size?: { width: number; height: number }): (Region & { patch: Uint8Array | null }) | null {
    const probe = new PatchTracker();
    if (!probe.frame(video)) return null;
    const region = PatchTracker.region(probe.w, probe.h, p, size), raw = new Float32Array(PATCH_BYTES);
    if (!probe.sample(region.point.x * probe.w, region.point.y * probe.h, region.width * probe.w, region.height * probe.h, raw)) return { ...region, patch: null };
    const bytes = Uint8Array.from(raw), copy = Float32Array.from(raw);
    return { ...region, patch: normalize(copy) >= MIN_NORM ? bytes : null };
  }

  /** Locks on a tap or box in this device's own frame. Plain regions are widened a little before giving up. */
  lock(video: HTMLVideoElement, p: Point, size?: { width: number; height: number }) {
    return this.start(video, p, size);
  }
  /** Locks using a template captured on the other device. The item may have moved since, so the search is wide. */
  lockFromTemplate(video: HTMLVideoElement, p: Point, size: { width: number; height: number } | undefined, patch: Uint8Array | null) {
    return this.start(video, p, size, patch);
  }
  private start(video: HTMLVideoElement, p: Point, size?: { width: number; height: number }, patch?: Uint8Array | null) {
    this.stop();
    if (!this.frame(video)) return false;
    const w = this.w, h = this.h;
    let region = PatchTracker.region(w, h, p, size);
    const template = new Float32Array(PATCH_BYTES);
    if (patch && patch.length === PATCH_BYTES) {
      const sent = Float32Array.from(patch);
      if (normalize(sent) >= MIN_NORM) {
        const pw = region.width * w, ph = region.height * h, radius = Math.round(Math.max(w, h) * .2);
        let best = this.search(sent, region.point.x * w, region.point.y * h, radius, 3, pw, ph);
        best = this.refine(sent, best, 2, [1], pw, ph);
        if (best.score < MIN_SCORE - .05) return false;
        region = PatchTracker.region(w, h, { x: best.x / w, y: best.y / h }, region);
        // Adopt this camera's own pixels, which match its later frames better than the guide's compressed copy.
        if (this.sample(region.point.x * w, region.point.y * h, region.width * w, region.height * h, template) && normalize(template) >= MIN_NORM) return this.begin(region, template);
        return this.begin(region, sent);
      }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      if (this.sample(region.point.x * w, region.point.y * h, region.width * w, region.height * h, template) && normalize(template) >= MIN_NORM) return this.begin(region, template);
      if (region.width >= .5 || region.height >= .5) break;
      region = PatchTracker.region(w, h, region.point, { width: region.width * 1.5, height: region.height * 1.5 });
    }
    return false;
  }
  private begin(region: Region, template: Float32Array) {
    this.template = template; this.point = region.point;
    this.width = this.baseWidth = region.width; this.height = this.baseHeight = region.height;
    this.vx = this.vy = 0; this.missSince = 0; this.lastScore = 1;
    return true;
  }

  /** Follows the item in the current video frame. Returns its new position, or null when it was not found this time. */
  update(video: HTMLVideoElement, now = Date.now()): Point | null {
    const template = this.template;
    if (!template) return null;
    if (!this.frame(video)) return this.miss(now);
    const w = this.w, h = this.h, pw = this.width * w, ph = this.height * h, px = this.point.x * w, py = this.point.y * h;
    const searching = this.missSince > 0;
    let best: Match;
    if (searching) {
      best = this.search(template, px, py, Math.round(Math.max(w, h) * .2), 4, pw, ph);
      best = this.refine(template, best, 3, [1], pw, ph);
    } else {
      const radius = Math.round(12 + Math.min(16, Math.hypot(this.vx, this.vy) * 1.5));
      best = this.search(template, px + this.vx, py + this.vy, radius, 2, pw, ph);
      best = this.refine(template, best, 1, [1, .93, 1.07], pw, ph);
    }
    this.lastScore = best.score;
    if (best.score < (searching ? REACQUIRE_SCORE : MIN_SCORE)) return this.miss(now);
    this.vx = searching ? 0 : this.vx * .6 + (best.x - px) * .4;
    this.vy = searching ? 0 : this.vy * .6 + (best.y - py) * .4;
    this.point = { x: best.x / w, y: best.y / h };
    this.width = clamp(this.width * best.s, this.baseWidth * .5, this.baseWidth * 2);
    this.height = clamp(this.height * best.s, this.baseHeight * .5, this.baseHeight * 2);
    if (best.score >= UPDATE_SCORE && best.s === 1) this.adapt(template, best, pw, ph);
    this.missSince = 0;
    return { ...this.point };
  }
  /** Slowly blends the newest confident look into the template so gradual lighting or angle changes do not lose the item. */
  private adapt(template: Float32Array, best: Match, pw: number, ph: number) {
    const candidate = this.candidate;
    if (!this.sample(best.x, best.y, pw, ph, candidate) || normalize(candidate) < MIN_NORM) return;
    let sum = 0;
    for (let i = 0; i < PATCH_BYTES; i++) { template[i] = template[i] * .92 + candidate[i] * .08; sum += template[i] * template[i]; }
    if (sum > 0) scale(template, Math.sqrt(sum));
  }
  private miss(now: number) {
    if (!this.template) return null;
    if (!this.missSince) this.missSince = now;
    this.vx *= .5; this.vy *= .5;
    if (now - this.missSince >= LOST_AFTER_MS) this.stop();
    return null;
  }
  get region() { return { width: this.width, height: this.height }; }
  /** The last known position, valid while `active`. */
  get position() { return { ...this.point }; }
  get active() { return !!this.template; }
  /** True while the item is briefly out of sight and the tracker is still looking for it. */
  get searching() { return !!this.template && this.missSince > 0; }
  get confidence() { return this.lastScore; }
  stop() { this.template = null; this.missSince = 0; this.vx = this.vy = 0; this.lastScore = 0; }
}
