import { describe, expect, it } from 'vitest';
import {
  checkStatusTransition,
  isLateArrival,
  lateDecisionRequiredRole,
  type JobStatus,
} from '../../src/domain/lifecycle';

describe('checkStatusTransition', () => {
  const cases: Array<[Parameters<typeof checkStatusTransition>[0], JobStatus, boolean]> = [
    ['pause', 'open', true],
    ['pause', 'paused', false],
    ['pause', 'closed', false],
    ['resume', 'paused', true],
    ['resume', 'open', false],
    ['resume', 'closed', false],
    ['close', 'open', true],
    ['close', 'paused', true],
    ['close', 'closed', false],
    ['regenerateToken', 'open', true],
    ['regenerateToken', 'paused', true],
    ['regenerateToken', 'closed', false],
    ['correctionOrVoid', 'closed', true],
    ['correctionOrVoid', 'open', false],
    ['correctionOrVoid', 'paused', false],
    ['refreeze', 'closed', true],
    ['refreeze', 'open', false],
  ];

  it.each(cases)('%s from %s -> ok=%s', (action, status, expected) => {
    expect(checkStatusTransition(action, status).ok).toBe(expected);
  });

  it('returns invalid_transition code on failure', () => {
    const result = checkStatusTransition('pause', 'closed');
    expect(result).toEqual({ ok: false, code: 'invalid_transition' });
  });
});

describe('lateDecisionRequiredRole', () => {
  it('requires only member while open or paused', () => {
    expect(lateDecisionRequiredRole('open')).toBe('member');
    expect(lateDecisionRequiredRole('paused')).toBe('member');
  });
  it('requires admin once closed', () => {
    expect(lateDecisionRequiredRole('closed')).toBe('admin');
  });
});

describe('isLateArrival', () => {
  it('is false only while open', () => {
    expect(isLateArrival('open')).toBe(false);
    expect(isLateArrival('paused')).toBe(true);
    expect(isLateArrival('closed')).toBe(true);
  });
});
