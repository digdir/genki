import { alwaysProvidedInputs } from '@genai/definitions/flow-inputs';
import { describe, expect, it } from 'vitest';
import { refVisible } from '../screens/stepflows/model';
import { alwaysProvided, checkFlowInputs } from './flow-inputs';

describe('the inputs every step flow gets', () => {
  it('the portal and the server agree on the always-provided inputs', () => {
    expect([...alwaysProvided].sort()).toEqual([...alwaysProvidedInputs].sort());
    for (const name of alwaysProvidedInputs) {
      expect(refVisible(`input.${name}`, []), name).toBe(true);
      const flow = { spec: { steps: [{ id: 'a', params: { x: `{{input.${name}}}` } }] } };
      expect(checkFlowInputs('f@1', flow, ['agency']).missing, name).toEqual([]);
    }
    expect(alwaysProvidedInputs).toContain('files');
  });
});
