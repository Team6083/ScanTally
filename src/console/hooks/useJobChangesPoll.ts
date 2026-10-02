import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { getJobChanges } from '../api/jobs';

const POLL_INTERVAL_MS = 4000;

/**
 * Spec: "Live views poll for changes every 4s while the tab is visible, using a cursor so only
 * new events are fetched." We don't care *what* changed, only that something did — on a non-empty
 * page we invalidate this job's queries so whichever tab/screen is open refetches.
 */
export function useJobChangesPoll(jobId: string, enabled: boolean): void {
  const qc = useQueryClient();
  const cursorRef = useRef(0);
  const primedRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    cursorRef.current = 0;
    primedRef.current = false;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function tick(): Promise<void> {
      if (document.visibilityState === 'visible') {
        try {
          const { changes, nextCursor } = await getJobChanges(jobId, cursorRef.current);
          cursorRef.current = nextCursor;
          if (changes.length > 0 && primedRef.current) {
            await qc.invalidateQueries({ queryKey: ['job', jobId] });
          }
          primedRef.current = true;
        } catch {
          // Transient network error; the next tick retries.
        }
      }
      if (!cancelled) timer = setTimeout(() => void tick(), POLL_INTERVAL_MS);
    }

    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [jobId, enabled, qc]);
}
