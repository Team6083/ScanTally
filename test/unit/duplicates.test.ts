import { describe, expect, it } from 'vitest';
import { findAlreadyScanned, type DuplicateCheckEvent } from '../../src/domain/duplicates';

function ev(partial: Partial<DuplicateCheckEvent> & Pick<DuplicateCheckEvent, 'id'>): DuplicateCheckEvent {
  return { kind: 'scan', key: 'K', late: false, lateDecision: null, voidsEventId: null, ...partial };
}

describe('findAlreadyScanned', () => {
  it('flags the later scan of a key, not the first', () => {
    expect([...findAlreadyScanned([ev({ id: 'a' }), ev({ id: 'b' }), ev({ id: 'c' })])]).toEqual(['b', 'c']);
  });

  it('does not flag different keys', () => {
    expect(findAlreadyScanned([ev({ id: 'a', key: 'X' }), ev({ id: 'b', key: 'Y' })]).size).toBe(0);
  });

  it('ignores voided scans, so a re-scan after an undo is not flagged', () => {
    const events = [ev({ id: 'a' }), ev({ id: 'v', kind: 'void', voidsEventId: 'a' }), ev({ id: 'b' })];
    expect(findAlreadyScanned(events).size).toBe(0);
  });

  it('does not flag an Edit qty replacement (target voided in the same group, void may come first or last)', () => {
    const voidFirst = [ev({ id: 'a' }), ev({ id: 'v', kind: 'void', voidsEventId: 'a' }), ev({ id: 'r' })];
    const scanFirst = [ev({ id: 'a' }), ev({ id: 'r' }), ev({ id: 'v', kind: 'void', voidsEventId: 'a' })];
    expect(findAlreadyScanned(voidFirst).size).toBe(0);
    expect(findAlreadyScanned(scanFirst).size).toBe(0);
  });

  it('does not count late scans that are undecided or rejected, but counts accepted ones', () => {
    expect(findAlreadyScanned([ev({ id: 'a', late: true }), ev({ id: 'b' })]).size).toBe(0);
    expect(findAlreadyScanned([ev({ id: 'a', late: true, lateDecision: 'rejected' }), ev({ id: 'b' })]).size).toBe(0);
    expect([...findAlreadyScanned([ev({ id: 'a', late: true, lateDecision: 'accepted' }), ev({ id: 'b' })])]).toEqual(['b']);
  });

  it('ignores a void that itself does not count', () => {
    const events = [ev({ id: 'a' }), ev({ id: 'v', kind: 'void', voidsEventId: 'a', late: true }), ev({ id: 'b' })];
    expect([...findAlreadyScanned(events)]).toEqual(['b']);
  });

  it('uses array order for scans of one request', () => {
    expect([...findAlreadyScanned([ev({ id: 'second-in-uuid' }), ev({ id: 'first-in-uuid' })])]).toEqual(['first-in-uuid']);
  });

  it('never flags voids or corrections', () => {
    expect(findAlreadyScanned([ev({ id: 'a' }), ev({ id: 'c', kind: 'correction' })]).size).toBe(0);
  });
});
