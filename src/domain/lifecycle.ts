/**
 * Job status transition rules. Pure, no I/O — see spec.md "Scan job lifecycle".
 *
 * Role requirements (member vs admin) are enforced by route middleware per the spec's API
 * table; the one status-dependent exception is late-decisions, handled by
 * lateDecisionRequiredRole() below.
 */

export type JobStatus = 'open' | 'paused' | 'closed';

export type LifecycleAction = 'pause' | 'resume' | 'close' | 'regenerateToken' | 'correctionOrVoid' | 'refreeze';

export type LifecycleCheck = { ok: true } | { ok: false; code: 'invalid_transition' };

export function checkStatusTransition(action: LifecycleAction, status: JobStatus): LifecycleCheck {
  switch (action) {
    case 'pause':
      return status === 'open' ? { ok: true } : { ok: false, code: 'invalid_transition' };
    case 'resume':
      return status === 'paused' ? { ok: true } : { ok: false, code: 'invalid_transition' };
    case 'close':
      return status === 'open' || status === 'paused' ? { ok: true } : { ok: false, code: 'invalid_transition' };
    case 'regenerateToken':
      return status === 'open' || status === 'paused' ? { ok: true } : { ok: false, code: 'invalid_transition' };
    case 'correctionOrVoid':
      return status === 'closed' ? { ok: true } : { ok: false, code: 'invalid_transition' };
    case 'refreeze':
      return status === 'closed' ? { ok: true } : { ok: false, code: 'invalid_transition' };
  }
}

/** Minimum role required to accept/reject late events; admin always also satisfies "member". */
export function lateDecisionRequiredRole(status: JobStatus): 'member' | 'admin' {
  return status === 'closed' ? 'admin' : 'member';
}

/** Whether an incoming scan/void event from a device should be flagged late. */
export function isLateArrival(status: JobStatus): boolean {
  return status !== 'open';
}
