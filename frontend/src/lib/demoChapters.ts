import { z } from 'zod';

/** One chapter of the recorded demo. `public/demo/chapters.json` is written by scripts/record-demo.mjs. */
export const chapterSchema = z.object({
  id: z.string().min(1),
  start: z.number().nonnegative(),
  title: z.string().min(1),
  caption: z.string().min(1),
});
export type Chapter = z.infer<typeof chapterSchema>;

export const chaptersFileSchema = z.object({
  duration: z.number().positive(),
  chapters: z.array(chapterSchema).min(1),
});
export type ChaptersFile = z.infer<typeof chaptersFileSchema>;

/** Index of the chapter playing at `time` (the last chapter that has started). */
export function chapterAt(chapters: readonly Chapter[], time: number): number {
  let index = 0;
  for (let i = 0; i < chapters.length; i += 1) {
    if ((chapters[i]?.start ?? Infinity) <= time + 0.05) index = i;
  }
  return index;
}

export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
