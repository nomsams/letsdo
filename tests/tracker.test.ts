import test from 'node:test';
import assert from 'node:assert/strict';
import { PatchTracker } from '../src/tracker.ts';

type Frame = HTMLVideoElement & { frame: Uint8ClampedArray };
// A 36x36 item with smooth texture, like a real surface, on a plain background in a 160x120 picture.
function frame(cx: number, cy: number, brightness = 0, blank = false) {
 const pixels = new Uint8ClampedArray(160 * 120 * 4);
 for (let y = 0; y < 120; y++) for (let x = 0; x < 160; x++) {
  const i = (y * 160 + x) * 4, dx = x - cx + 18, dy = y - cy + 18;
  const value = !blank && dx >= 0 && dy >= 0 && dx < 36 && dy < 36 ? 128 + 55 * Math.sin(dx * .31 + dy * .12) + 45 * Math.cos(dy * .27 - dx * .09) + 20 * Math.sin(dx * dy * .01) : 45;
  pixels[i] = pixels[i + 1] = pixels[i + 2] = value + brightness; pixels[i + 3] = 255;
 }
 return pixels;
}
function video(pixels: Uint8ClampedArray) { return { videoWidth: 160, videoHeight: 120, readyState: 2, frame: pixels } as unknown as Frame; }
function withCanvas(run: () => void) {
 const previous = Object.getOwnPropertyDescriptor(globalThis, 'document'); let pixels: Uint8ClampedArray = new Uint8ClampedArray();
 const ctx = { drawImage(source: Frame) { pixels = source.frame; }, getImageData() { return { data: pixels }; } };
 Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ width: 160, height: 120, getContext: () => ctx }) } });
 try { run(); } finally { if (previous) Object.defineProperty(globalThis, 'document', previous); else Reflect.deleteProperty(globalThis, 'document'); }
}
const near = (actual: { x: number; y: number } | null, x: number, y: number, tolerance = .02) => { assert.ok(actual); assert.ok(Math.abs(actual.x - x / 160) < tolerance, `x ${actual.x * 160} vs ${x}`); assert.ok(Math.abs(actual.y - y / 120) < tolerance, `y ${actual.y * 120} vs ${y}`); };

test('selected item follows translation and illumination changes, then releases after it stays out of sight', () => withCanvas(() => {
 const tracker = new PatchTracker(), source = video(frame(70, 60));
 assert.equal(tracker.lock(source, { x: 70 / 160, y: .5 }), true);
 source.frame = frame(78, 66, 12); near(tracker.update(source, 0), 78, 66);
 source.frame = frame(78, 66, 0, true);
 assert.equal(tracker.update(source, 100), null); assert.equal(tracker.active, true); assert.equal(tracker.searching, true);
 assert.equal(tracker.update(source, 700), null); assert.equal(tracker.active, true);
 assert.equal(tracker.update(source, 1400), null); assert.equal(tracker.active, false);
 assert.equal(tracker.lock(source, { x: .5, y: .5 }), false);
}));

test('a steadily moving item is followed frame after frame', () => withCanvas(() => {
 const tracker = new PatchTracker(), source = video(frame(40, 60));
 assert.equal(tracker.lock(source, { x: 40 / 160, y: .5 }), true);
 for (let step = 1; step <= 14; step++) { const x = 40 + step * 7, y = 60 + step; source.frame = frame(x, y); near(tracker.update(source, step * 33), x, y, .015); }
 assert.equal(tracker.searching, false);
}));

test('a brief occlusion keeps the lock and the item is found again, even some distance away', () => withCanvas(() => {
 const tracker = new PatchTracker(), source = video(frame(60, 60));
 assert.equal(tracker.lock(source, { x: 60 / 160, y: .5 }), true);
 source.frame = frame(60, 60, 0, true);
 for (let i = 1; i <= 3; i++) assert.equal(tracker.update(source, i * 100), null);
 assert.equal(tracker.active, true);
 source.frame = frame(84, 70); near(tracker.update(source, 450), 84, 70);
 assert.equal(tracker.searching, false);
}));

test('the guide captures a small template and the camera device locks on even after the item has moved', () => withCanvas(() => {
 const shot = PatchTracker.capture(video(frame(70, 60)), { x: 70 / 160, y: .5 });
 assert.ok(shot); assert.ok(shot.patch); assert.equal(shot.patch.byteLength, 256);
 const phone = video(frame(86, 66, 12)), tracker = new PatchTracker();
 assert.equal(tracker.lockFromTemplate(phone, shot.point, { width: shot.width, height: shot.height }, shot.patch), true);
 near(tracker.position, 86, 66);
 phone.frame = frame(90, 66, 12); near(tracker.update(phone, 0), 90, 66);
 // The item is not in view at all: the camera device reports failure instead of locking on the background.
 assert.equal(new PatchTracker().lockFromTemplate(video(frame(86, 66, 0, true)), shot.point, { width: shot.width, height: shot.height }, shot.patch), false);
}));

test('a plain region sends no template, and the camera device widens it to find texture or gives up', () => withCanvas(() => {
 const plain = PatchTracker.capture(video(frame(70, 60, 0, true)), { x: .5, y: .5 });
 assert.ok(plain); assert.equal(plain.patch, null);
 // Tapping just beside the item: the first region is flat, the widened one reaches the item.
 const tracker = new PatchTracker();
 assert.equal(tracker.lock(video(frame(70, 60)), { x: 70 / 160, y: 38 / 120 }, { width: 12 / 160, height: 12 / 120 }), true);
 assert.ok(tracker.region.width > 12 / 160);
 assert.equal(new PatchTracker().lock(video(frame(70, 60, 0, true)), { x: .5, y: .5 }), false);
}));

test('unsupported canvas capture leaves object selection inactive without crashing the call', () => {
 const previous = Object.getOwnPropertyDescriptor(globalThis, 'document'); Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => null }) } });
 try { const source = { videoWidth: 100, videoHeight: 100, readyState: 2 } as HTMLVideoElement; assert.equal(new PatchTracker().lock(source, { x: .5, y: .5 }), false); assert.equal(PatchTracker.capture(source, { x: .5, y: .5 }), null); }
 finally { if (previous) Object.defineProperty(globalThis, 'document', previous); else Reflect.deleteProperty(globalThis, 'document'); }
});
