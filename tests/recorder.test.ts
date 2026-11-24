import { describe, expect, it } from 'vitest';
import { RECORD_TYPES, formatElapsed, pickRecordType, recordExtension } from '../src/app/recorder';

describe('record mode helpers', () => {
  it('prefers MP4, then falls back through WebM', () => {
    expect(pickRecordType(() => true)).toBe(RECORD_TYPES[0]);
    expect(recordExtension(pickRecordType(() => true)!)).toBe('mp4');
    const webmOnly = pickRecordType(t => t.startsWith('video/webm'))!;
    expect(webmOnly).toContain('webm');
    expect(recordExtension(webmOnly)).toBe('webm');
    expect(pickRecordType(() => false)).toBeNull();
  });

  it('formats elapsed time as m:ss', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(9_900)).toBe('0:09');
    expect(formatElapsed(75_000)).toBe('1:15');
    expect(formatElapsed(-5)).toBe('0:00');
  });
});
