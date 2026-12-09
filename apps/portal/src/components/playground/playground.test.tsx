// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PlaygroundOptions, PlaygroundRunRequest } from '../../api/playground';
import { createApiClient } from '../../api';
import { examplePlaygroundOptions } from '../../data/playground';
import { mockFetch } from '../../mock';
import type { PlaygroundMockOptions } from '../../mock/playground';
import { expectAccessible } from '../../test-utils';
import {
  PlaygroundPanel,
  type PlaygroundPanelProps,
  type PlaygroundState,
} from './PlaygroundPanel';

const setWidth = (px: number) => {
  window.innerWidth = px;
  window.dispatchEvent(new Event('resize'));
};

document.getAnimations ??= () => [];
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  setWidth(1024);
  localStorage.clear();
});

const withPlayground = (playground: PlaygroundMockOptions, seen: string[] = []) => {
  const base = mockFetch(undefined, undefined, undefined, undefined, {
    features: { playground },
  });
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    seen.push(`${init?.method ?? 'GET'} ${url}`);
    return base(input, init);
  };
  return fetch;
};

const renderPanel = async (props: PlaygroundPanelProps) => {
  render(
    <main>
      <h1>Testside</h1>
      <PlaygroundPanel tenantName="Testetaten" {...props} />
    </main>,
  );
  await screen.findByRole('button', { name: /sammenlign/i });
};

