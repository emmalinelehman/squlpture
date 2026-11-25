import { describe, expect, it } from 'vitest';
import { formatReport, PerfLog, summarize, trackingRates, type PerfEnv } from '../src/app/perfStats';

const ENV: PerfEnv = {
  date: '2026-11-25 12:00', pixelRatio: 1, devicePixelRatio: 2, canvas: '1440x900', fpsCap: 60,
  governor: 'level 1 of 2', safeGraphics: false, fullGraphics: false, material: 'resin (simple)', camera: 'live',
  video: '1280x720', delegate: 'GPU', detectSize: '640 px', gpu: 'Intel Iris Plus', gpuTimer: '', longTasks: true,
  geometries: 120, textures: 4, browser: 'test',
};

describe('summarize', () => {
  it('is all zero for no samples', () => {
    expect(summarize([])).toEqual({ n: 0, avg: 0, p95: 0, max: 0 });
  });
  it('gives the average, nearest-rank p95 and max, whatever the order', () => {
    const xs = Array.from({ length: 100 }, (_, i) => 100 - i); // 100..1
    expect(summarize(xs)).toEqual({ n: 100, avg: 50.5, p95: 95, max: 100 });
    expect(summarize([7]).p95).toBe(7);
  });
});

describe('trackingRates', () => {
  it('splits the rate by how many hands the previous detection found', () => {
    const d = [];
    // 2 s with no hands at 5 Hz, then 2 s with two hands at 25 Hz
    for (let t = 0; t < 2000; t += 200) d.push({ t, ms: 40, copyMs: 1, hands: 0 });
    for (let t = 2000; t <= 4000; t += 40) d.push({ t, ms: 30, copyMs: 1, hands: 2 });
    const r = trackingRates(d);
    expect(r.map(x => x.hands)).toEqual([0, 2]);
    expect(r[0].hz).toBeCloseTo(5, 5);
    expect(r[1].hz).toBeCloseTo(25, 5);
    expect(r[0].detect.avg).toBe(40);
  });
  it('leaves out gaps over a second', () => {
    const r = trackingRates([{ t: 0, ms: 1, copyMs: 0, hands: 1 }, { t: 5000, ms: 1, copyMs: 0, hands: 1 }]);
    expect(r[0].hz).toBe(0);
  });
});

describe('PerfLog and formatReport', () => {
  it('sums a phase within a frame and records it once per frame it ran in', () => {
    const log = new PerfLog(0);
    log.add('remesh', 2);
    log.add('remesh', 3);
    expect(log.frameSum('remesh')).toBe(5);
    log.endFrame({ interval: 16, work: 9, hands: 2, acting: true, calls: 150, triangles: 90_000 });
    log.endFrame({ interval: 17, work: 4, hands: 0, acting: false, calls: 140, triangles: 80_000 });
    expect(log.phases.get('remesh')).toEqual([5]);
    expect(log.frameSum('remesh')).toBe(0);
  });

  it('writes every section of the report', () => {
    const log = new PerfLog(0);
    log.add('sculpt', 1.5);
    log.endFrame({ interval: 33, work: 20, hands: 2, acting: true, calls: 180, triangles: 250_000 });
    log.detects.push({ t: 0, ms: 36, copyMs: 1, hands: 2, latencyMs: 40 }, { t: 40, ms: 34, copyMs: 1, hands: 2, latencyMs: 38 });
    log.longTasks.push(60, 40);
    log.gpuMs.push(8);
    log.endMs = 10_000;
    const text = formatReport(log, ENV);
    for (const s of ['tracking: detect', 'tracking: frame to landmarks', 'sculpt', 'whole frame: work', 'whole frame: interval', 'tracking rate: 2 hands',
      'draw calls: avg 180', 'long tasks: 2', 'over 50 ms: 1', 'GPU frame time', 'pixel ratio 1', 'delegate GPU', 'Intel Iris Plus']) {
      expect(text).toContain(s);
    }
    expect(text).toContain('sculpting 100%');
    expect(text).not.toContain('remesh'); // a phase that never ran is left out
  });

  it('says when the browser has no GPU timer or long-task reports', () => {
    const text = formatReport(new PerfLog(0), { ...ENV, gpuTimer: 'not exposed by this browser', longTasks: false });
    expect(text).toContain('GPU frame time: not exposed by this browser');
    expect(text).toContain('long tasks: not reported by this browser');
  });
});
