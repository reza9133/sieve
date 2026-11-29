import { describe, expect, it } from 'vitest';
import { CONTRACT_VERSION, MILESTONE_FEATURES_VERSION, isSupportedContractVersion } from '@/lib/constants';

describe('contract version gate', () => {
  it('targets the GenVM v0.4 release and keeps the milestone feature version separate', () => {
    expect(CONTRACT_VERSION).toBe('0.4.0');
    expect(MILESTONE_FEATURES_VERSION).toBe('0.2.0');
  });
  it('accepts every 0.4.x contract and rejects older families', () => {
    expect(isSupportedContractVersion('0.4.0')).toBe(true);
    expect(isSupportedContractVersion('0.4.7')).toBe(true);
    expect(isSupportedContractVersion('0.2.0')).toBe(false);
    expect(isSupportedContractVersion('0.1.0')).toBe(false);
    expect(isSupportedContractVersion('1.4.0')).toBe(false);
  });
});
