import { describe, expect, it } from 'vitest';
import {
  flowSearchesFiles,
  flowSubflows,
  keepsOwnDocuments,
  projectDocumentsOn,
} from './uploads.js';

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

  it('a retrieve step searches also inside forEach, a case or else', () => {
    const sok = [{ id: 'sok', block: 'retrieve@1' }];
    expect(flowSearchesFiles([{ id: 'hver', forEach: { in: 'x', as: 'y', steps: sok } }])).toBe(
      true,
    );
    expect(
      flowSearchesFiles([{ id: 'valg', switchOn: 'x', cases: [{ when: 1, steps: sok }] }]),
    ).toBe(true);
    expect(flowSearchesFiles([{ id: 'valg', switchOn: 'x', cases: [], else: sok }])).toBe(true);
  });

  it("lists a flow's subflows, so a retrieve step in one counts too", () => {
    expect(
      flowSubflows([
        { id: 'del', subflow: 'sok-flyt@1' },
        { id: 'hver', forEach: { in: 'x', as: 'y', steps: [{ id: 'indre', subflow: 'les@2' }] } },
      ]),
    ).toEqual(['sok-flyt@1', 'les@2']);
  });
});

describe("a person's own documents and the documents in projects (#1374)", () => {
  it('a definition without uploads.projectDocuments follows uploads.kept', () => {
    expect(projectDocumentsOn({ uploads: { kept: true } })).toBe(true);
    expect(projectDocumentsOn({ uploads: { kept: false } })).toBe(false);
    expect(projectDocumentsOn({})).toBe(false);
    expect(projectDocumentsOn(undefined)).toBe(false);
  });

  it('projectDocuments false turns off project documents while kept stays on', () => {
    const spec = { uploads: { kept: true, projectDocuments: false } };
    expect(projectDocumentsOn(spec)).toBe(false);
    expect(keepsOwnDocuments(spec)).toBe(true);
  });

  it('projectDocuments true turns on project documents with kept off', () => {
    const spec = { uploads: { kept: false, projectDocuments: true } };
    expect(projectDocumentsOn(spec)).toBe(true);
    expect(keepsOwnDocuments(spec)).toBe(false);
  });
});
