import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chapterAt, chaptersFileSchema, formatClock } from '@/lib/demoChapters';

const DIR = join(process.cwd(), 'public', 'demo');

describe('shipped demo assets', () => {
  it('has the video, poster, captions and a valid chapter file', () => {
    for (const name of ['sieve-demo.mp4', 'sieve-demo-poster.jpg', 'sieve-demo.vtt', 'chapters.json']) {
      expect(existsSync(join(DIR, name)), name).toBe(true);
    }
    expect(statSync(join(DIR, 'sieve-demo.mp4')).size).toBeLessThan(8 * 1024 * 1024);
  });
  it('has chapters in ascending order inside the video duration, and a matching WebVTT file', () => {
    const file = chaptersFileSchema.parse(JSON.parse(readFileSync(join(DIR, 'chapters.json'), 'utf8')));
    const starts = file.chapters.map((c) => c.start);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect(starts[0]).toBeLessThan(1);
    expect(starts[starts.length - 1]!).toBeLessThan(file.duration);
    expect(new Set(file.chapters.map((c) => c.id)).size).toBe(file.chapters.length);
    const vtt = readFileSync(join(DIR, 'sieve-demo.vtt'), 'utf8');
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    for (const c of file.chapters) expect(vtt).toContain(c.caption);
  });
});

describe('chapter helpers', () => {
  const chapters = [
    { id: 'a', start: 0, title: 'A', caption: 'a' },
    { id: 'b', start: 10, title: 'B', caption: 'b' },
  ];
  it('finds the chapter that is playing', () => {
    expect(chapterAt(chapters, 0)).toBe(0);
    expect(chapterAt(chapters, 9.9)).toBe(0);
    expect(chapterAt(chapters, 10)).toBe(1);
    expect(chapterAt(chapters, 500)).toBe(1);
  });
  it('formats clock times', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(65.9)).toBe('1:05');
    expect(formatClock(-3)).toBe('0:00');
  });
});
