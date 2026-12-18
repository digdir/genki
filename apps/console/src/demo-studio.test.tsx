// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { demoBriefMaxChars } from '@genai/contracts';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  ApiError,
  createApiClient,
  type ApiClient,
  type DirectorMessage,
  type DirectorReply,
  type LinePreview,
} from './api';
import { Demos } from './screens/Demos';
import { commandLine, describeCommand, parseCommands } from './screens/demos/commands';
import { demosMock, exampleDemoData } from './screens/demos/mock';
import { failureText, queueing, ServiceAppPicker, specOnly } from './screens/demos/shared';
import { briefProblem, draftErrorLines } from './screens/demos/Studio';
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
      const reply = await routes(
        path,
        method,
        reason && reason.length >= 10 ? reason : null,
        body,
        headers.get('if-match'),
      );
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

const fresh = async (api: ReturnType<typeof studio>['api']) => {
  await api.saveDemo(
    'byggesak',
    {
      title: 'Byggesak på ett minutt',
      description: '',
      audience: [],
      language: 'nb-NO',
      voice: 'nb-NO-PernilleNeural',
      app: 'portal',
      path: '/#/',
      steps: [
        { say: 'Byggesak-veilederen svarer innbyggere om byggesaker.' },
        { say: 'Vi spør hva som trengs for en garasje.' },
      ],
    },
    'ny film til testen',
    0,
  );
};

const card = (n: number) => screen.getByRole('article', { name: `Scene ${n}` });

const progress = () =>
  within(screen.getByRole('list', { name: 'Fremdrift' }))
    .getAllByRole('listitem')
    .map((li) => li.textContent);

describe('the demo library', () => {
  it('shows a demo being recorded with its progress and leads to the studio to follow it', async () => {
    const { api } = studio();
    render(<Demos api={api} />);

    const card = (
      await screen.findByRole('link', { name: 'Klarspråk for saksbehandlere' })
    ).closest('li') as HTMLElement;

    expect(within(card).getByText('Tas opp')).toBeTruthy();
    expect(within(card).getByText(/Opptak pågår, steg 1 av 3/)).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Følg opptaket' }).getAttribute('href')).toBe(
      '#/demos?demo=klarsprak',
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
      .replace(
        /( {2}- (?:id: [^\n]*\n {4})?say: [^\n]*\n)/,
        '$1    chapter: Hva er Genki\n    focus: [role, table]\n',
      );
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
      .replace(
        /( {2}- (?:id: [^\n]*\n {4})?say: [^\n]*\n)/,
        '$1    spoken:\n      elevenlabs: Genn-ki\n',
      );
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
        /( {2}- (?:id: [^\n]*\n {4})?say: [^\n]*\n)/,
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
    render(<Demos api={api} params={new URLSearchParams('new=1&advanced=1')} />);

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

  it('says an org number has 9 digits and how many it got, not the help text again', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('settings=1')} />);
    const field = await screen.findByLabelText(/Testvirksomhet/);

    fireEvent.change(field, { target: { value: '12345678' } });
    expect(screen.getByText('Et org.nr. har 9 sifre, dette har 8.')).toBeTruthy();

    fireEvent.change(field, { target: { value: '12345678a' } });
    expect(screen.getByText('Et org.nr. har bare sifre.')).toBeTruthy();

    fireEvent.change(field, { target: { value: '991 825 827' } });
    expect((field as HTMLInputElement).value).toBe('991825827');
    expect(screen.queryByText(/Et org\.nr\. har/)).toBeNull();
  });
});

