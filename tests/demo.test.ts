import { describe, expect, it } from 'vitest';
import { bestCarrier, detectCarriers } from '../src/carriers/detect';
import { SAMPLES, demoFetch, demoStatus, samplePackages } from '../src/demo/tracking';
import { sanitizePackage } from '../src/model/storage';
import { sanitizeStatus } from '../src/status/sanitize';

const NOW = new Date('2026-03-10T12:00:00Z');

describe('demo', () => {
  it('has sample packages the app accepts unchanged', () => {
    const packages = samplePackages(NOW);
    expect(packages.map(sanitizePackage)).toEqual(packages);
    expect(packages.map((p) => p.status?.status)).toEqual(['out_for_delivery', 'in_transit', 'in_transit', 'delivered']);
  });

  it('uses numbers the app detects as the stated carrier', () => {
    for (const s of SAMPLES) expect(bestCarrier(detectCarriers(s.number))).toBe(s.carrier);
  });

  it('shows one package that needs you', () => {
    const waiting = samplePackages(NOW).filter((p) => p.status!.needsAction.length > 0);
    expect(waiting.map((p) => [p.label, p.status!.needsAction[0]!.kind])).toEqual([['Birthday gift', 'pay_duties']]);
  });

  it('answers any number without a network, the same way each time', async () => {
    const answer = async () => {
      const res = await demoFetch(() => NOW, 0)('/track', { body: JSON.stringify({ number: 'ABC123', carrier: 'unknown' }) });
      return sanitizeStatus(await res.json());
    };
    expect(await answer()).toEqual(demoStatus('ABC123', 'unknown', NOW));
    expect(await answer()).toEqual(await answer());
  });
});
