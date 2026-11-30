// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from './api';
import { Demos } from './screens/Demos';
import { commandLine, describeCommand, parseCommands } from './screens/demos/commands';
import { demosMock, exampleDemoData } from './screens/demos/mock';
import { failureText, queueing, specOnly } from './screens/demos/shared';
import { DialogError } from './ui';
import { translator } from './i18n';

document.getAnimations ??= () => [];
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute('open');
};
afterEach(() => {
  cleanup();
  window.location.hash = '';
});
beforeAll(() => {
  URL.createObjectURL = () => 'blob:demo';
  URL.revokeObjectURL = () => undefined;
});

interface Sent {
  method: string;
  path: string;
  reason: string | null;
  ifMatch: string | null;
  body: Record<string, unknown>;
}

const studio = (
  recorder: 'job' | 'scheduled' | 'workflow' = 'job',
  data = exampleDemoData(),
  drafter: 'model' | 'rules' = 'model',
  actor: () => string = () => 'operator:Lise Dahl',
) => {
  const routes = demosMock(data, actor, () => new Date('2026-11-18T10:00:00Z'), recorder, drafter);
  const sent: Sent[] = [];
  const api = createApiClient({
    baseUrl: '/api',
    token: () => 'ops',
    fetch: async (input, init) => {
      const url = new URL(String(input), 'http://localhost');
      const path = url.pathname.replace(/^\/api/, '');
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      const raw = headers.get('change-reason');
      const reason = raw === null ? null : decodeURIComponent(raw);
      const body = () => JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sent.push({
        method,
        path,
        reason,
        ifMatch: headers.get('if-match'),
        body: method === 'GET' ? {} : body(),
      });
      const reply = await routes(path, method, reason && reason.length >= 10 ? reason : null, body);
      return reply ?? new Response('{}', { status: 404 });
    },
  });
  return { api, sent, writes: () => sent.filter((s) => s.method !== 'GET') };
};

const confirmWithReason = async (button: string, reason = 'ny versjon av portalen') => {
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Begrunnelse'), { target: { value: reason } });
  fireEvent.click(within(dialog).getByRole('button', { name: button }));
};

describe('the demo library', () => {
  it('shows a demo being recorded with its progress and a link to follow it', async () => {
    const { api } = studio();
    render(<Demos api={api} />);

    const card = (
      await screen.findByRole('link', { name: 'Klarspråk for saksbehandlere' })
    ).closest('li') as HTMLElement;

    expect(within(card).getByText('Tas opp')).toBeTruthy();
    expect(within(card).getByText(/Opptak pågår, steg 1 av 3/)).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Følg opptaket' }).getAttribute('href')).toBe(
      '#/demos?recording=r-klarsprak-1',
    );
  });

  it('can be filtered to one audience', async () => {
    const { api } = studio();
    render(<Demos api={api} />);
    await screen.findByRole('link', { name: 'Rundtur i portalen' });

    fireEvent.change(screen.getByLabelText('Målgruppe'), { target: { value: 'municipality' } });

    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Klarspråk for saksbehandlere',
      'Sett opp en tjeneste med Altinn-innlogging',
    ]);
  });

  it('links a failed demo to what failed', async () => {
    const { api } = studio();
    render(<Demos api={api} demo="tracing" />);

    expect(
      (await screen.findByRole('link', { name: 'Se hva som feilet' })).getAttribute('href'),
    ).toBe('#/demos?recording=r-tracing-2');
  });
});

describe('recording a demo again', () => {
  it('asks for a reason and queues the recording without leaving the studio', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="portal-tour" />);

    fireEvent.click(
      await screen.findByRole('button', { name: /^Lag filmen, ca\. .* USD \(grense \d+ USD\)$/ }),
    );
    await confirmWithReason('Start opptaket');

    expect(await screen.findByText('Lagt i kø. Fremdriften vises her.')).toBeTruthy();
    expect(window.location.hash).toBe('');
    expect(writes()).toMatchObject([
      {
        method: 'POST',
        path: '/operator/demos/portal-tour/recordings',
        reason: 'ny versjon av portalen',
      },
    ]);
    expect(writes()[0]?.body).toEqual({ costCapUsd: expect.any(Number) });
  });

  it('takes the press of the priced button as the cost approval and sends the cap it shows, with no checkbox', async () => {
    const data = exampleDemoData();
    data.demos = data.demos.map((d) => (d.id === 'portal-tour' ? { ...d, voice: 'cedar' } : d));
    const { api, writes } = studio('job', data);
    render(<Demos api={api} demo="portal-tour" />);

    const button = await screen.findByRole('button', {
      name: /^Lag filmen, ca\. .* USD \(grense \d+ USD\)$/,
    });
    const cap = Number(/grense (\d+) USD\)$/.exec(button.textContent ?? '')?.[1]);
    fireEvent.click(button);
    expect(within(await screen.findByRole('dialog')).queryByRole('checkbox')).toBeNull();
    await confirmWithReason('Start opptaket');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toEqual({ costCapUsd: cap });
  });

  it('points at the demos workflow instead where recordings are not made by a job', async () => {
    const { api } = studio('workflow');
    render(<Demos api={api} demo="portal-tour" />);

    expect(await screen.findByText(/Opptak gjøres med arbeidsflyten demos i GitHub/)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /^Lag filmen, ca\. .* USD \(grense \d+ USD\)$/ }),
    ).toBeNull();
    expect(screen.getByRole('link', { name: 'Rediger steg' }).getAttribute('href')).toBe(
      '#/demos?edit=portal-tour',
    );
  });

  it('says so when the demo already has a recording that has not finished', async () => {
    const { api } = studio();
    render(<Demos api={api} demo="klarsprak" />);

    expect(await screen.findByText(/Opptak pågår, steg 1 av 3/)).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: /^Lag filmen, ca\. .* USD \(grense \d+ USD\)$/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});

describe('a recording in progress', () => {
  it('shows each step as done, in progress or waiting, with the latest screenshot', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('recording=r-klarsprak-1')} />);

    const steps = await screen.findByRole('heading', { name: 'Steg' });
    const list = steps.closest('section') as HTMLElement;
    const items = within(list).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringContaining('Ferdig'),
      expect.stringContaining('Pågår'),
      expect.stringContaining('Venter'),
    ]);
    expect(await screen.findByRole('img', { name: 'Skjermbilde etter steg 1' })).toBeTruthy();
  });

  it('cancels with a reason', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('recording=r-klarsprak-1')} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Stopp opptaket' }));
    await confirmWithReason('Avbryt opptaket', 'feil versjon av demoen');

    expect(await screen.findByText('Opptaket ble avbrutt')).toBeTruthy();
    expect(writes()).toMatchObject([
      {
        method: 'POST',
        path: '/operator/recordings/r-klarsprak-1/cancel',
        reason: 'feil versjon av demoen',
      },
    ]);
  });
});

describe('a failed recording', () => {
  it('shows the step, what the recorder looked for in words, what it found and a way to edit the step', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('recording=r-tracing-2')} />);

    expect(
      await screen.findByRole('heading', { name: 'Opptaket feilet på steg 4 av 5' }),
    ).toBeTruthy();
    expect(await screen.findByText('Åpne kjøringen for å se stegene.')).toBeTruthy();
    expect(screen.getByText('lenken med navnet «Åpne kjøringen»')).toBeTruthy();
    expect(
      await screen.findByRole('img', { name: 'Skjermbilde av det opptakeren fant på steg 4' }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Rediger steget' }).getAttribute('href')).toBe(
      '#/demos?edit=tracing&step=4',
    );
  });
});