describe('the service picker', () => {
  const picker = (apps: Awaited<ReturnType<ApiClient['demoServiceApps']>>) => {
    const api = { demoServiceApps: () => Promise.resolve(apps) } as unknown as ApiClient;
    render(
      <ServiceAppPicker api={api} id="service" value={undefined} onChange={() => undefined} />,
    );
  };

  it('links to the demo settings when no test organisation is chosen', async () => {
    picker({ tenant: null, signIn: true, data: [] });

    const link = await screen.findByRole('link', {
      name: 'Velg testvirksomheten i innstillingene først.',
    });
    expect(link.getAttribute('href')).toBe('#/demos?settings=1');
  });

  it('tells two services with the same name apart by their id', async () => {
    const app = {
      name: 'Kunnskapsassistenten',
      origin: 'https://x.apps.genki.digdir.cloud',
      environment: 'prod',
    };
    picker({
      tenant: '991825827',
      signIn: true,
      data: [
        { ...app, service: 'ka', hostname: 'ka.apps.genki.digdir.cloud' },
        { ...app, service: 'ka-test', hostname: 'ka-test.apps.genki.digdir.cloud' },
      ],
    });

    expect(await screen.findByRole('option', { name: 'Kunnskapsassistenten (ka)' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Kunnskapsassistenten (ka-test)' })).toBeTruthy();
  });
});

describe('the scheduled recorder', () => {
  it('lets a recording be queued and says the recorder picks it up within about five minutes', async () => {
    const { api } = studio('scheduled');
    const { unmount } = render(<Demos api={api} />);

    await fresh(api);
    unmount();
    render(<Demos api={api} demo="byggesak" />);
    fireEvent.click(await screen.findByRole('button', { name: /^Ta opp filmen · ca\. .* USD$/ }));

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
      ['open', 'https://portal.genki.digdir.cloud/#/playground'],
    ])
      expect(parseCommands(commandLine(command))).toEqual({ ok: true, commands: [command] });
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

describe('recording rules', () => {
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
      'Scenene ble endret mens opptaket startet.',
    );
    await expect(queueing(t, refused('urn:genai:problem:claim-without-source'))).rejects.toThrow(
      'Påstander mangler kilde.',
    );
    await expect(queueing(t, refused('urn:genai:problem:recording-open'))).rejects.toThrow(
      'Demoen har et opptak som ikke er ferdig.',
    );
  });
});

describe('a new film from an idea', () => {
  it('sends the idea with the length and app picked as chips, saves the scenes and opens them in the studio', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);

    fireEvent.click(await screen.findByRole('button', { name: '2 min' }));
    fireEvent.click(screen.getByRole('button', { name: 'Konsollen' }));
    expect(screen.getByRole('button', { name: '2 min' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByLabelText('Melding til regissøren'), {
      target: { value: 'Vis hvordan sporingen virker' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(window.location.hash).toMatch(/^#\/demos\?demo=/));
    const [draft, save] = writes();
    expect(draft).toMatchObject({ path: '/operator/demo-drafts' });
    expect(String(draft?.body.description)).toContain('120 sekunder');
    expect(draft?.body).toMatchObject({ app: 'console', minutes: 2 });
    expect(save).toMatchObject({
      method: 'PUT',
      reason: 'Ny film fra en idé i studioet',
      body: { app: 'console' },
    });
  });

  it("films a service's app on the hostname it shows, for the service picked", async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Tjenestens app' }));
    fireEvent.change(await screen.findByLabelText('Tjeneste'), {
      target: { value: 'kunnskapsassistenten' },
    });
    expect(
      (await screen.findAllByText('Tas opp på kunnskap.apps.genki.digdir.cloud')).length,
    ).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText('Melding til regissøren'), {
      target: { value: 'Vis hvordan assistenten svarer med kilder' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(window.location.hash).toMatch(/^#\/demos\?demo=/));
    const [draft, save] = writes();
    expect(draft?.body).toMatchObject({ app: 'service-app', service: 'kunnskapsassistenten' });
    expect(save?.body).toMatchObject({
      app: 'service-app',
      service: 'kunnskapsassistenten',
      path: '/',
    });
  });

  it('offers 3 and 5 minute films and asks the writer for that many minutes', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);

    fireEvent.click(await screen.findByRole('button', { name: '3 min' }));
    fireEvent.click(screen.getByRole('button', { name: '5 min' }));
    fireEvent.change(screen.getByLabelText('Melding til regissøren'), {
      target: { value: 'Vis hele plattformen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(writes()[0]).toBeDefined());
    expect(writes()[0]?.body).toMatchObject({ minutes: 5, app: 'portal' });
    expect(String(writes()[0]?.body.description)).toContain('300 sekunder');
  });

  it('picks no length by default, so the brief decides how long the film is', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);

    await screen.findByRole('button', { name: '3 min' });
    for (const name of ['30 s', '1 min', '2 min', '3 min', '5 min'])
      expect(screen.getByRole('button', { name }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.change(screen.getByLabelText('Melding til regissøren'), {
      target: { value: 'Vis hele plattformen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(writes()[0]).toBeDefined());
    expect(writes()[0]?.body).not.toHaveProperty('minutes');
    expect(String(writes()[0]?.body.description)).toBe('Vis hele plattformen');
  });

  it('takes a picked length off again when its chip is pressed a second time', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);

    fireEvent.click(await screen.findByRole('button', { name: '3 min' }));
    expect(screen.getByRole('button', { name: '3 min' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '3 min' }));
    expect(screen.getByRole('button', { name: '3 min' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    fireEvent.change(screen.getByLabelText('Melding til regissøren'), {
      target: { value: 'Vis hele plattformen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(writes()[0]).toBeDefined());
    expect(writes()[0]?.body).not.toHaveProperty('minutes');
    expect(String(writes()[0]?.body.description)).not.toContain('Lengde');
  });

  it('counts the characters near the limit and will not send a brief the director cannot take', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);
    const box = await screen.findByLabelText('Melding til regissøren');
    const room = demoBriefMaxChars;

    fireEvent.change(box, { target: { value: 'a'.repeat(room + 1) } });
    expect(screen.getByText(/tegn\. Gjør meldingen kortere for å sende den\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(writes()).toEqual([]);

    fireEvent.change(box, { target: { value: 'a'.repeat(room) } });
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(writes()[0]).toBeDefined());
    expect(String(writes()[0]?.body.description)).toHaveLength(demoBriefMaxChars);
  });

  it('says plainly why the director refused a brief, not just to try again', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);
    const key = ['sk', 'Q2x9Lm4Rt7Vb1Nz8Kp3W'].join('_');

    fireEvent.change(await screen.findByLabelText('Melding til regissøren'), {
      target: { value: `Bruk ${key} i filmen` },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(
      await screen.findByText(
        'Meldingen ser ut til å inneholde en nøkkel eller et token. Fjern det og send på nytt.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Kunne ikke lage steg. Prøv igjen.')).toBeNull();
  });

  it('names the limit when the API says a brief is too long', () => {
    const t = translator('nb');
    const tooBig = new ApiError(400, {
      type: 'about:blank',
      title: 'Bad request',
      status: 400,
      errors: [{ path: 'description', message: 'Too big' }],
    });
    const over = 'a'.repeat(demoBriefMaxChars + 1);

    expect(briefProblem(t, String, tooBig, over, 'studio.draftFailed')).toBe(
      `Meldingen er for lang. Regissøren tar høyst ${demoBriefMaxChars} tegn.`,
    );
    expect(briefProblem(t, String, new Error('x'), 'kort', 'studio.draftFailed')).toBe(
      'Kunne ikke lage steg. Prøv igjen.',
    );
  });

  it('names the scene and the rule of each error when the draft broke the rules, never the API English', () => {
    const t = translator('nb');

    expect(
      draftErrorLines(t, [
        {
          path: 'steps.2.scene.columns.0.items.1.cue',
          message: 'a cue word is a word the step says, and "avtaler" is not',
        },
        { path: 'steps.0.page', message: 'not a screen of the demo app' },
        { path: 'steps.0.page', message: 'not a screen of the demo app' },
        { path: 'intro', message: 'a draft has no links' },
        { path: 'steps.11.say', message: 'Too big: expected string to have <=1000 characters' },
        { path: 'steps.4.scene', message: 'Invalid input' },
      ]),
    ).toEqual([
      'Scene 3: et punkt vises på «avtaler», et ord replikken ikke sier',
      'Scene 1: viser en skjerm appen ikke har',
      'Filmen: har en lenke',
      'Scene 12: har en tekst som er for lang',
      'Scene 5: følger ikke formatet for en film',
    ]);
  });

  it('reads the rules of a draft from the bokmål errors the API sends a Norwegian console', () => {
    expect(
      draftErrorLines(translator('nb'), [
        {
          path: 'steps.1.scene.items.0.cue',
          message: 'et stikkord er et ord steget sier, og "avtaler" er ikke det',
        },
        { path: 'steps.0.page', message: 'ikke en skjerm i demoappen' },
        { path: 'steps.0.keep', message: 'ikke et steg i den lagrede demoen' },
        { path: 'outro', message: 'et utkast har ingen lenker' },
      ]),
    ).toEqual([
      'Scene 2: et punkt vises på «avtaler», et ord replikken ikke sier',
      'Scene 1: viser en skjerm appen ikke har',
      'Scene 1: bygger på en scene filmen ikke har',
      'Filmen: har en lenke',
    ]);
  });

  it('shows at most six lines of draft errors, the last saying how many more', () => {
    const errors = Array.from({ length: 9 }, (_, i) => ({
      path: `steps.${i}.page`,
      message: 'not a screen of the demo app',
    }));

    const lines = draftErrorLines(translator('en'), errors);

    expect(lines).toHaveLength(6);
    expect(lines.at(-1)).toBe('and 4 more');
  });

  it('shows the plain catalogue text for an unrecognised refusal, never the API English message', () => {
    const refused = new ApiError(400, {
      type: 'about:blank',
      title: 'Bad request',
      status: 400,
      errors: [{ path: 'description', message: 'Too big' }],
    });

    expect(briefProblem(translator('nb'), String, refused, 'kort', 'studio.draftFailed')).toBe(
      'Regissøren kunne ikke ta imot meldingen. Se over den og send på nytt.',
    );
  });

  it('shows the path at Idé with no stage done, and the chat beside an empty board', async () => {
    const { api } = studio();
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);

    await screen.findByText('Scenene kommer her');
    expect(progress()).toEqual(['Idé, nå', 'Scener', 'Opptak', 'Film']);
    expect(screen.getByRole('heading', { name: 'Regissør' })).toBeTruthy();
  });
});

describe('the scenes of a film', () => {
  it('shows each scene as a card with its number, title, length, line and status', async () => {
    const { api } = studio();
    await fresh(api);
    render(<Demos api={api} demo="byggesak" />);

    await screen.findByRole('article', { name: 'Scene 2' });
    expect(progress()).toEqual(['Idé, ferdig', 'Scener, nå', 'Opptak', 'Film']);
    expect((within(card(2)).getByLabelText('Replikk, scene 2') as HTMLTextAreaElement).value).toBe(
      'Vi spør hva som trengs for en garasje.',
    );
    expect(within(card(2)).getByText('Ikke tatt opp')).toBeTruthy();
    expect(within(card(2)).getByText('0:07')).toBeTruthy();
  });

  it('records the film from one priced button that approves the scenes and the cost, with no dialog', async () => {
    const { api, writes } = studio();
    await fresh(api);
    render(<Demos api={api} demo="byggesak" />);

    const button = await screen.findByRole('button', { name: /^Ta opp filmen · ca\. .* USD$/ });
    const cap = Number(/Grense (\d+) USD/.exec(button.getAttribute('title') ?? '')?.[1]);
    fireEvent.click(button);

    await waitFor(() => expect(writes().length).toBe(3));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes().slice(1)).toMatchObject([
      { method: 'POST', path: '/operator/demos/byggesak/storyboard' },
      {
        method: 'POST',
        path: '/operator/demos/byggesak/recordings',
        body: { costCapUsd: cap },
        reason: expect.stringMatching(/^Godkjente scenene og filmen/),
      },
    ]);
  });

  it('shows the progress of a recording on each card and in the header, in the studio', async () => {
    const { api } = studio();
    render(<Demos api={api} demo="klarsprak" />);

    const header = await screen.findByRole('button', { name: 'Tas opp · scene 2 av 3' });
    expect((header as HTMLButtonElement).disabled).toBe(true);
    expect(progress()).toEqual(['Idé, ferdig', 'Scener, ferdig', 'Opptak, nå', 'Film']);
    expect(
      [1, 2, 3].map((n) => within(card(n)).getByText(/^(Tatt opp|Tas opp|Venter)$/).textContent),
    ).toEqual(['Tatt opp', 'Tas opp', 'Venter']);
    expect(window.location.hash).toBe('');
  });

  it('points at the demos workflow and offers no recording where recordings are not made by a job', async () => {
    const { api } = studio('workflow');
    render(<Demos api={api} demo="portal-tour" />);

    expect(await screen.findByText(/Opptak gjøres med arbeidsflyten demos i GitHub/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Ta opp filmen/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Del' })).toBeNull();
  });

  it('links a failed recording to what failed', async () => {
    const { api } = studio();
    render(<Demos api={api} demo="tracing" />);

    expect(
      (await screen.findByRole('link', { name: 'Se hva som feilet' })).getAttribute('href'),
    ).toBe('#/demos?recording=r-tracing-2');
    expect(screen.getAllByText('Opptaket stoppet i scene 4.').length).toBeGreaterThan(0);
  });
});

describe('recording the film again', () => {
  it('offers the whole film again at Film when the scenes no longer match the film', async () => {
    const { api, writes } = studio();
    const demo = await api.demo('portal-tour');
    await api.saveDemo(
      'portal-tour',
      specOnly({ ...demo, steps: [...demo.steps, { say: 'En ny avslutning.' }] }),
      'la til en scene',
      demo.version,
    );
    render(<Demos api={api} demo="portal-tour" />);

    fireEvent.click(
      await screen.findByRole('button', { name: /^Ta opp hele filmen · ca\. .* USD$/ }),
    );

    await waitFor(() =>
      expect(writes().at(-1)).toMatchObject({
        path: '/operator/demos/portal-tour/recordings',
        body: { costCapUsd: expect.any(Number) },
      }),
    );
  });
});

describe('a new film from an idea, saved', () => {
  it('saves under the next free address when the first is taken, within the length an id may have', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);
    const long = 'Vis ' + 'veldig '.repeat(12) + 'lang tittel';
    fireEvent.change(await screen.findByLabelText('Melding til regissøren'), {
      target: { value: long },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/demos\?demo=/));
    const first = String(writes()[1]?.path).split('/').at(-1) ?? '';

    window.location.hash = '';
    cleanup();
    render(<Demos api={api} params={new URLSearchParams('new=1')} />);
    fireEvent.change(await screen.findByLabelText('Melding til regissøren'), {
      target: { value: long },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(window.location.hash).toContain(`demo=${first}-2`));
    expect(`${first}-2`).toMatch(/^[a-z0-9][a-z0-9-]{0,62}$/);
  });
});

describe('changing a line in place', () => {
  const edit = async (n: number, say: string) => {
    const box = within(await screen.findByRole('article', { name: `Scene ${n}` })).getByLabelText(
      `Replikk, scene ${n}`,
    );
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: say } });
    fireEvent.blur(box);
  };

  it('saves the line of that scene alone, over the version of the scene', async () => {
    const { api, writes } = studio();
    const tag = (await api.demo('portal-tour')).steps[1]?.version;
    render(<Demos api={api} demo="portal-tour" />);

    await edit(2, 'Tjenester viser alt du har laget.');

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({
      method: 'PATCH',
      path: '/operator/demos/portal-tour/scenes/s2',
      ifMatch: tag,
      reason: 'Endret replikken i scene 2',
      body: { say: 'Tjenester viser alt du har laget.' },
    });
    expect(await within(card(2)).findByText('Endret')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ta om 1 scene' })).toBeTruthy();
  });

  it('says the scene was changed by someone else when the API answers 409, and saves nothing over it', async () => {
    const { api, writes } = studio();
    const tag = (await api.demo('portal-tour')).steps[1]?.version ?? '';
    render(<Demos api={api} demo="portal-tour" />);
    await screen.findByRole('article', { name: 'Scene 2' });
    await api.saveScene(
      'portal-tour',
      's2',
      { say: 'Noen andre skrev dette.' },
      'endret av en annen',
      tag,
    );

    await edit(2, 'Tjenester viser alt du har laget.');

    expect(await screen.findByText(/Noen andre har lagret demoen/)).toBeTruthy();
    expect(writes().at(-1)).toMatchObject({ method: 'PATCH', ifMatch: tag });
    expect((await api.demo('portal-tour')).steps[1]?.say).toBe('Noen andre skrev dette.');
  });

  it('retakes only the changed scene from its card', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="portal-tour" />);
    await edit(2, 'Tjenester viser alt du har laget.');

    fireEvent.click(await within(card(2)).findByRole('button', { name: 'Ta om' }));

    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]).toMatchObject({
      path: '/operator/demos/portal-tour/recordings',
      body: { retakeOf: 'r-tour-1', retakeSteps: [2] },
    });
  });

  it('prices the retake of a scene read by a paid voice and sends the cap it approves', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="genki-walkthrough" />);
    await edit(2, 'Plattformen samler alt på ett sted.');

    const retake = await within(card(2)).findByRole('button', { name: /^Ta om · .* USD$/ });
    expect(screen.getByRole('button', { name: /^Ta om 1 scene · ca\. .* USD$/ })).toBeTruthy();
    fireEvent.click(retake);

    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]).toMatchObject({
      body: { retakeSteps: [2], costCapUsd: expect.any(Number) },
    });
  });

  it('undoes a changed line back to what the film says', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="portal-tour" />);
    await edit(2, 'Tjenester viser alt du har laget.');

    fireEvent.click(await within(card(2)).findByRole('button', { name: 'Angre' }));

    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]).toMatchObject({
      method: 'PATCH',
      path: '/operator/demos/portal-tour/scenes/s2',
      body: { say: 'Tjenester viser alt virksomheten har laget.' },
    });
  });

  it('asks for a free preview of a line, follows it until it is ready and fetches its audio', async () => {
    const { api, sent } = studio();
    render(<Demos api={api} demo="portal-tour" />);

    fireEvent.click(
      within(await screen.findByRole('article', { name: 'Scene 3' })).getByRole('button', {
        name: 'Lytt',
      }),
    );

    await waitFor(
      () => expect(sent.some((s) => /\/demo-line-previews\/lp-1\/audio$/.test(s.path))).toBe(true),
      { timeout: 4000 },
    );
    expect(sent.find((s) => s.path.endsWith('/preview-line'))).toMatchObject({
      method: 'POST',
      path: '/operator/demos/portal-tour/scenes/s3/preview-line',
      reason: 'Lyttet til replikken i scene 3',
      body: { say: 'Datasett er kunnskapen tjenestene svarer fra.' },
    });
    expect(sent.find((s) => s.path.endsWith('/preview-line'))?.body).not.toHaveProperty(
      'costCapUsd',
    );
  });

  it('prices the preview of a line read by a model voice and sends the cap it shows', async () => {
    const { api, sent } = studio();
    render(<Demos api={api} demo="genki-walkthrough" />);

    fireEvent.click(
      within(await screen.findByRole('article', { name: 'Scene 2' })).getByRole('button', {
        name: /^Lytt · ca\. .* USD$/,
      }),
    );

    await waitFor(() =>
      expect(sent.find((s) => s.path.endsWith('/preview-line'))).toMatchObject({
        body: { costCapUsd: expect.any(Number) },
      }),
    );
  });

  it('stops following a line preview once the studio is closed', async () => {
    const { api } = studio();
    let queued: (preview: LinePreview) => void = () => undefined;
    vi.spyOn(api, 'previewLine').mockReturnValue(new Promise((resolve) => (queued = resolve)));
    const polls = vi.spyOn(api, 'linePreview');
    render(<Demos api={api} demo="portal-tour" />);
    const scene = await screen.findByRole('article', { name: 'Scene 3' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());

    fireEvent.click(within(scene).getByRole('button', { name: 'Lytt' }));
    await act(async () =>
      queued({ id: 'lp-1', voice: 'x', text: 'x', status: 'queued', needsApproval: false }),
    );
    expect(vi.getTimerCount()).toBe(1);
    cleanup();
    await vi.runAllTimersAsync();

    expect(polls).not.toHaveBeenCalled();
  });

  it('keeps the scene ids when the whole demo is saved', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="portal-tour" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Digdir · Pernille' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finn', hidden: true }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    const steps = (writes()[0]?.body.steps ?? []) as { id?: string; version?: unknown }[];
    expect(steps.map((s) => s.id)).toEqual(['s1', 's2', 's3', 's4']);
    expect(steps.some((s) => 'version' in s)).toBe(false);
  });
});

