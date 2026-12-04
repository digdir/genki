import { describe, expect, it } from 'vitest';
import { christmasShown } from './season.js';

const day = (month: number, date: number, year = 2026) => new Date(year, month - 1, date, 12);

describe('Christmas decorations', () => {
  it('are off unless the service turns them on', () => {
    expect(christmasShown(undefined, day(12, 20))).toBe(false);
    expect(christmasShown(null, day(12, 20))).toBe(false);
    expect(christmasShown({ christmas: false }, day(12, 20))).toBe(false);
    expect(christmasShown({ christmas: true }, day(12, 20))).toBe(true);
  });

  it('show only from 1 December to 6 January', () => {
    const on = { christmas: true };
    expect(christmasShown(on, day(11, 30))).toBe(false);
    expect(christmasShown(on, day(12, 1))).toBe(true);
    expect(christmasShown(on, day(1, 6, 2027))).toBe(true);
    expect(christmasShown(on, day(1, 7, 2027))).toBe(false);
  });

  it('switch themselves off after the end date the owner gave', () => {
    const on = { christmas: true, until: '2026-12-26' };
    expect(christmasShown(on, day(12, 26))).toBe(true);
    expect(christmasShown(on, day(12, 27))).toBe(false);
  });
});