describe('the demo editor', () => {
  it('saves the steps with a reason as the next version of the demo', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);

    const say = await screen.findAllByLabelText('Fortelling');
    fireEvent.change(say[0] as HTMLElement, { target: { value: 'En kortere åpning.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'kortere åpning i steg en');

    await waitFor(() => expect(window.location.hash).toBe('#/demos?demo=portal-tour'));
    const [save] = writes();
    expect(save).toMatchObject({
      method: 'PUT',
      path: '/operator/demos/portal-tour',
      ifMatch: '1',
    });
    expect((save?.body.steps as { say: string }[])[0]?.say).toBe('En kortere åpning.');
    expect((save?.body.steps as { do?: string[][] }[])[1]?.do?.[0]).toEqual([
      'find',
      'role',
      'link',
      'click',
      '--name',
      'Tjenester',
    ]);
  });

  it('refuses to save a line of clicks that is not a command', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);

    const lines = await screen.findAllByLabelText(/Klikk og venting/);
    fireEvent.change(lines[1] as HTMLElement, { target: { value: 'klikk på Tjenester' } });

    expect(
      await screen.findByText(
        'Linje 1 i steg 2 er ikke en kommando som [find, role, button, click].',
      ),
    ).toBeTruthy();
  });

  it('shows the demo as YAML, and an edit there changes the steps', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Vis YAML' }));

    const yaml = screen.getByLabelText('Demoen som YAML') as HTMLTextAreaElement;
    expect(yaml.value).toContain('title: Rundtur i portalen');
    fireEvent.change(yaml, {
      target: { value: yaml.value.replace('Portalen er der', 'Portalen er stedet der') },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Vis skjema' }));

    expect(
      ((await screen.findAllByLabelText('Fortelling'))[0] as HTMLTextAreaElement).value,
    ).toContain('Portalen er stedet der');
  });

  it('keeps a title card, a closing card, chapters and focus written in YAML when it saves', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Vis YAML' }));

    const yaml = screen.getByLabelText('Demoen som YAML') as HTMLTextAreaElement;
    const edited = yaml.value
      .replace('steps:', 'intro:\n  title: Genki\noutro:\n  title: Takk\nsteps:')
      .replace(/( {2}- say: [^\n]*\n)/, '$1    chapter: Hva er Genki\n    focus: [role, table]\n');
    fireEvent.change(yaml, { target: { value: edited } });
    fireEvent.click(screen.getByRole('button', { name: 'Vis skjema' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'tittelkort og kapitler');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({
      intro: { title: 'Genki' },
      outro: { title: 'Takk' },
      steps: expect.arrayContaining([
        expect.objectContaining({ chapter: 'Hva er Genki', focus: ['role', 'table'] }),
      ]),
    });
  });

  it('keeps respellings, spoken lines, music, example data and words to hide written in YAML when it saves', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Vis YAML' }));

    const yaml = screen.getByLabelText('Demoen som YAML') as HTMLTextAreaElement;
    const edited = yaml.value
      .replace(
        'steps:',
        'respell:\n  elevenlabs:\n    Genki: Genn-ki\nmusic: pulse\nexampleData: true\nscrub: [Intern]\nsteps:',
      )
      .replace(/( {2}- say: [^\n]*\n)/, '$1    spoken:\n      elevenlabs: Genn-ki\n');
    fireEvent.change(yaml, { target: { value: edited } });
    fireEvent.click(screen.getByRole('button', { name: 'Vis skjema' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'uttale og musikk');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({
      respell: { elevenlabs: { Genki: 'Genn-ki' } },
      music: 'pulse',
      exampleData: true,
      scrub: ['Intern'],
      steps: expect.arrayContaining([
        expect.objectContaining({ spoken: { elevenlabs: 'Genn-ki' } }),
      ]),
    });
  });

  it("keeps a step's scene and page and the demo's colour scheme written in YAML when it saves", async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Vis YAML' }));

    const yaml = screen.getByLabelText('Demoen som YAML') as HTMLTextAreaElement;
    const edited = yaml.value
      .replace('steps:', 'colorScheme: light\nsteps:')
      .replace(
        /( {2}- say: [^\n]*\n)/,
        '$1    page: /#/developer/frontends\n    scene:\n      template: screen\n      title: Én tjeneste, mange innganger\n',
      );
    fireEvent.change(yaml, { target: { value: edited } });
    fireEvent.click(screen.getByRole('button', { name: 'Vis skjema' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'scener og sider');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({
      colorScheme: 'light',
      steps: expect.arrayContaining([
        expect.objectContaining({
          page: '/#/developer/frontends',
          scene: { template: 'screen', title: 'Én tjeneste, mange innganger' },
        }),
      ]),
    });
  });

  it('saves the colours the demo is recorded in', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);

    fireEvent.change(await screen.findByLabelText('Farger i opptaket'), {
      target: { value: 'light' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'lyse farger som i filmen');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body.colorScheme).toBe('light');
  });

  it('queues a trial of a model-voice demo without asking for approval', async () => {
    const data = exampleDemoData();
    data.demos = data.demos.map((d) => (d.id === 'portal-tour' ? { ...d, voice: 'cedar' } : d));
    const { api, writes } = studio('job', data);
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);

    fireEvent.click(
      (await screen.findAllByRole('button', { name: 'Prøv dette steget' }))[0] as HTMLElement,
    );
    await confirmWithReason('Prøv steget', 'prøver første steg');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toEqual({ upTo: 1 });
  });

  it('queues a trial of a step in your own draft without asking why, with a written reason', async () => {
    const { api, writes } = studio();
    const demo = await api.demo('portal-tour');
    await api.saveDemo('portal-tour', specOnly(demo), 'mitt eget utkast', demo.version);
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);

    fireEvent.click(
      (await screen.findAllByRole('button', { name: 'Prøv dette steget' }))[0] as HTMLElement,
    );

    await waitFor(() =>
      expect(writes().at(-1)).toMatchObject({
        method: 'POST',
        reason: 'Prøveopptak av steg 1 i eget utkast',
        body: { upTo: 1 },
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('saves changes before it tries a step, and queues a trial up to that step', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);

    const say = await screen.findAllByLabelText('Fortelling');
    fireEvent.change(say[1] as HTMLElement, { target: { value: 'Tjenester viser alt.' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Prøv dette steget' })[1] as HTMLElement);
    await confirmWithReason('Lagre og prøv', 'prøver nytt steg to');

    await waitFor(() => expect(window.location.hash).toMatch(/recording=/));
    expect(writes().map((w) => [w.method, w.path, w.body.upTo])).toEqual([
      ['PUT', '/operator/demos/portal-tour', undefined],
      ['POST', '/operator/demos/portal-tour/recordings', 2],
    ]);
  });

  it('opens at the step a failed recording points to', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('edit=tracing&step=4')} />);

    const field = await screen.findByDisplayValue('Åpne kjøringen for å se stegene.');
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  it('cannot try a step where recordings are not made by a job', async () => {
    const { api } = studio('workflow');
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);

    const buttons = await screen.findAllByRole('button', { name: 'Prøv dette steget' });
    expect(buttons.every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
  });

  it('starts a new demo from the default voice, makes its address from the title and saves it without asking why', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Skriv stegene selv' }));

    fireEvent.change(await screen.findByLabelText('Tittel'), {
      target: { value: 'Byggesak på fem minutter' },
    });
    fireEvent.change(screen.getByLabelText('Fortelling'), { target: { value: 'Vi starter her.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes()[0]).toMatchObject({
      path: '/operator/demos/byggesak-pa-fem-minutter',
      reason: 'Endret eget utkast av demoen',
      ifMatch: '0',
      body: { voice: 'nb-NO-PernilleNeural', title: 'Byggesak på fem minutter' },
    });
  });
});

describe('the demo settings', () => {
  it('saves with a reason over the version that was read', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('settings=1')} />);

    fireEvent.change(await screen.findByLabelText('Lagringstid (dager)'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre innstillingene' }));
    await confirmWithReason('Lagre innstillingene', 'kortere lagringstid for opptak');

    expect(await screen.findByText('Innstillingene er lagret.')).toBeTruthy();
    expect(writes()).toMatchObject([
      { method: 'PUT', path: '/operator/demo-settings', ifMatch: '1', body: { retentionDays: 30 } },
    ]);
  });

  it('plays a sample of the default voice', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('settings=1')} />);

    expect(await screen.findByLabelText('Prøve av nb-NO-PernilleNeural')).toBeTruthy();
  });

  it('refuses a test organisation that is not a nine-digit org number', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('settings=1')} />);

    fireEvent.change(await screen.findByLabelText(/Testvirksomhet/), { target: { value: '123' } });

    expect(
      (screen.getByRole('button', { name: 'Lagre innstillingene' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe('the scheduled recorder', () => {
  it('lets a recording be queued and says the recorder picks it up within about five minutes', async () => {
    const { api } = studio('scheduled');
    const { unmount } = render(<Demos api={api} demo="portal-tour" />);

    fireEvent.click(
      await screen.findByRole('button', { name: /^Lag filmen, ca\. .* USD \(grense \d+ USD\)$/ }),
    );
    await confirmWithReason('Start opptaket');
    expect(await screen.findByText('Lagt i kø. Fremdriften vises her.')).toBeTruthy();
    unmount();
    render(<Demos api={api} demo="portal-tour" />);

    expect(
      await screen.findByText(
        /Venter på opptakeren, som henter opptaket innen om lag fem minutter/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Opptak gjøres med arbeidsflyten demos i GitHub/)).toBeNull();
  });

  it('says on the library card of a queued film that the recorder picks it up within about five minutes', async () => {
    const { api } = studio('scheduled');
    await api.requestRecording('portal-tour', 'ny versjon av portalen');
    render(<Demos api={api} />);

    expect(
      await screen.findByText(
        /Venter på opptakeren, som henter opptaket innen om lag fem minutter/,
      ),
    ).toBeTruthy();
  });

  it('tells the person following a queued recording that the recorder looks every five minutes', async () => {
    const { api } = studio('scheduled');
    const started = await api.requestRecording('portal-tour', 'ny versjon av portalen');
    const stillQueued = { ...api, recording: () => Promise.resolve(started) };
    render(<Demos api={stillQueued} params={new URLSearchParams(`recording=${started.id}`)} />);

    expect(
      await screen.findByText(/Opptakeren ser etter nye opptak hvert femte minutt/),
    ).toBeTruthy();
  });

  it('lets a step be tried in the editor where the scheduled recorder records', async () => {
    const { api } = studio('scheduled');
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);

    const tries = await screen.findAllByRole('button', { name: 'Prøv dette steget' });

    expect(tries.every((b) => !(b as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.queryByText(/Prøving krever opptak fra konsollet/)).toBeNull();
  });

  it('names the demo-recorder workflow in the settings', async () => {
    const { api } = studio('scheduled');
    render(<Demos api={api} params={new URLSearchParams('settings=1')} />);

    expect(
      await screen.findByText(/Opptakene gjøres av arbeidsflyten demo-recorder i GitHub/),
    ).toBeTruthy();
  });
});

describe('choosing a voice', () => {
  const voices = async (legend = 'Stemme') =>
    within(
      (await screen.findByText(legend, { selector: 'legend, legend *' })).closest(
        'fieldset',
      ) as HTMLElement,
    ).getAllByRole('radio') as HTMLInputElement[];
  const labelOf = (radio: HTMLInputElement) => radio.labels?.[0]?.textContent ?? '';

  it('lists the voices of each provider with gender and language, and the language follows the voice', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);

    const list = await voices();
    expect(list).toHaveLength(12);
    expect(labelOf(list[0] as HTMLInputElement)).toBe('Pernille');
    expect(list.find((r) => r.value === 'cedar')?.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('Azure OpenAI gpt-audio: mann, norsk bokmål')).toBeTruthy();
    expect(screen.getAllByText('Azure Speech: kvinne, norsk bokmål')).toHaveLength(2);
    fireEvent.click(screen.getByRole('radio', { name: /^Sonia/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'engelsk stemme for besøket');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ voice: 'en-GB-SoniaNeural', language: 'en-GB' });
  });

  it('lists the ElevenLabs voice and «Uten stemme», and a demo without a voice keeps its language', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);

    expect(await screen.findByText('ElevenLabs: mann, norsk bokmål')).toBeTruthy();
    expect(screen.queryByText('Ikke ennå')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /^Uten stemme/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'bare teksting i denne');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ voice: 'none', language: 'nb-NO' });
  });

  it('shows a stored voice outside the list by its id and keeps it and the language on save', async () => {
    const data = exampleDemoData();
    data.demos = data.demos.map((d) =>
      d.id === 'portal-tour' ? { ...d, voice: 'de-DE-KatjaNeural', language: 'de-DE' } : d,
    );
    const { api, writes } = studio('job', data);
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);

    const list = await voices();
    expect(list[0]?.value).toBe('de-DE-KatjaNeural');
    expect(list[0]?.checked).toBe(true);
    fireEvent.change((await screen.findAllByLabelText('Fortelling'))[0] as HTMLElement, {
      target: { value: 'Eine kurze Einleitung.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'kortere åpning i steg en');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ voice: 'de-DE-KatjaNeural', language: 'de-DE' });
  });

  it('lets a stored voice outside the list be chosen again after picking another, with its language', async () => {
    const data = exampleDemoData();
    data.demos = data.demos.map((d) =>
      d.id === 'portal-tour' ? { ...d, voice: 'de-DE-KatjaNeural', language: 'de-DE' } : d,
    );
    const { api, writes } = studio('job', data);
    render(<Demos api={api} params={new URLSearchParams('edit=portal-tour')} />);

    fireEvent.click(await screen.findByRole('radio', { name: /^Ryan/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'de-DE-KatjaNeural' }));
    fireEvent.change((await screen.findAllByLabelText('Fortelling'))[0] as HTMLElement, {
      target: { value: 'Eine kurze Einleitung.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'kortere åpning i steg en');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ voice: 'de-DE-KatjaNeural', language: 'de-DE' });
  });

  it('picks the default voice in the settings from the same list', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('settings=1')} />);

    await voices('Standardstemme');
    fireEvent.click(screen.getByRole('radio', { name: /^Finn/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Lagre innstillingene' }));
    await confirmWithReason('Lagre innstillingene', 'mannsstemme som standard');

    expect(await screen.findByText('Innstillingene er lagret.')).toBeTruthy();
    expect(writes()).toMatchObject([{ body: { voice: 'nb-NO-FinnNeural' } }]);
  });
});

describe('recorder commands', () => {
  const t = translator('nb');

  it('reads a find by role and name as words', () => {
    expect(describeCommand(['find', 'role', 'button', 'click', '--name', 'Endre oppsett'], t)).toBe(
      'knappen med navnet «Endre oppsett»',
    );
    expect(describeCommand(['wait', '--text', 'Hva vil du prøve?'], t)).toBe(
      'at teksten «Hva vil du prøve?» skulle vises',
    );
  });

  it('writes a command so it reads back the same', () => {
    for (const command of [
      ['find', 'role', 'button', 'click', '--name', 'Endre oppsett'],
      ['wait', '--text', 'Hva vil du prøve?', '--timeout', '30000'],
      ['select', 'select[id$="-svc"]', 'smoke'],
      ['fill', '#q', 'Navn: Kari, # 2'],
      ['open', 'https://portal.genki-test.digdir.cloud/#/playground'],
    ])
      expect(parseCommands(commandLine(command))).toEqual({ ok: true, commands: [command] });
  });
});

const openStudio = async (recording = 'r-tour-1') => {
  const tools = studio();
  render(<Demos api={tools.api} params={new URLSearchParams(`recording=${recording}`)} />);
  await within(await screen.findByRole('list', { name: 'Kamera' })).findAllByRole('button');
  return tools;
};

const askDirector = async (instruction: string) => {
  fireEvent.click(screen.getByRole('tab', { name: 'Regissør' }));
  fireEvent.change(screen.getByLabelText('Be om et nytt klipp'), {
    target: { value: instruction },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  return screen.findByRole('region', { name: /^Plan for utgave/ });
};

describe('the studio', () => {
  it('shows the camera keyframes of the edit list on the timeline, at their time in the film', async () => {
    await openStudio();

    expect(
      within(screen.getByRole('list', { name: 'Kamera' }))
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual([
      'Kamera 1.4×, 0:10: Listen over tjenester',
      'Kamera 1.0×, 0:17: Tilbake til hele siden',
    ]);
    expect(
      within(screen.getByRole('list', { name: 'Tale' })).getByRole('button', {
        name: /^Steg 2, 0:10/,
      }),
    ).toBeTruthy();
  });

  it("shows how a line was heard back in the inspector, from the recording's scores", async () => {
    await openStudio();

    fireEvent.click(screen.getByRole('button', { name: /^Steg 2,/ }));

    const facts = screen
      .getByRole('heading', { name: 'Opptak' })
      .closest('.insp-section') as HTMLElement;
    expect(within(facts).getByText('4')).toBeTruthy();
    expect(within(facts).getByText('datasett')).toBeTruthy();
    expect(within(facts).getByText('data')).toBeTruthy();
    expect(within(facts).getByText('3,4 ord/s')).toBeTruthy();
  });

  it('moves the film to a keyframe or a line that is clicked', async () => {
    await openStudio();
    const video = (await screen.findByLabelText(/^Video/)) as HTMLVideoElement;
    let at = 0;
    Object.defineProperty(video, 'currentTime', {
      get: () => at,
      set: (value: number) => void (at = value),
    });

    fireEvent.click(screen.getByRole('button', { name: /^Kamera 1.0×/ }));
    expect(at).toBeCloseTo(16.8);

    fireEvent.click(screen.getByRole('button', { name: /^Steg 2,/ }));
    expect(at).toBe(9.5);
  });

  it('opens on the film and shows the step that is selected in the inspector', async () => {
    await openStudio();
    expect(screen.getByRole('heading', { name: 'Filmen', level: 2 })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Steg 1' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Steg 3,/ }));

    expect(screen.getByRole('heading', { name: 'Steg 3' })).toBeTruthy();
    expect((screen.getByLabelText('Vist tekst') as HTMLTextAreaElement).value).toBe(
      (screen.getByRole('textbox', { name: 'Replikk, steg 3' }).textContent ?? '').trim(),
    );
  });

  it('keeps the selected line when the film is fetched again after a save', async () => {
    const { sent, writes } = await openStudio();
    const reads = () =>
      sent.filter((s) => s.method === 'GET' && s.path === '/operator/demos/portal-tour').length;
    const before = reads();
    fireEvent.click(screen.getByRole('button', { name: /^Steg 2,/ }));
    fireEvent.change(screen.getByLabelText('Vist tekst'), {
      target: { value: 'En ny replikk to.' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Lagre dreieboken' }));
    await confirmWithReason('Lagre dreieboken', 'ny tekst i replikk to');

    expect(await screen.findByText(/Dreieboken er lagret/)).toBeTruthy();
    expect(writes()).toHaveLength(1);
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Replikk, steg 2' }).textContent).toBe(
        'En ny replikk to.',
      ),
    );
    expect(screen.getByRole('heading', { name: 'Steg 2' })).toBeTruthy();
    expect((screen.getByLabelText('Vist tekst') as HTMLTextAreaElement).value).toBe(
      'En ny replikk to.',
    );
  });

  it('sends the instruction with a reason and the cap on the priced button as an edit of the film, with no checkbox', async () => {
    const { writes } = await openStudio();
    const plan = await askDirector('Gjør zoomen på Statistikk roligere');
    expect(within(plan).queryByRole('checkbox')).toBeNull();
    const priced = /^Lag utgave 2, ca\. .* USD \(grense 1 USD\)$/;
    fireEvent.click(within(plan).getByRole('button', { name: priced }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Begrunnelse'), {
      target: { value: 'roligere kamera i filmen' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: priced }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(window.location.hash).toBe('');
    expect(writes()).toMatchObject([
      {
        method: 'POST',
        path: '/operator/demos/portal-tour/recordings',
        reason: 'roligere kamera i filmen',
        body: {
          editOf: 'r-tour-1',
          instruction: 'Gjør zoomen på Statistikk roligere',
          costCapUsd: 1,
        },
      },
    ]);
  });

  it("makes no paid call for someone else's film until the reason for the priced edit is given", async () => {
    const { writes } = await openStudio();
    const plan = await askDirector('Kortere pauser');

    fireEvent.click(within(plan).getByRole('button', { name: /^Lag utgave/ }));

    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it('discards the plan of an edit without a call', async () => {
    const { writes } = await openStudio();
    const plan = await askDirector('Kortere pauser');

    fireEvent.click(within(plan).getByRole('button', { name: 'Forkast' }));

    expect(screen.queryByRole('region', { name: /^Plan for utgave/ })).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('shows an edit in progress by its instruction and the film it changes', async () => {
    const { api } = studio();
    const queued = await api.requestEdit(
      'portal-tour',
      'roligere kamera',
      'r-tour-1',
      'Kortere pauser',
      1,
    );
    render(<Demos api={api} params={new URLSearchParams(`recording=${queued.id}`)} />);

    expect(await screen.findByText('Kortere pauser')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Se filmen som endres' }).getAttribute('href')).toBe(
      '#/demos?recording=r-tour-1',
    );
  });

  it('offers no new cut of a film recorded without an edit list', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('recording=r-altinn-1')} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Regissør' }));

    expect(screen.getByText(/ingen klippeliste å endre/)).toBeTruthy();
    expect(screen.queryByLabelText('Be om et nytt klipp')).toBeNull();
  });

  it('shows what a film spent of its limit and what the next step costs under Kostnad', async () => {
    await openStudio();

    const cost = screen
      .getByRole('heading', { name: 'Kostnad' })
      .closest('.insp-section') as HTMLElement;
    expect(within(cost).getByText('1,27 USD av grense 4 USD')).toBeTruthy();
    expect(within(cost).getByText(/^Film med stemme/)).toBeTruthy();
  });
});

describe('scenes in the studio', () => {
  const scenesTrack = () =>
    within(screen.getByRole('list', { name: 'Scener' }))
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'));

  it('shows each step scene by its template and a chapter card before each chapter', async () => {
    await openStudio('r-walk-2');

    const track = scenesTrack();
    expect(track.filter((l) => /Kapittelkort/.test(l ?? ''))).toHaveLength(4);
    expect(track).toContain('Scene 13, Tavle, Hvor langt vi har kommet, 1:12');
    fireEvent.click(screen.getByRole('button', { name: /^Scene 13,/ }));
    expect((screen.getByLabelText('Mal') as HTMLSelectElement).value).toBe('board');
  });

  it('starts a chapter on the timeline with its card', async () => {
    await openStudio('r-walk-2');

    const chapters = within(screen.getByRole('list', { name: 'Kapitler' }))
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'));
    const cards = scenesTrack().filter((l) => /Kapittelkort/.test(l ?? ''));
    expect(chapters.slice(1).map((l) => l?.split(', ').at(-1))).toEqual(
      cards.slice(1).map((l) => l?.split(', ').at(-1)),
    );
  });

  it('marks each dead-time cut the recorder makes on the picture track', async () => {
    await openStudio('r-walk-2');

    const cuts = within(screen.getByRole('list', { name: 'Scener' })).getAllByRole('img');
    expect(cuts.map((c) => c.getAttribute('aria-label'))).toEqual(['Klippet bort 1,2 s']);
  });

  it('names a diagram scene Diagram on the picture track', async () => {
    const tools = studio();
    const demo = await tools.api.demo('genki-walkthrough');
    await tools.api.saveDemo(
      'genki-walkthrough',
      specOnly({
        ...demo,
        steps: demo.steps.map((s, i) =>
          i === 1
            ? { ...s, scene: { template: 'diagram', centre: 'KI', parts: ['Innlogging'] } }
            : s,
        ),
      }),
      'diagram i steg to',
      demo.version,
    );
    render(<Demos api={tools.api} params={new URLSearchParams('recording=r-walk-2')} />);
    await within(await screen.findByRole('list', { name: 'Kamera' })).findAllByRole('button');

    expect(scenesTrack().some((l) => /^Scene \d+, Diagram, KI,/.test(l ?? ''))).toBe(true);
  });

  it('sets the music and the card sound of a chapter on the step that starts it, keeping the storyboard approved', async () => {
    const { api, writes } = await openStudio('r-walk-2');
    fireEvent.click(
      within(screen.getByRole('list', { name: 'Kapitler' })).getAllByRole(
        'button',
      )[1] as HTMLElement,
    );

    expect((screen.getByLabelText('Musikk i kapittelet') as HTMLSelectElement).value).toBe('');
    fireEvent.change(screen.getByLabelText('Musikk i kapittelet'), { target: { value: 'lift' } });
    fireEvent.change(screen.getByLabelText('Lydeffekt ved kortet'), { target: { value: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre dreieboken' }));
    await confirmWithReason('Lagre dreieboken', 'løft i andre kapittel');

    await waitFor(() => expect(writes()).toHaveLength(1));
    const steps = writes()[0]?.body.steps as Record<string, unknown>[];
    const opening = steps.filter((s) => s.chapter)[1];
    expect(opening).toMatchObject({ music: 'lift', cardEffect: 'none' });
    expect(steps.filter((s) => s.music || s.cardEffect)).toEqual([opening]);
    expect((await api.demo('genki-walkthrough')).storyboard?.approved).toBe(true);
  });

  it("saves a scene's template, fields and page with the script and a reason", async () => {
    const { writes } = await openStudio('r-walk-2');
    fireEvent.click(screen.getByRole('button', { name: /^Scene 4, Skjerm, Oversikt,/ }));

    fireEvent.change(screen.getByLabelText('Mal'), { target: { value: 'code' } });
    fireEvent.change(screen.getByLabelText('Eksempeldefinisjon', { exact: false }), {
      target: { value: 'kunnskapsassistenten' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Scene 6, Skjerm, Katalog,/ }));
    fireEvent.change(screen.getByLabelText('Side'), {
      target: { value: '/#/catalog' },
    });
    expect(screen.getByText('Endringer: 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lagre dreieboken' }));
    await confirmWithReason('Lagre dreieboken', 'kode i stedet for oversikten');

    await waitFor(() => expect(writes()).toHaveLength(1));
    const steps = writes()[0]?.body.steps as Record<string, unknown>[];
    expect(steps[1]?.scene).toEqual({
      template: 'code',
      title: 'Oversikt',
      definition: 'kunnskapsassistenten',
    });
    expect(steps[2]).toMatchObject({ page: '/#/catalog', scene: { template: 'screen' } });
    expect(steps[6]?.page).toBe('/#/services/new');
    expect(steps.filter((s) => s.chapter)).toHaveLength(4);
    expect(writes()[0]).toMatchObject({ reason: 'kode i stedet for oversikten', ifMatch: '3' });
    expect(writes()[0]?.body).toMatchObject({ exampleData: true, intro: expect.anything() });
  });

  it('refuses to save a page that would leave the app, or a template without what it needs', async () => {
    const { writes } = await openStudio('r-walk-2');
    fireEvent.click(screen.getByRole('button', { name: /^Steg 3,/ }));

    fireEvent.change(screen.getByLabelText('Side'), {
      target: { value: '//evil.example' },
    });
    expect(screen.getByText('Skriv en sti i demoens app som starter med /.')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Lagre dreieboken' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.change(screen.getByLabelText('Side'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /^Scene 4, Skjerm, Oversikt,/ }));
    fireEvent.change(screen.getByLabelText('Mal'), { target: { value: 'close' } });
    expect(screen.getByText('Fyll inn feltene malen trenger før du lagrer.')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Lagre dreieboken' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(writes()).toHaveLength(0);
  });
});

describe('voice and sound', () => {
  it('saves the chosen voice with its language and a reason', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('demo=portal-tour&sound=1')} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Engelsk' }));
    fireEvent.click(screen.getByRole('radio', { name: /^Sonia/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'engelsk stemme for nordisk publikum');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({
      method: 'PUT',
      path: '/operator/demos/portal-tour',
      reason: 'engelsk stemme for nordisk publikum',
      body: { voice: 'en-GB-SoniaNeural', language: 'en-GB' },
    });
  });

  it('saves the voice of your own draft once however often Lagre is pressed while it is sent', async () => {
    const { api, writes } = studio();
    const demo = await api.demo('portal-tour');
    await api.saveDemo('portal-tour', specOnly(demo), 'mitt eget utkast', demo.version);
    render(<Demos api={api} params={new URLSearchParams('demo=portal-tour&sound=1')} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Engelsk' }));
    fireEvent.click(screen.getByRole('radio', { name: /^Sonia/ }));
    const save = screen.getByRole('button', { name: 'Lagre' });
    fireEvent.click(save);
    fireEvent.click(save);

    await waitFor(() => expect(window.location.hash).toMatch(/demo=portal-tour/));
    expect(writes().filter((w) => w.method === 'PUT')).toHaveLength(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('saves a film without a voice and keeps its language', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('demo=portal-tour&sound=1')} />);

    fireEvent.click(await screen.findByRole('radio', { name: /^Uten stemme/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'bare teksting i denne filmen');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ voice: 'none', language: 'nb-NO' });
  });

  it('saves the music bed with a reason, and «Ingen» saves the film without music', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('demo=portal-tour&sound=1')} />);

    fireEvent.click(await screen.findByRole('radio', { name: /^Rolig puls/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'musikk under rundturen');
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body.music).toBe('pulse');
    cleanup();

    const walk = studio();
    render(<Demos api={walk.api} params={new URLSearchParams('demo=genki-walkthrough&sound=1')} />);
    fireEvent.click(await screen.findByRole('radio', { name: /^Ingen/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    await confirmWithReason('Lagre', 'bare tale i produktfilmen');
    await waitFor(() => expect(walk.writes()).toHaveLength(1));
    expect(walk.writes()[0]?.body).not.toHaveProperty('music');
  });

  it('shows the loudness the newest edition measured against the targets', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('demo=genki-walkthrough&sound=1')} />);

    expect(await screen.findByText('Målt i utgave 2')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Tale målt −15,2 LUFS, mål −15' })).toBeTruthy();
  });
});

describe('the director first', () => {
  it('opens a new demo on the director, which drafts the steps from a description into the editor', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);

    fireEvent.change(await screen.findByLabelText('Hva skal filmen vise?'), {
      target: { value: 'Vis hvordan en kommune lager en tjeneste. Så prøver vi den.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lag steg' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Godta' }));

    expect(((await screen.findByLabelText('Tittel')) as HTMLInputElement).value).toBe(
      'Vis hvordan en kommune lager en tjeneste',
    );
    expect(
      screen.getAllByLabelText('Fortelling').map((f) => (f as HTMLTextAreaElement).value),
    ).toEqual(['Vis hvordan en kommune lager en tjeneste.', 'Så prøver vi den.']);
    expect(writes()).toMatchObject([{ method: 'POST', path: '/operator/demo-drafts' }]);
  });

  const askDirector = async (description: string) => {
    fireEvent.change(await screen.findByLabelText('Hva skal filmen vise?'), {
      target: { value: description },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lag steg' }));
    return screen.findByRole('region', { name: 'Forslag til steg' });
  };

  it('opens a demo without a film on the director, and saves the accepted draft with a reason', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="klarsprak" />);

    expect(
      (await screen.findByRole('tab', { name: 'Regissør' })).getAttribute('aria-selected'),
    ).toBe('true');
    await askDirector('Først limer vi inn et vedtak. Så får vi det i klarspråk.');
    fireEvent.click(screen.getByRole('button', { name: 'Godta' }));
    await confirmWithReason('Bruk stegene', 'nye steg fra regissøren');

    await waitFor(() => expect(writes().at(-1)?.method).toBe('PUT'));
    expect(writes().at(-1)).toMatchObject({
      path: '/operator/demos/klarsprak',
      reason: 'nye steg fra regissøren',
      body: {
        steps: [
          { say: 'Prøveområdet lar oss teste en tjeneste før den tas i bruk.' },
          { say: 'Vi limer inn et vedtak med tung tekst.' },
          { say: 'Først limer vi inn et vedtak.' },
          { say: 'Så får vi det i klarspråk.' },
        ],
      },
    });
  });

  it('shows the draft as changes to the current steps, and discarding it saves nothing', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="klarsprak" />);

    const proposal = await askDirector('Først limer vi inn et vedtak. Så får vi det i klarspråk.');
    const marks = within(proposal)
      .getAllByRole('listitem')
      .map((item) => item.querySelector('.diff-mark')?.textContent ?? '');
    fireEvent.click(within(proposal).getByRole('button', { name: 'Forkast' }));

    expect(marks).toEqual(['', '', 'Endret', 'Nytt']);
    expect(
      within(proposal).getByText('Tjenesten skriver det om etter Språkrådets råd.'),
    ).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Forslag til steg' })).toBeNull(),
    );
    expect(writes().map((w) => w.method)).toEqual(['POST']);
  });

  it('sends the stored demo along, so the director can change its steps', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="klarsprak" />);

    await askDirector('Gjør steg 3 kortere.');

    expect(writes()[0]).toMatchObject({
      path: '/operator/demo-drafts',
      body: { description: 'Gjør steg 3 kortere.', demo: 'klarsprak' },
    });
  });

  it('says in one line when the steps follow fixed rules because no model is set up', async () => {
    const { api } = studio('job', exampleDemoData(), 'rules');
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);

    const proposal = await askDirector('Vis tjenestene.');

    expect(
      within(proposal).getByText('Ingen KI-modell er satt opp, så stegene følger faste regler.'),
    ).toBeTruthy();
  });

  it('rewrites the steps of a recorded demo from the director tab', async () => {
    await openStudio();
    fireEvent.click(screen.getByRole('tab', { name: 'Regissør' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skriv om stegene' }));

    expect(await screen.findByLabelText('Hva skal filmen vise?')).toBeTruthy();
  });

  it('opens a recorded demo on its properties, with the director one click away', async () => {
    await openStudio();

    expect(screen.getByRole('tab', { name: 'Egenskaper' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Regissør' }));
    expect(screen.getByLabelText('Be om et nytt klipp')).toBeTruthy();
  });
});

describe('recording one step', () => {
  const changeLine = async (api: ReturnType<typeof studio>['api'], id: string, step: number) => {
    const demo = await api.demo(id);
    await api.saveDemo(
      id,
      {
        ...demo,
        steps: demo.steps.map((s, i) => (i === step - 1 ? { ...s, say: 'En ny replikk.' } : s)),
      },
      'ny replikk i filmen',
      demo.version,
    );
  };

  it('marks a step whose text changed since the film, and records only that step of your own film without asking', async () => {
    const tools = studio();
    await changeLine(tools.api, 'portal-tour', 2);
    render(<Demos api={tools.api} params={new URLSearchParams('recording=r-tour-1')} />);
    await within(await screen.findByRole('list', { name: 'Kamera' })).findAllByRole('button');

    const line = screen
      .getByRole('textbox', { name: 'Replikk, steg 2' })
      .closest('.script-line') as HTMLElement;
    expect(within(line).getByText('Endret siden opptaket')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Steg 2,/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Ta opp dette steget' }));

    await waitFor(() => expect(tools.writes()).toHaveLength(2));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.location.hash).toBe('');
    expect(tools.writes().at(-1)).toMatchObject({
      method: 'POST',
      path: '/operator/demos/portal-tour/recordings',
      reason: 'Tar om steg 2',
      body: { retakeOf: 'r-tour-1', retakeSteps: [2] },
    });
    expect(tools.writes().at(-1)?.body).not.toHaveProperty('costCapUsd');
  });

  it('shows the cost of retaking a line read by a model voice on the button, and sends that cap', async () => {
    const tools = studio();
    render(<Demos api={tools.api} params={new URLSearchParams('recording=r-walk-2')} />);
    await within(await screen.findByRole('list', { name: 'Kamera' })).findAllByRole('button');
    fireEvent.click(screen.getByRole('button', { name: /^Steg 1,/ }));

    fireEvent.click(
      screen.getByRole('button', { name: /^Ta om steget, ca\. .* USD \(grense 1 USD\)$/ }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Begrunnelse'), {
      target: { value: 'ny innlesing av første linje' },
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: /^Ta om steget, ca\. .* USD \(grense 1 USD\)$/ }),
    );

    await waitFor(() => expect(tools.writes()).toHaveLength(1));
    expect(tools.writes()[0]?.body).toEqual({
      retakeOf: 'r-walk-2',
      retakeSteps: [1],
      costCapUsd: 1,
    });
  });
});

describe('listening to voices', () => {
  it('plays the stored sample of a voice only when asked, and makes no sample on page load', async () => {
    const { api, sent, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('settings=1')} />);

    const listen = await screen.findByRole('button', { name: 'Lytt til Pernille' });
    const samples = () => sent.filter((s) => s.path.endsWith('/sample'));
    expect(samples()).toEqual([]);
    expect(writes()).toEqual([]);

    fireEvent.click(listen);

    await waitFor(() =>
      expect(samples()).toMatchObject([
        { method: 'GET', path: '/operator/demo-voices/nb-NO-PernilleNeural/sample' },
      ]),
    );
  });

  it('shows a voice without a sample, and makes one for Azure Speech with a reason', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('settings=1')} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Lag prøve av Finn' }));
    await confirmWithReason('Lag prøve', 'prøve av Finn til innstillingene');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({
      method: 'POST',
      path: '/operator/demo-voices/nb-NO-FinnNeural/sample',
      body: {},
    });
    expect(await screen.findAllByText('Prøven lages')).toHaveLength(1);
  });

  it('makes the sample of a priced voice from its priced button with a reason, sending the cap it shows, with no checkbox', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('demo=portal-tour&sound=1')} />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: /^Lag prøve av Film, ca\. .* USD \(grense 1 USD\)$/,
      }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    expect(writes()).toEqual([]);
    fireEvent.change(within(dialog).getByLabelText('Begrunnelse'), {
      target: { value: 'prøve av filmstemmen' },
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: /^Lag prøve, ca\. .* USD \(grense 1 USD\)$/ }),
    );

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({
      path: '/operator/demo-voices/elevenlabs-film/sample',
      body: { costCapUsd: 1 },
    });
  });
});

describe('your own draft and the storyboard', () => {
  const changeFirstLine = async (api: ReturnType<typeof studio>['api']) => {
    const demo = await api.demo('portal-tour');
    await api.saveDemo(
      'portal-tour',
      specOnly({
        ...demo,
        steps: demo.steps.map((s, i) => (i === 0 ? { ...s, say: 'En ny start.' } : s)),
      }),
      'ny første replikk',
      demo.version,
    );
  };

  it('saves the script of your own draft without asking why', async () => {
    const tools = studio();
    await changeFirstLine(tools.api);
    render(<Demos api={tools.api} params={new URLSearchParams('recording=r-tour-1')} />);
    await within(await screen.findByRole('list', { name: 'Kamera' })).findAllByRole('button');
    fireEvent.click(screen.getByRole('button', { name: /^Steg 2,/ }));
    fireEvent.change(screen.getByLabelText('Vist tekst'), {
      target: { value: 'En ny replikk to.' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Lagre dreieboken' }));

    expect(await screen.findByText(/Dreieboken er lagret/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(tools.writes().at(-1)).toMatchObject({
      method: 'PUT',
      reason: 'Endret eget utkast av demoen',
    });
  });

  it('records a silent draft of your changed storyboard without asking', async () => {
    const tools = studio();
    await changeFirstLine(tools.api);
    render(<Demos api={tools.api} params={new URLSearchParams('recording=r-tour-1')} />);
    await within(await screen.findByRole('list', { name: 'Kamera' })).findAllByRole('button');

    fireEvent.click(screen.getByRole('button', { name: 'Ta stille opptak' }));
    await waitFor(() =>
      expect(tools.writes().at(-1)).toMatchObject({
        path: '/operator/demos/portal-tour/recordings',
        reason: 'Stille opptak av eget utkast',
        body: { upTo: 4 },
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sends your own silent recording once however often its button is pressed while it is sent', async () => {
    const tools = studio();
    await changeFirstLine(tools.api);
    render(<Demos api={tools.api} params={new URLSearchParams('recording=r-tour-1')} />);
    await within(await screen.findByRole('list', { name: 'Kamera' })).findAllByRole('button');
    const before = tools.writes().length;

    const button = screen.getByRole('button', { name: 'Ta stille opptak' });
    fireEvent.click(button);
    fireEvent.click(button);

    await screen.findByText('Lagt i kø. Fremdriften vises her.');
    expect(
      tools
        .writes()
        .slice(before)
        .filter((w) => w.path.endsWith('/recordings')),
    ).toHaveLength(1);
  });

  it("asks why before undoing a change from Claude Code on someone else's demo, and saves with that reason", async () => {
    let actor = 'operator:Kari Nordmann';
    const tools = studio('job', exampleDemoData(), 'model', () => actor);
    const demo = await tools.api.demo('portal-tour');
    await tools.api.saveDemo(
      'portal-tour',
      specOnly({
        ...demo,
        steps: demo.steps.map((s, i) => (i === 0 ? { ...s, say: 'Fra Claude.' } : s)),
      }),
      'Fra Claude: kortere start',
      demo.version,
    );
    actor = 'operator:Lise Dahl';
    await openFilm(tools.api);

    fireEvent.click(screen.getByRole('button', { name: 'Angre' }));
    await confirmWithReason('Angre', 'tilbake til starten vi hadde');

    await waitFor(() =>
      expect(tools.writes().at(-1)).toMatchObject({
        method: 'PUT',
        reason: 'tilbake til starten vi hadde',
      }),
    );
  });

  it('retakes a step of a silent recording while a claim has no source', async () => {
    const data = exampleDemoData();
    const tools = studio('job', {
      ...data,
      recordings: data.recordings.map((r) => (r.id === 'r-tour-1' ? { ...r, narrated: false } : r)),
    });
    const demo = await tools.api.demo('portal-tour');
    await tools.api.saveDemo(
      'portal-tour',
      specOnly({ ...demo, claims: [{ text: 'Svarer på ett sekund.' }] }),
      'en påstand uten kilde',
      demo.version,
    );
    render(<Demos api={tools.api} params={new URLSearchParams('recording=r-tour-1')} />);
    await within(await screen.findByRole('list', { name: 'Kamera' })).findAllByRole('button');
    fireEvent.click(screen.getByRole('button', { name: /^Steg 1,/ }));

    expect(screen.getByRole('button', { name: 'Ta opp dette steget' })).toBeTruthy();
  });

  it('records your own approved film from the priced button without asking, with the amount and cap as the reason', async () => {
    const tools = studio();
    await changeFirstLine(tools.api);
    await tools.api.approveStoryboard('portal-tour', 'godkjent i testen', 2);
    render(<Demos api={tools.api} params={new URLSearchParams('recording=r-tour-1')} />);
    await within(await screen.findByRole('list', { name: 'Kamera' })).findAllByRole('button');

    fireEvent.click(
      screen.getByRole('button', { name: /^Lag filmen, ca\. .* USD \(grense \d+ USD\)$/ }),
    );

    await waitFor(() =>
      expect(tools.writes().at(-1)).toMatchObject({
        path: '/operator/demos/portal-tour/recordings',
        reason: expect.stringMatching(/^Godkjente filmen, ca\. .* USD, grense \d+ USD$/),
        body: { costCapUsd: expect.any(Number) },
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  const saveAs = async (
    api: ReturnType<typeof studio>['api'],
    change: (
      demo: Awaited<ReturnType<typeof api.demo>>,
    ) => Partial<Awaited<ReturnType<typeof api.demo>>>,
    reason = 'endret i testen',
  ) => {
    const demo = await api.demo('portal-tour');
    const saved = await api.saveDemo(
      'portal-tour',
      specOnly({ ...demo, ...change(demo) }),
      reason,
      demo.version,
    );
    await api.approveStoryboard('portal-tour', 'godkjent i testen', saved.version);
  };
  const openFilm = async (api: ReturnType<typeof studio>['api']) => {
    render(<Demos api={api} params={new URLSearchParams('recording=r-tour-1')} />);
    await within(await screen.findByRole('list', { name: 'Kamera' })).findAllByRole('button');
  };

  it('keeps the voiced film back while a claim has no source', async () => {
    const tools = studio();
    await saveAs(tools.api, () => ({ claims: [{ text: 'Svarer på ett sekund.' }] }));
    await openFilm(tools.api);

    expect(screen.getByText('Mangler kilde: 1')).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: /^Lag filmen, ca\. .* USD \(grense \d+ USD\)$/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('asks to make the film again, at its price, when the number of steps changed since the film', async () => {
    const tools = studio();
    await saveAs(tools.api, (demo) => ({ steps: [...demo.steps, { say: 'Et steg til.' }] }));
    await openFilm(tools.api);

    expect(
      screen.getByRole('button', { name: /^Lag filmen på nytt, ca\. .* USD \(grense \d+ USD\)$/ }),
    ).toBeTruthy();
  });

  it('marks a version from Claude Code and undoes it to the version before', async () => {
    const tools = studio();
    await saveAs(
      tools.api,
      (demo) => ({ steps: demo.steps.map((s, i) => (i === 0 ? { ...s, say: 'Fra Claude.' } : s)) }),
      'Fra Claude: kortere start',
    );
    await openFilm(tools.api);

    expect(screen.getByText('Fra Claude Code')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Angre' }));

    await waitFor(() =>
      expect(tools.writes().at(-1)).toMatchObject({
        method: 'PUT',
        reason: 'Angret endringen fra Claude Code',
        ifMatch: '2',
      }),
    );
    expect((tools.writes().at(-1)?.body as { steps: { say: string }[] }).steps[0]?.say).toBe(
      'Portalen er der en virksomhet lager og følger tjenestene sine.',
    );
  });

  it('shows the progress from storyboard to silent recording to film, and goes back to the storyboard after a change', async () => {
    const tools = studio();
    await openFilm(tools.api);
    const progress = () =>
      within(screen.getByRole('list', { name: 'Fremdrift' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent);
    expect(progress()).toEqual([
      'Dreiebok, ferdig',
      'Stille opptak, ferdig',
      'Film med stemme, ferdig',
    ]);
    cleanup();

    await changeFirstLine(tools.api);
    await openFilm(tools.api);
    expect(progress()).toEqual(['Dreiebok, nå', 'Stille opptak', 'Film med stemme']);
  });

  it('saves the style chosen in the film inspector as the film style', async () => {
    const tools = studio();
    await changeFirstLine(tools.api);
    await openFilm(tools.api);

    const walkthrough = screen.getByRole('button', { name: 'Gjennomgang' });
    expect(walkthrough.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(walkthrough);
    expect(walkthrough.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Lagre dreieboken' }));

    await waitFor(() =>
      expect(tools.writes().at(-1)).toMatchObject({
        method: 'PUT',
        reason: 'Endret eget utkast av demoen',
        body: { style: 'walkthrough' },
      }),
    );
    expect(tools.writes().at(-1)?.body).not.toHaveProperty('look');
  });

  it('offers chapter music and the card sound only on a chapter, never on a step', async () => {
    const tools = studio();
    await openFilm(tools.api);
    fireEvent.click(screen.getByRole('button', { name: /^Steg 2,/ }));

    expect(screen.getByLabelText('Lydeffekt')).toBeTruthy();
    expect(screen.queryByLabelText('Musikk i kapittelet')).toBeNull();
    expect(screen.queryByLabelText('Lydeffekt ved kortet')).toBeNull();
  });

  it('saves a held picture and a sound effect set in the step inspector with the draft', async () => {
    const tools = studio();
    await changeFirstLine(tools.api);
    await openFilm(tools.api);
    fireEvent.click(screen.getByRole('button', { name: /^Steg 2,/ }));

    expect((screen.getByLabelText('Lydeffekt') as HTMLSelectElement).value).toBe('');
    fireEvent.click(screen.getByLabelText('Hold bildet'));
    fireEvent.change(screen.getByLabelText('Lydeffekt'), { target: { value: 'pop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre dreieboken' }));

    await waitFor(() => expect(tools.writes().at(-1)?.method).toBe('PUT'));
    const steps = tools.writes().at(-1)?.body.steps as Record<string, unknown>[];
    expect(steps[1]).toMatchObject({ still: true, effect: 'pop' });
    expect(steps[0]).not.toHaveProperty('still');
    expect(steps[0]).not.toHaveProperty('effect');
  });

  it('leads from a claim without a source to its step, and saves the source given there', async () => {
    const tools = studio();
    await saveAs(tools.api, () => ({ claims: [{ text: 'lager og følger tjenestene' }] }));
    await openFilm(tools.api);

    const line = screen
      .getByRole('textbox', { name: 'Replikk, steg 1' })
      .closest('.script-line') as HTMLElement;
    expect(within(line).getByText('Mangler kilde')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Vis steg 1' }));
    expect(screen.getByRole('heading', { name: 'Steg 1' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Kilde'), {
      target: { value: 'https://docs.example/portalen' },
    });
    expect(within(line).queryByText('Mangler kilde')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lagre dreieboken' }));

    await waitFor(() =>
      expect(tools.writes().at(-1)).toMatchObject({
        method: 'PUT',
        body: {
          claims: [{ text: 'lager og følger tjenestene', source: 'https://docs.example/portalen' }],
        },
      }),
    );
  });

  it("queues the director's edit of your own film from the priced button without asking, with the amount and cap as the reason", async () => {
    const tools = studio();
    await changeFirstLine(tools.api);
    await openFilm(tools.api);
    const plan = await askDirector('Kortere pauser');

    fireEvent.click(
      within(plan).getByRole('button', { name: /^Lag utgave 2, ca\. .* USD \(grense 1 USD\)$/ }),
    );

    await waitFor(() =>
      expect(tools.writes().at(-1)).toMatchObject({
        path: '/operator/demos/portal-tour/recordings',
        reason: expect.stringMatching(/^Utgave 2 fra regissøren, ca\. .* USD, grense 1 USD$/),
        body: { editOf: 'r-tour-1', instruction: 'Kortere pauser', costCapUsd: 1 },
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the clicks of a step as words in the inspector, with the commands under «Avansert», and goes back to the film by its crumb', async () => {
    const tools = studio();
    await openFilm(tools.api);
    fireEvent.click(screen.getByRole('button', { name: /^Steg 2,/ }));

    const clicks = screen
      .getByRole('heading', { name: 'Klikk' })
      .closest('.insp-section') as HTMLElement;
    expect(within(clicks).getAllByRole('listitem')).toHaveLength(2);
    expect(within(clicks).getByText('Avansert')).toBeTruthy();
    expect(clicks.querySelector('pre')?.textContent).toMatch(/--name/);

    fireEvent.click(screen.getByRole('button', { name: 'Filmen' }));
    expect(screen.getByRole('heading', { name: 'Filmen', level: 2 })).toBeTruthy();
  });

  it('shows the clicks of a step as words, with the commands under «Avansert»', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('edit=tracing')} />);

    const step = (await screen.findAllByRole('listitem')).find((li) =>
      li.textContent?.includes('lenken med navnet'),
    ) as HTMLElement;
    expect(step.querySelector('.demo-step-clicks')?.textContent).toMatch(/lenken med navnet/);
    expect(step.querySelector('details textarea')?.textContent).toMatch(/--name/);
    expect(within(step).getByText('Avansert')).toBeTruthy();
  });

  it('shows a plain message, not the raw error, when a save of your own fails', () => {
    const t = translator('nb');
    expect(failureText(new TypeError('Failed to fetch'), t)).toBe('Kunne ikke lagre.');
    expect(failureText(new DialogError('Demoen er endret av en annen.'), t)).toBe(
      'Demoen er endret av en annen.',
    );
  });

  it('refuses a retake of every step while the storyboard is not approved, like a full recording', async () => {
    const tools = studio();
    await changeFirstLine(tools.api);

    await expect(
      tools.api.requestRetake('portal-tour', 'tar om alle stegene', 'r-tour-1', [1, 2, 3, 4]),
    ).rejects.toMatchObject({
      status: 409,
      problem: { type: 'urn:genai:problem:storyboard-not-approved' },
    });
    await expect(
      tools.api.requestRetake('portal-tour', 'tar om ett steg', 'r-tour-1', [2]),
    ).resolves.toMatchObject({ retakeSteps: [2] });
  });

  it('says the storyboard changed or a claim lacks a source, not that a recording is open, when the API refuses', async () => {
    const t = translator('nb');
    const refused = (type: string) => () =>
      Promise.reject(new ApiError(409, { type, title: 'refused', status: 409 }));

    await expect(queueing(t, refused('urn:genai:problem:storyboard-not-approved'))).rejects.toThrow(
      'Dreieboken er endret siden det stille opptaket.',
    );
    await expect(queueing(t, refused('urn:genai:problem:claim-without-source'))).rejects.toThrow(
      'Påstander mangler kilde.',
    );
    await expect(queueing(t, refused('urn:genai:problem:recording-open'))).rejects.toThrow(
      'Demoen har et opptak som ikke er ferdig.',
    );
  });
});