describe('the director', () => {
  it('scopes the chat to the clicked scene, with chips for that scene', async () => {
    const { api } = studio();
    render(<Demos api={api} demo="portal-tour" />);

    fireEvent.click(
      within(await screen.findByRole('article', { name: 'Scene 3' })).getByRole('button', {
        name: 'Vis scene 3',
      }),
    );

    expect(screen.getByText(/^Scene 3 · /)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mer formell' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fjern valgt scene' }));
    expect(screen.queryByText(/^Scene 3 · /)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mer formell' })).toBeNull();
  });

  it('sends a message with the scene in scope, keeps the message out of the audit reason, and shows the change, its cost and its run', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="portal-tour" />);
    fireEvent.click(
      within(await screen.findByRole('article', { name: 'Scene 2' })).getByRole('button', {
        name: 'Vis scene 2',
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Kortere' }));

    expect(await screen.findByText(/^Endret scene 2\./)).toBeTruthy();
    expect(writes()[0]).toMatchObject({
      method: 'POST',
      path: '/operator/demos/portal-tour/director',
      reason: 'Ba regissøren om en endring i scene 2',
      body: { message: 'Kortere', sceneId: 's2' },
    });
    const change = within(screen.getByRole('log')).getByRole('button', { name: /^Scene 2/ });
    expect(change.querySelector('del')?.textContent).toBe(
      'Tjenester viser alt virksomheten har laget.',
    );
    expect(screen.getByText('0,01 USD')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Se kjøringen' }).getAttribute('href')).toBe(
      '#/diagnostics?tenant=991825827&task=run-director-1',
    );
    expect(screen.getByText('Kjører på genki')).toBeTruthy();
  });

  it('undoes a change from the director from its change card', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="portal-tour" />);
    fireEvent.change(await screen.findByLabelText('Melding til regissøren'), {
      target: { value: 'Kortere avslutning' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const undo = await within(screen.getByRole('log')).findByRole('button', { name: 'Angre' });

    fireEvent.click(undo);

    expect(await screen.findByText('Angret')).toBeTruthy();
    expect(writes()[1]).toMatchObject({
      method: 'POST',
      path: '/operator/demos/portal-tour/changes/run-director-1/undo',
    });
  });

  it('says plainly that a change can no longer be undone when the API answers 409', async () => {
    const { api } = studio();
    render(<Demos api={api} demo="portal-tour" />);
    fireEvent.change(await screen.findByLabelText('Melding til regissøren'), {
      target: { value: 'Kortere avslutning' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const undo = await within(screen.getByRole('log')).findByRole('button', { name: 'Angre' });
    await api.undoChange('portal-tour', 'run-director-1', 'angret i en annen fane');

    fireEvent.click(undo);

    expect(await screen.findByText(/^Kan ikke angre/)).toBeTruthy();
  });

  it('shows a run the director proposes as a priced button and starts nothing until it is pressed', async () => {
    const { api, writes } = studio();
    await fresh(api);
    render(<Demos api={api} demo="byggesak" />);
    fireEvent.change(await screen.findByLabelText('Melding til regissøren'), {
      target: { value: 'Er den klar?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    const proposal = await within(screen.getByRole('log')).findByRole('button', {
      name: /^Ta opp filmen · ca\. .* USD$/,
    });
    expect(writes().map((w) => w.path)).not.toContain('/operator/demos/byggesak/recordings');
    fireEvent.click(proposal);

    await waitFor(() =>
      expect(writes().at(-1)).toMatchObject({
        path: '/operator/demos/byggesak/recordings',
        body: { costCapUsd: expect.any(Number) },
      }),
    );
  });

  it('offers the retake the director proposes for a free voice without a price, and sends no cap', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="portal-tour" />);
    fireEvent.change(await screen.findByLabelText('Melding til regissøren'), {
      target: { value: 'Kortere avslutning' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    fireEvent.click(
      await within(screen.getByRole('log')).findByRole('button', { name: 'Ta om 1 scene' }),
    );

    await waitFor(() =>
      expect(writes().at(-1)).toMatchObject({
        path: '/operator/demos/portal-tour/recordings',
        body: { retakeSteps: [4] },
      }),
    );
    expect(writes().at(-1)?.body).not.toHaveProperty('costCapUsd');
  });

  const reply = (over: Partial<DirectorReply> = {}): DirectorReply => ({
    threadId: 't',
    reply: 'Ferdig.',
    changes: [],
    skipped: [],
    proposals: [],
    runId: 'run-x',
    usage: { inputTokens: 1, outputTokens: 1 },
    costUsd: 0.01,
    costNok: 0.1,
    demoVersion: 1,
    ...over,
  });

  const directorSays = (
    api: ReturnType<typeof studio>['api'],
    messages: DirectorMessage[],
    answer: DirectorReply = reply(),
  ) => {
    vi.spyOn(api, 'directorThread').mockResolvedValue({
      threadId: 't',
      demoVersion: 1,
      sceneTags: {},
      messages,
    });
    vi.spyOn(api, 'askDirector').mockResolvedValue(answer);
  };

  const said = (id: string, over: Partial<DirectorMessage> = {}): DirectorMessage => ({
    id,
    role: 'director',
    text: 'Ferdig.',
    at: '2026-11-30T10:00:00.000Z',
    runId: 'run-x',
    ...over,
  });

  it.each([
    [
      'says how many director changes were not saved because the scene changed meanwhile',
      { skipped: [{ id: 'c', sceneId: 's2', field: 'say', before: 'a', after: 'b' }] },
      'En endring ble ikke lagret, fordi scenen ble endret i mellomtiden.',
    ],
    [
      'says the director saved nothing when the change broke the rules for the film',
      { refused: [{ path: 'steps', message: 'too long' }] },
      'Regissøren lagret ingenting, fordi endringen brøt reglene for filmen.',
    ],
  ])('%s', async (_name, over, text) => {
    const { api } = studio();
    render(<Demos api={api} demo="portal-tour" />);
    fireEvent.change(await screen.findByLabelText('Melding til regissøren'), {
      target: { value: 'Kortere' },
    });
    directorSays(api, [said('a')], reply(over));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText(text)).toBeTruthy();
  });

  it('names a scene the director removed or added, and a change of other fields without raw values', async () => {
    const { api } = studio();
    directorSays(api, [
      said('a', {
        changes: [
          {
            id: 'c1',
            sceneId: 'gone',
            field: 'step',
            before: { say: 'x' },
            after: null,
            position: 2,
          },
          {
            id: 'c2',
            sceneId: 'new',
            field: 'step',
            before: null,
            after: { say: 'y' },
            position: 3,
          },
          { id: 'c3', sceneId: 's1', field: 'focus', before: ['a'], after: ['role', 'table'] },
        ],
      }),
    ]);
    render(<Demos api={api} demo="portal-tour" />);

    const log = await screen.findByRole('log');
    expect(
      await within(log).findByRole('button', { name: /^Scene 3\s*Scenen er fjernet$/ }),
    ).toBeTruthy();
    expect(
      within(log).getByRole('button', { name: /^Scene 4\s*Scenen er lagt til$/ }),
    ).toBeTruthy();
    expect(within(log).getByRole('button', { name: /^Scene 1\s*Endret oppsettet$/ })).toBeTruthy();
    expect(log.textContent).not.toMatch(/\[|\{/);
  });

  it('offers only the newest proposal of the director, priced as the film is now', async () => {
    const { api } = studio();
    await fresh(api);
    const old = { kind: 'recording' as const, estimateUsd: 0.01, capUsd: 1, reason: 'før' };
    directorSays(api, [
      said('a', { proposals: [old] }),
      said('b', { proposals: [{ ...old, estimateUsd: 0.02 }] }),
    ]);
    render(<Demos api={api} demo="byggesak" />);

    const header = await screen.findByRole('button', { name: /^Ta opp filmen · ca\. .* USD$/ });
    const offered = await within(screen.getByRole('log')).findAllByRole('button', {
      name: /^Ta opp filmen/,
    });
    expect(offered).toHaveLength(1);
    expect(offered[0]?.textContent).toBe(header.textContent);
  });

  it('starts a silent trial the director proposes without a cap, only when pressed', async () => {
    const { api, writes } = studio();
    await fresh(api);
    directorSays(api, [
      said('a', {
        proposals: [{ kind: 'recording', silent: true, estimateUsd: 0, capUsd: 1, reason: 'prøv' }],
      }),
    ]);
    render(<Demos api={api} demo="byggesak" />);

    fireEvent.click(
      await within(await screen.findByRole('log')).findByRole('button', {
        name: 'Prøv opptaket uten stemme',
      }),
    );

    await waitFor(() =>
      expect(writes().at(-1)).toMatchObject({
        path: '/operator/demos/byggesak/recordings',
        body: { upTo: 2 },
      }),
    );
    expect(writes().at(-1)?.body).not.toHaveProperty('costCapUsd');
  });

  it('says the line is being made while it waits, and plainly when no recorder makes previews', async () => {
    const { api } = studio();
    let refuse: (error: unknown) => void = () => undefined;
    vi.spyOn(api, 'previewLine').mockReturnValue(
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
    );
    render(<Demos api={api} demo="portal-tour" />);
    const scene = await screen.findByRole('article', { name: 'Scene 3' });

    fireEvent.click(within(scene).getByRole('button', { name: 'Lytt' }));
    expect(await within(scene).findByRole('button', { name: 'Lager lyd …' })).toBeTruthy();
    refuse(
      new ApiError(503, {
        type: 'urn:genai:problem:recorder-not-set-up',
        title: 'no recorder',
        status: 503,
      }),
    );

    expect(
      await screen.findByText('Opptakeren er ikke satt opp, så replikken kan ikke leses opp.'),
    ).toBeTruthy();
    expect(within(scene).getByRole('button', { name: 'Lytt' })).toBeTruthy();
  });

  it.each([
    [503, 'urn:genai:problem:demo-director-unavailable', 'Regissøren er ikke satt opp ennå.'],
    [
      429,
      'urn:genai:problem:demo-writer-budget',
      'Regissøren har brukt opp dagens tokens. Prøv igjen i morgen.',
    ],
    [502, 'urn:genai:problem:demo-director-failed', 'Regissøren svarte ikke. Prøv igjen.'],
  ])('says plainly when the director answers %i', async (status, type, text) => {
    const { api } = studio();
    vi.spyOn(api, 'askDirector').mockRejectedValue(
      new ApiError(status, { type, title: type, status }),
    );
    render(<Demos api={api} demo="portal-tour" />);
    fireEvent.change(await screen.findByLabelText('Melding til regissøren'), {
      target: { value: 'Kortere' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText(text)).toBeTruthy();
  });
});

describe('the finished film', () => {
  it('shares by the console link, the film and the subtitles, with no public link', async () => {
    const { api } = studio();
    render(<Demos api={api} demo="portal-tour" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Del' }));

    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((b) => b.textContent)
        .filter(Boolean),
    ).toEqual(['Kopier lenke', 'Last ned mp4', 'Undertekster (srt)']);
    expect(within(dialog).queryByText(/Alle med lenken/)).toBeNull();
  });

  it('keeps voice, style and music in one popover and saves a choice with a reason', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="portal-tour" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Digdir · Pernille' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finn', hidden: true }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({
      method: 'PUT',
      reason: 'Byttet stemme til Finn',
      body: { voice: 'nb-NO-FinnNeural' },
    });
    expect(screen.getByRole('link', { name: 'Avansert', hidden: true }).getAttribute('href')).toBe(
      '#/demos?edit=portal-tour',
    );
  });
});

describe('deleting a demo', () => {
  it('deletes a demo after a confirmation that names it and says its recordings go too, and returns to the library', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="portal-tour" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Slett demo' }));
    const dialog = await screen.findByRole('dialog');
    const title = (await api.demo('portal-tour')).title;
    expect(within(dialog).getByRole('heading').textContent).toBe(`Slette «${title}»?`);
    expect(within(dialog).getByText(/opptakene av demoen blir også fjernet/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Slett demo' }));

    await waitFor(() => expect(window.location.hash).toBe('#/demos'));
    expect(writes()).toMatchObject([
      {
        method: 'DELETE',
        path: '/operator/demos/portal-tour',
        reason: 'Slettet demoen i studioet',
      },
    ]);
    expect((await api.demos()).data.map((d) => d.id)).not.toContain('portal-tour');
  });

  it('says plainly that a demo with a recording in progress cannot be deleted until the recording is cancelled', async () => {
    const { api } = studio();
    render(<Demos api={api} demo="klarsprak" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Slett demo' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Slett demo' }));

    expect(
      await within(dialog).findByText(
        'Demoen har et opptak som ikke er ferdig. Avbryt opptaket før du sletter demoen.',
      ),
    ).toBeTruthy();
    expect((await api.demos()).data.map((d) => d.id)).toContain('klarsprak');
  });

  it('keeps the demo when the confirmation is cancelled', async () => {
    const { api, writes } = studio();
    render(<Demos api={api} demo="portal-tour" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Slett demo' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Avbryt' }));

    expect(writes()).toEqual([]);
  });
});
