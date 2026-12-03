// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { fromTemplate } from '@genai/ui-blocks/builder';
import type { ProjectsApi } from '@genai/ui-assembly';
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

  it("the preview shows the assistant's notices, such as a thread moved into a project", () => {
    const client = fakeClient(answered('Svar'));
    const { layout } = fromTemplate('knowledge-assistant-next');
    render(
      <TryView
        layout={layout}
        run={{ api: client.api, tenant: 'eksempel', source: { definition } }}
      />,
    );
    const say = seen.at(-1)?.onNotice as ((text: string) => void) | undefined;
    expect(say).toBeTypeOf('function');
    act(() => say?.('Tråden ligger nå i «Garasje».'));
    expect(screen.getByRole('status').textContent).toBe('Tråden ligger nå i «Garasje».');
  });

  it("a remount keeps this visit's projects", async () => {
    const client = fakeClient(answered('Svar'));
    const { layout } = fromTemplate('knowledge-assistant-next');
    const run: TryRun = { api: client.api, tenant: 'eksempel', source: { definition } };
    const first = render(<TryView layout={layout} run={run} />);
    const projects = seen[0]?.projects as ProjectsApi;
    const made = await projects.create({ name: 'Garasje', goal: 'Svar kort.' });
    first.unmount();
    render(<TryView layout={layout} run={run} />);
    expect(seen.at(-1)?.projects).toBe(projects);
    expect(await (seen.at(-1)?.projects as ProjectsApi).list()).toEqual([made]);
  });

  it('projects are gone after the page is reloaded', async () => {
    const { layout } = fromTemplate('knowledge-assistant-next');
    const before = render(
      <TryView
        layout={layout}
        run={{ api: fakeClient(answered('Svar')).api, tenant: 'eksempel', source: { definition } }}
      />,
    );
    await (seen[0]?.projects as ProjectsApi).create({ name: 'Garasje', goal: 'Svar kort.' });
    before.unmount();
    // A reload starts the page's modules again, with a new client.
    vi.resetModules();
    const { TryView: Reloaded } = await import('./TryView');
    render(
      <Reloaded
        layout={layout}
        run={{ api: fakeClient(answered('Svar')).api, tenant: 'eksempel', source: { definition } }}
      />,
    );
    expect(await (seen.at(-1)?.projects as ProjectsApi).list()).toEqual([]);
  });
});
