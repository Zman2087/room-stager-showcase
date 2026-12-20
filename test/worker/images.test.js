import { describe, it, expect } from 'vitest';
import { checkImage, jpegSize, pngSize, webpSize } from '../../worker/images.js';
import { sydneyStart } from '../../worker/limits.js';
import { stageBody } from '../../worker/gemini.js';
import { jpeg, png } from './helpers.js';

const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

describe('image headers', () => {
  it('reads JPEG and PNG sizes', () => {
    expect(jpegSize(bytes(jpeg(2000, 1333)))).toEqual({ width: 2000, height: 1333 });
    expect(pngSize(bytes(png(640, 480)))).toEqual({ width: 640, height: 480 });
  });

  it('reads WebP VP8X sizes', () => {
    const b = new Uint8Array(40);
    b.set(
      [...'RIFF'].map((c) => c.charCodeAt(0)),
      0,
    );
    b.set(
      [...'WEBP'].map((c) => c.charCodeAt(0)),
      8,
    );
    b.set(
      [...'VP8X'].map((c) => c.charCodeAt(0)),
      12,
    );
    b.set([0xcf, 0x07, 0x00], 24); // 1999 + 1
    b.set([0x9b, 0x05, 0x00], 27); // 1435 + 1
    expect(webpSize(b)).toEqual({ width: 2000, height: 1436 });
  });

  it('rejects non-images, wrong types, oversize and JSON breakouts', () => {
    expect(checkImage(jpeg(2000, 1500), 'image/jpeg')).toEqual({ width: 2000, height: 1500 });
    expect(checkImage(jpeg(2601, 100), 'image/jpeg').error).toMatch(/resized/);
    expect(checkImage(png(10, 10), 'image/jpeg').error).toBeTruthy();
    expect(checkImage(jpeg(10, 10), 'image/gif').error).toBeTruthy();
    expect(checkImage(jpeg(10, 10) + '"', 'image/jpeg').error).toBeTruthy();
    expect(checkImage(jpeg(10, 10) + '\\', 'image/jpeg').error).toBeTruthy();
    expect(
      checkImage('not base64 at all !!!!!!!!!!!!!!!!!!!!!!!!!!', 'image/jpeg').error,
    ).toBeTruthy();
    expect(checkImage('A'.repeat(4_300_000), 'image/jpeg').error).toMatch(/too big/);
  });

  it('builds valid upstream JSON by concatenation', () => {
    const body = stageBody('a "quoted" prompt\n', { image: jpeg(10, 10), mime: 'image/jpeg' }, [
      { image: png(5, 5), mime: 'image/png' },
    ]);
    const j = JSON.parse(body);
    expect(j.contents[0].parts[0].text).toBe('a "quoted" prompt\n');
    expect(j.contents[0].parts).toHaveLength(3);
    expect(() => stageBody('p', { image: 'x', mime: 'image/jpeg","evil":"' })).toThrow();
  });

  it('sends the aspect ratio only when it is a supported one', () => {
    const img = { image: jpeg(10, 10), mime: 'image/jpeg' };
    expect(JSON.parse(stageBody('p', img, [], '4:3')).generationConfig.imageConfig).toEqual({
      imageSize: '2K',
      aspectRatio: '4:3',
    });
    expect(JSON.parse(stageBody('p', img)).generationConfig.imageConfig).toEqual({
      imageSize: '2K',
    });
    expect(() => stageBody('p', img, [], '4:3","x":"')).toThrow();
  });
});

describe('Sydney periods', () => {
  it('starts the month at Sydney midnight on the 1st', () => {
    // 2026-12-15 12:00 UTC -> month starts 2026-12-01 00:00 AEDT = 2026-11-30 13:00 UTC
    expect(new Date(sydneyStart('month', Date.UTC(2026, 11, 15, 12))).toISOString()).toBe(
      '2026-11-30T13:00:00.000Z',
    );
    // 2026-07-10 05:00 UTC (AEST, +10) -> day starts 2026-07-10 00:00 AEST = 2026-07-09 14:00 UTC
    expect(new Date(sydneyStart('day', Date.UTC(2026, 6, 10, 5))).toISOString()).toBe(
      '2026-07-09T14:00:00.000Z',
    );
  });
});