describe('Prøveområde', () => {
  it('a not-allowed model shows the rule and disables Bruk oppsettet', async () => {
    await renderPanel({ layout: 'full', state: 'not-allowed' });

    const gpt5 = screen.getByRole('radio', { name: /GPT-5 \(OpenAI\)/ }) as HTMLInputElement;
    expect(gpt5.checked).toBe(true);
    const heading = screen.getByRole('heading', { name: 'GPT-5 kan ikke brukes hos Testetaten' });
    const alert = heading.parentElement ?? heading;
    expect(alert.textContent).toContain('«Tillatt datalagring», som Digdir eier');
    expect(within(alert).getByRole('link', { name: 'Se innstillingen' })).toBeTruthy();
    const apply = screen.getByRole('button', { name: 'Bruk oppsettet' });
    expect(apply.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(apply);
    expect(screen.getByRole('button', { name: 'Bruk oppsettet' })).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /GPT-4\.1/ }));
    expect(screen.getByRole('heading', { name: 'GPT-4.1 krever godkjenning' })).toBeTruthy();
    expect(screen.getByText('Data i EU/EØS')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /Borealis 27B/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Bruk oppsettet' }));
    expect(screen.queryByRole('button', { name: 'Bruk oppsettet' })).toBeNull();
  });

  it('the side panel is modal under 760 px', async () => {
    setWidth(600);
    const onClose = vi.fn();
    await renderPanel({ layout: 'side', context: 'dataset', name: 'Kudos-rapporter', onClose });

    const panel = screen.getByRole('dialog', { name: 'Prøv' });
    expect(panel.getAttribute('aria-modal')).toBe('true');
    expect(panel.style.position).toBe('fixed');
    expect(panel.style.inset).toMatch(/^0(px)?$/);
    expect(screen.getByText('Søk og svar med Kudos-rapporter')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dokumentsamlinger: Kudos-rapporter' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    cleanup();

    setWidth(1024);
    await renderPanel({ layout: 'side', context: 'skill', name: 'Skrive vedtaksbrev', onClose });
    const wide = screen.getByRole('dialog', { name: 'Prøv' });
    expect(wide.getAttribute('aria-modal')).toBe('false');
    expect(wide.style.position).toBe('');
    expect(
      screen.getByText(
        'Med arbeidsinstruksen Skrive vedtaksbrev slik den er i siste publiserte utgave',
      ),
    ).toBeTruthy();
  });

  it('names the skill by the given title and suggests no Kudos questions outside the Kudos example', async () => {
    await renderPanel({
      layout: 'side',
      context: 'skill',
      name: 'klarsprak',
      title: 'Klarspråk i vedtak',
    });

    expect(
      screen.getByText(
        'Med arbeidsinstruksen Klarspråk i vedtak slik den er i siste publiserte utgave',
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Hva sier evalueringene om digital veiledning?' }),
    ).toBeNull();
  });

  it('the error state offers Prøv igjen and says nothing was stored', async () => {
    await renderPanel({ layout: 'full', state: 'error' });

    expect(screen.getByRole('heading', { name: 'Vi fikk ikke svar fra modellen' })).toBeTruthy();
    expect(screen.getByText(/Det er ikke noe galt med oppsettet\./)).toBeTruthy();
    expect(
      screen.getByText(/Ingenting er lagret, og kjøringen er ikke telt i kvoten\./),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Prøv igjen' }));
    expect(await screen.findByRole('link', { name: 'Se kjøringen' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Vi fikk ikke svar fra modellen' })).toBeNull();
  });

  it('on the test page of a service, shows and runs its draft with the datasets the draft searches', async () => {
    const runs: PlaygroundRunRequest[] = [];
    const setup = examplePlaygroundOptions.services[0]?.versions[0]?.setup;
    if (!setup) throw new Error('example has no service');
    const options: PlaygroundOptions = {
      ...examplePlaygroundOptions,
      services: [
        {
          id: 'smoke',
          name: 'Smoke',
          latestVersion: 1,
          versions: [{ version: 1, draft: false, inUse: true, setup }],
        },
      ],
    };
    const api = createApiClient({
      baseUrl: '/api',
      fetch: withPlayground({ options, runs }),
      token: () => 'kari',
    });
    const definition = {
      apiVersion: 'genai/v1',
      kind: 'Service',
      metadata: { tenant: '991825827', id: 'smoke', name: 'Smoke' },
      spec: {
        output: { kind: 'answer' },
        knowledge: {
          datasets: [{ dataset: 'digdir/kudos' }, { dataset: '999888777/tilsynsrapporter-2025' }],
        },
      },
    };
    render(
      <PlaygroundPanel
        layout="full"
        context="service"
        name="smoke"
        api={api}
        tenant="991825827"
        tenantName="Testetaten"
        serviceDraft={{ definition }}
      />,
    );

    fireEvent.change(await screen.findByRole('textbox', { name: 'Spørsmål' }), {
      target: { value: 'Hva er smoke?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(
      screen.getByText('Dokumentsamlinger: Kudos-rapporter, Tilsynsrapporter 2025'),
    ).toBeTruthy();
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]?.setup.service).toMatchObject({ id: 'smoke', version: 'draft' });
    expect(runs[0]?.setup.datasets).toEqual(['digdir/kudos', '999888777/tilsynsrapporter-2025']);
  });

  it('runs a draft with the datasets it names, not those a remembered setup kept', async () => {
    const runs: PlaygroundRunRequest[] = [];
    const api = createApiClient({
      baseUrl: '/api',
      fetch: withPlayground({ options: { ...examplePlaygroundOptions, services: [] }, runs }),
      token: () => 'kari',
    });
    const model = examplePlaygroundOptions.models.find((m) => m.status === 'allowed')?.id;
    localStorage.setItem(
      'genai.playground.setup:991825827:service:smoke',
      JSON.stringify({
        a: {
          model,
          datasets: ['999888777/nettsider'],
          skills: [],
          blocks: examplePlaygroundOptions.defaultBlocks ?? [],
          output: 'text',
          service: { id: 'smoke', version: 'draft' },
        },
      }),
    );
    const definition = {
      apiVersion: 'genai/v1',
      kind: 'Service',
      metadata: { tenant: '991825827', id: 'smoke', name: 'Smoke' },
      spec: { output: { kind: 'answer' }, knowledge: { datasets: [{ dataset: 'regelverk' }] } },
    };
    render(
      <PlaygroundPanel
        layout="full"
        context="service"
        name="smoke"
        api={api}
        tenant="991825827"
        tenantName="Testetaten"
        serviceDraft={{ definition }}
      />,
    );

    fireEvent.change(await screen.findByRole('textbox', { name: 'Spørsmål' }), {
      target: { value: 'Hva er smoke?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]?.setup.datasets).toEqual(['regelverk']);
  });

  it('runs a draft with the datasets it names now, after the builder changed them', async () => {
    const runs: PlaygroundRunRequest[] = [];
    const api = createApiClient({
      baseUrl: '/api',
      fetch: withPlayground({ options: { ...examplePlaygroundOptions, services: [] }, runs }),
      token: () => 'kari',
    });
    const withDatasets = (...ids: string[]) => ({
      apiVersion: 'genai/v1',
      kind: 'Service',
      metadata: { tenant: '991825827', id: 'smoke', name: 'Smoke' },
      spec: {
        output: { kind: 'answer' },
        knowledge: { datasets: ids.map((dataset) => ({ dataset })) },
      },
    });
    const panel = (definition: Record<string, unknown>) => (
      <PlaygroundPanel
        layout="full"
        context="service"
        name="smoke"
        api={api}
        tenant="991825827"
        tenantName="Testetaten"
        serviceDraft={{ definition }}
      />
    );
    const { rerender } = render(panel(withDatasets('regelverk', 'felles/plankart')));
    const question = await screen.findByRole('textbox', { name: 'Spørsmål' });
    rerender(panel(withDatasets('regelverk')));

    fireEvent.change(question, { target: { value: 'Hva er smoke?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]?.setup.datasets).toEqual(['regelverk']);
  });

  it('the side panel links to Backend in the playground, where questions are asked', async () => {
    const api = createApiClient({
      baseUrl: '/api',
      fetch: withPlayground({}),
      token: () => 'kari',
    });
    render(<PlaygroundPanel layout="side" api={api} tenant="991825827" tenantName="Testetaten" />);
    const link = await screen.findByRole('link', { name: 'Åpne i prøveområdet' });
    expect(link.getAttribute('href')).toBe('#/playground/backend');
  });

  it('on the test page of a published service, the setup lists the draft and the published versions, and runs the chosen published one', async () => {
    const runs: PlaygroundRunRequest[] = [];
    const setup = examplePlaygroundOptions.services[0]?.versions[0]?.setup;
    if (!setup) throw new Error('example has no service');
    const published = (version: number) => ({ version, draft: false, inUse: version === 2, setup });
    const options: PlaygroundOptions = {
      ...examplePlaygroundOptions,
      services: [
        { id: 'smoke', name: 'Smoke', latestVersion: 2, versions: [published(2), published(1)] },
      ],
    };
    const api = createApiClient({
      baseUrl: '/api',
      fetch: withPlayground({ options, runs }),
      token: () => 'kari',
    });
    const definition = {
      apiVersion: 'genai/v1',
      kind: 'Service',
      metadata: { tenant: '991825827', id: 'smoke', name: 'Smoke' },
      spec: { output: { kind: 'answer' } },
    };
    const { container } = render(
      <PlaygroundPanel
        layout="full"
        context="service"
        name="smoke"
        api={api}
        tenant="991825827"
        tenantName="Testetaten"
        serviceDraft={{ definition }}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Endre oppsett' }));
    const picker = container.querySelector<HTMLSelectElement>('select[id$="-ver"]');
    if (!picker) throw new Error('the setup shows no version picker');
    expect([...picker.options].map((o) => o.value)).toEqual(['draft', '2', '1']);
    expect(picker.value).toBe('draft');
    fireEvent.change(picker, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Bruk oppsettet' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Spørsmål' }), {
      target: { value: 'Hva er smoke?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]?.setup.service).toEqual({ id: 'smoke', version: 2 });
  });

  it.each<PlaygroundState>(['empty', 'answer', 'compare', 'quota', 'not-allowed', 'error'])(
    'the %s state is accessible',
    async (state) => {
      await renderPanel({ layout: 'full', state });
      if (state === 'quota') expect(screen.getByText('Kvoten er nesten brukt opp.')).toBeTruthy();
      if (state === 'compare') expect(screen.getAllByRole('article')).toHaveLength(2);
      if (state === 'answer') expect(screen.getAllByRole('article')).toHaveLength(1);
      expectAccessible();
    },
  );
});
