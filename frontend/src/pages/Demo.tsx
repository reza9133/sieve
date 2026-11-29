import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { SAMPLE_LINKS, setSampleMode } from '@/chain/sample';
import { PageHeader, Section } from '@/components/layout/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Notice } from '@/components/ui/Notice';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { chapterAt, chaptersFileSchema, formatClock, type Chapter } from '@/lib/demoChapters';

const VIDEO_SRC = '/demo/sieve-demo.mp4';

function useChapters(): { chapters: Chapter[]; duration: number | null; failed: boolean } {
  const [state, setState] = useState<{ chapters: Chapter[]; duration: number | null; failed: boolean }>({ chapters: [], duration: null, failed: false });
  useEffect(() => {
    let cancelled = false;
    fetch('/demo/chapters.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((json) => {
        const parsed = chaptersFileSchema.parse(json);
        if (!cancelled) setState({ chapters: parsed.chapters, duration: parsed.duration, failed: false });
      })
      .catch(() => !cancelled && setState({ chapters: [], duration: null, failed: true }));
    return () => {
      cancelled = true;
    };
  }, []);
  return state;
}

function tryItLinks() {
  const find = (id: string) => SAMPLE_LINKS.find((l) => l.id === id);
  return [
    { to: '/explore', title: 'The tender index', body: 'Five sample tenders, newest first, with filters.' },
    find('pool-roof-2026') && { to: `/tender/${find('pool-roof-2026')!.funder}/pool-roof-2026`, title: 'A finalized tender', body: 'Six bids, a winner, a flagged injection attempt, forfeited bonds.' },
    find('canteen-supplies') && { to: `/tender/${find('canteen-supplies')!.funder}/canteen-supplies`, title: 'A worrying track record', body: 'Three of four sealed bids never revealed. See what the contract counted.' },
    find('bridge-paint-q4') && { to: `/tender/${find('bridge-paint-q4')!.funder}/bridge-paint-q4`, title: 'A tender still taking bids', body: 'Prices are sealed. One bid was amended before the deadline.' },
  ].filter(Boolean) as Array<{ to: string; title: string; body: string }>;
}

export default function Demo() {
  useDocumentTitle('Demo');
  const video = useRef<HTMLVideoElement>(null);
  const { chapters, duration, failed } = useChapters();
  const [time, setTime] = useState(0);
  const [missing, setMissing] = useState(false);
  const current = chapters.length ? chapterAt(chapters, time) : 0;

  const seek = (chapter: Chapter) => {
    const el = video.current;
    if (!el) return;
    el.currentTime = chapter.start;
    void el.play().catch(() => undefined);
  };

  return (
    <>
      <PageHeader
        title="See Sieve in action"
        lead="A walk through the whole product: browse the on-chain tender index, read a finalized tender, check a funder’s track record, amend a sealed bid and compute a prompt fence. Everything on screen runs on sample data, so nothing touches the chain."
      />
      <Section>
        <div className="grid gap-6 lg:grid-cols-[1.7fr_1fr]">
          <div className="space-y-3">
            <div className="surface overflow-hidden p-0">
              {missing ? (
                <div className="p-6">
                  <Notice kind="warning" title="The demo video is not part of this build">
                    Record it with <code>npm run demo:record</code> in <code>frontend/</code> (see the README), then rebuild. You can still try every screen yourself with the sample data below.
                  </Notice>
                </div>
              ) : (
                <video
                  ref={video}
                  className="aspect-video w-full bg-black"
                  controls
                  preload="metadata"
                  playsInline
                  poster="/demo/sieve-demo-poster.jpg"
                  onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
                  onError={() => setMissing(true)}
                  aria-label="Sieve product demo"
                >
                  <source src={VIDEO_SRC} type="video/mp4" />
                  <track kind="captions" src="/demo/sieve-demo.vtt" srcLang="en" label="English" default />
                  Your browser cannot play this video. <a href={VIDEO_SRC}>Download it</a>.
                </video>
              )}
            </div>
            {duration !== null && !missing && <p className="text-sm text-muted">{formatClock(duration)} long, captioned, no sound. Recorded from this site running on sample data.</p>}
          </div>

          <div className="space-y-6">
            <div className="surface p-4">
              <h2 className="text-lg font-semibold">Chapters</h2>
              {failed || chapters.length === 0 ? (
                <p className="mt-2 text-sm text-muted">Chapter markers load with the video.</p>
              ) : (
                <ol className="mt-3 space-y-1" aria-label="Demo chapters">
                  {chapters.map((c, i) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => seek(c)}
                        aria-current={i === current ? 'true' : undefined}
                        className={`flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors ${i === current ? 'bg-accent/10 text-text' : 'text-muted hover:bg-surface-2 hover:text-text'}`}
                      >
                        <span className="mono w-10 flex-none text-xs leading-5">{formatClock(c.start)}</span>
                        <span>{c.title}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </div>
      </Section>

      <Section title="Try it yourself">
        <p className="mb-5 max-w-[68ch] text-muted">
          Switch on the sample data and click around. It is read-only and clearly marked on every page. When you are done, one click takes you back to the real contract.
        </p>
        <ul className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {tryItLinks().map((item) => (
            <li key={item.to} className="surface flex flex-col p-5 transition-shadow hover:shadow-lift">
              <h3 className="text-lg font-semibold">{item.title}</h3>
              <p className="mt-2 flex-1 text-sm leading-6 text-muted">{item.body}</p>
              <Link
                to={item.to}
                className="mt-4 text-sm text-accent underline underline-offset-4"
                onClick={() => setSampleMode(true)}
              >
                Open with sample data
              </Link>
            </li>
          ))}
        </ul>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Badge tone="warning">Sample data is local to this tab</Badge>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSampleMode(false);
              window.location.assign('/demo');
            }}
          >
            Switch sample data off
          </Button>
        </div>
      </Section>

      {chapters.length > 0 && (
        <Section title="Transcript">
          <details className="surface p-5">
            <summary className="cursor-pointer font-medium">Read what the video shows</summary>
            <ol className="mt-4 space-y-3 text-sm leading-6">
              {chapters.map((c) => (
                <li key={c.id}>
                  <span className="mono mr-2 text-xs text-muted">{formatClock(c.start)}</span>
                  <strong>{c.title}.</strong> <span className="text-muted">{c.caption}</span>
                </li>
              ))}
            </ol>
          </details>
        </Section>
      )}
    </>
  );
}
