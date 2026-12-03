import { describe, expect, it } from 'vitest';
import { flowSearchesFiles } from './uploads.js';

describe('which step flows search a conversation file (#1170)', () => {
  it('a step flow searches only through a retrieve or agent step, also one inside a repeat', () => {
    expect(flowSearchesFiles([{ id: 'sok', block: 'retrieve@1' }])).toBe(true);
    expect(flowSearchesFiles([{ id: 'agent', block: 'agent' }])).toBe(true);
    expect(
      flowSearchesFiles([
        { id: 'les', block: 'read-document@1' },
        {
          id: 'runde',
          repeat: { until: 'x', max: 2, steps: [{ id: 'sok', block: 'retrieve@1' }] },
        },
      ]),
    ).toBe(true);
    expect(flowSearchesFiles([{ id: 'svar', block: 'model@1' }])).toBe(false);
    expect(flowSearchesFiles(undefined)).toBe(false);
  });
});
