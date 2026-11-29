import { describe, expect, it } from 'vitest';
import { computeFenceTag, fenceLines } from '@/lib/fence';

// Vectors produced by scripts/sieve_tools.py `fence_tag`, which the Direct Mode suite pins to the
// contract's `_fence_tag`. If these change, the contract and the site have drifted apart.
const REQ = `0x${'11'.repeat(32)}`;
const PROP = `0x${'22'.repeat(32)}`;

describe('computeFenceTag', () => {
  it('matches the contract-side reference vectors', async () => {
    expect(await computeFenceTag(REQ, PROP)).toBe('678d8eeda715a0a9');
    expect(await computeFenceTag('11'.repeat(32), '22'.repeat(32))).toBe('60552b52bf2c5c74');
  });
  it('is case-insensitive about the hashes, and sensitive to order and content', async () => {
    const a = await computeFenceTag(`0x${'AB'.repeat(32)}`, PROP);
    expect(a).toBe(await computeFenceTag(`0x${'ab'.repeat(32)}`, PROP));
    expect(await computeFenceTag(PROP, REQ)).not.toBe(await computeFenceTag(REQ, PROP));
    expect(await computeFenceTag(REQ, `0x${'23'.repeat(32)}`)).not.toBe(await computeFenceTag(REQ, PROP));
  });
  it('always yields 16 lowercase hex characters', async () => {
    expect(await computeFenceTag(REQ, PROP)).toMatch(/^[0-9a-f]{16}$/);
  });
  it('builds the delimiter lines the prompt uses', () => {
    expect(fenceLines('abc')).toEqual({ begin: 'BEGIN_UNTRUSTED_PROPOSAL#abc', end: 'END_UNTRUSTED_PROPOSAL#abc' });
  });
});
