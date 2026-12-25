import { describe, expect, it } from 'vitest';
import { fitWords } from '../src/describe.js';

describe('fitWords', () => {
  it('leaves short text alone', () => {
    expect(fitWords('Short sentence here.', 40)).toBe('Short sentence here.');
  });
  it('trims long text at a clause boundary and ends with a full stop', () => {
    const t = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ') + ', ' + Array.from({ length: 40 }, (_, i) => `tail${i}`).join(' ') + '.';
    const out = fitWords(t, 45);
    expect(out.split(/\s+/).length).toBeLessThanOrEqual(45);
    expect(out.endsWith('.')).toBe(true);
    expect(out).not.toMatch(/tail/);
  });
  it('never ends on a dangling conjunction', () => {
    const t = Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ') + ' and ' + 'x '.repeat(30) + '.';
    expect(fitWords(t, 21)).not.toMatch(/ and\.?$/);
  });
});
