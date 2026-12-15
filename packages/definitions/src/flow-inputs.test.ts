import { describe, expect, it } from 'vitest';
import { flowInputProblems } from './flow-inputs.js';
import type { ServiceDefinition, StepFlowDefinition } from './schema.js';

const service = {
  spec: { input: { fields: [{ id: 'agency', label: 'Virksomhet', kind: 'text' }] } },
} as unknown as ServiceDefinition;

const flowReading = (template: string) =>
  ({
    spec: { steps: [{ id: 'les', block: 'tool@1', params: { arguments: { fil: template } } }] },
  }) as unknown as StepFlowDefinition;

describe('the inputs a step flow may read', () => {
  it('publishing accepts a flow that reads input.files on a service with input fields', () => {
    expect(flowInputProblems(service, flowReading('{{input.files.0}}'), 'skann@1')).toEqual([]);
  });

  it('still refuses a flow that reads an input no field and no run provides', () => {
    expect(flowInputProblems(service, flowReading('{{input.year}}'), 'skann@1')).toEqual([
      expect.objectContaining({ path: 'spec.input.fields' }),
    ]);
  });
});
