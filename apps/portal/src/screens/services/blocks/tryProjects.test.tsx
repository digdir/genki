// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { fromTemplate } from '@genai/ui-blocks/builder';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answered, definition, fakeClient } from './draft.test-utils';
import { TryView, type TryRun } from './TryView';

// What the try view hands the assistant, render by render.
const seen = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('@genai/ui-assembly', async (original) => ({
  ...(await original<typeof import('@genai/ui-assembly')>()),
  Assistant: (props: Record<string, unknown>) => {
    seen.push(props);
    return null;
  },
}));

afterEach(() => {
  cleanup();
  seen.length = 0;
});

describe("the try view's projects", () => {
  it('the preview hands the assistant the same projects object across renders', () => {
    const client = fakeClient(answered('Svar'));
    const { layout } = fromTemplate('knowledge-assistant-next');
    const run = (draft: Record<string, unknown>): TryRun => ({
      api: client.api,
      tenant: 'eksempel',
      source: { definition: draft },
    });
    const view = render(<TryView layout={layout} run={run(definition)} />);
    const edited = { ...definition, spec: { ...definition.spec, model: { primary: 'modell-a' } } };
    view.rerender(<TryView layout={layout} run={run(edited)} />);
    expect(seen.length).toBeGreaterThan(1);
    // A new draft makes a new api, but the projects stay the visit's.
    expect(seen.at(-1)?.api).not.toBe(seen[0]?.api);
    const projects = seen[0]?.projects;
    expect(projects).toMatchObject({
      list: expect.any(Function),
      moveThread: expect.any(Function),
    });
    expect(seen.every((props) => props.projects === projects)).toBe(true);
    expect(seen.every((props) => props.projectGoalInAnswers === false)).toBe(true);
  });
});
