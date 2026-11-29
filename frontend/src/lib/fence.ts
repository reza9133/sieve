import { FENCE_DOMAIN } from './constants';
import { sha256Hex } from './commitment';

/**
 * The per-screening tag that fences the two quoted documents inside the validator prompt.
 * Must equal `_fence_tag()` in contracts/sieve.py and `fence_tag()` in scripts/sieve_tools.py.
 *
 * A document cannot contain its own SHA-256, so neither the requirements nor a proposal can print
 * a delimiter that carries the real tag, however it is written.
 */
export async function computeFenceTag(requirementsHash: string, proposalHash: string): Promise<string> {
  const text = `${FENCE_DOMAIN}|${requirementsHash.toLowerCase()}|${proposalHash.toLowerCase()}`;
  return (await sha256Hex(new TextEncoder().encode(text))).slice(2, 18);
}

/** The two delimiter lines a real screening prompt contains for the proposal block. */
export function fenceLines(tag: string): { begin: string; end: string } {
  return { begin: `BEGIN_UNTRUSTED_PROPOSAL#${tag}`, end: `END_UNTRUSTED_PROPOSAL#${tag}` };
}
