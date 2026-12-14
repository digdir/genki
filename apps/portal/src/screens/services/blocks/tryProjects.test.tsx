// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { fromTemplate } from '@genai/ui-blocks/builder';
import type { AppPreview, ProjectsApi } from '@genai/ui-assembly';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answered, definition, fakeClient } from './draft.test-utils';
import { bridgeOf, previewFrame } from './frame.test-utils';
import { TryView, type TryRun } from './TryView';

afterEach(cleanup);

// What the try view offers its frame now.
const offered = (): AppPreview => bridgeOf(previewFrame()).current();

describe("the try view's projects", () => {
  it('hands the frame the same projects object across renders, and a new api for a new draft', () => {
    const client = fakeClient(answered('Svar'));
    const { layout } = fromTemplate('knowledge-assistant-next');
    const run = (draft: Record<string, unknown>): TryRun => ({
      api: client.api,
      tenant: 'eksempel',
      source: { definition: draft },
    });
    const view = render(<TryView layout={layout} run={run(definition)} />);
    const first = offered();
    const edited = { ...definition, spec: { ...definition.spec, model: { primary: 'modell-a' } } };
    view.rerender(<TryView layout={layout} run={run(edited)} />);
    // A new draft makes a new api, but the projects stay the visit's.
    expect(offered().api).not.toBe(first.api);
    expect(first.projects).toMatchObject({
      list: expect.any(Function),
      moveThread: expect.any(Function),
    });
    expect(offered().projects).toBe(first.projects);
  });

  it("a remount keeps this visit's projects", async () => {
    const client = fakeClient(answered('Svar'));
    const { layout } = fromTemplate('knowledge-assistant-next');
    const run: TryRun = { api: client.api, tenant: 'eksempel', source: { definition } };
    const first = render(<TryView layout={layout} run={run} />);
    const projects = offered().projects as ProjectsApi;
    const made = await projects.create({ name: 'Garasje', goal: 'Svar kort.' });
    first.unmount();
    render(<TryView layout={layout} run={run} />);
    expect(offered().projects).toBe(projects);
    expect(await (offered().projects as ProjectsApi).list()).toEqual([made]);
  });

  it('projects are gone after the page is reloaded', async () => {
    const { layout } = fromTemplate('knowledge-assistant-next');
    const before = render(
      <TryView
        layout={layout}
        run={{ api: fakeClient(answered('Svar')).api, tenant: 'eksempel', source: { definition } }}
      />,
    );
    await (offered().projects as ProjectsApi).create({ name: 'Garasje', goal: 'Svar kort.' });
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
    expect(await (offered().projects as ProjectsApi).list()).toEqual([]);
  });
});

describe('the try view’s pinned blocks', () => {
  it('hands the frame each pinned block where the draft has it, not at the end of its zone', () => {
    const { layout } = fromTemplate('chat-only');
    const pin = { block: 'ref', ref: '999888777/kildeliste-kompakt@3' } as never;
    render(
      <TryView
        layout={layout}
        run={{
          api: fakeClient(answered('Svar')).api,
          tenant: 'eksempel',
          source: { definition },
          pinned: [{ zone: 'main', placed: pin, at: 0 }],
        }}
      />,
    );
    expect(offered().layout.zones.main).toEqual([pin, ...layout.zones.main]);
  });
});
