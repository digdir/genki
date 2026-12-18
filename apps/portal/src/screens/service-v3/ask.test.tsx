// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, AssistantTurnRequest } from '../../api/assistant';
import type { PlaygroundRunRequest } from '../../api/playground';
import { renderLive } from '../../test-utils';
import { askDecisions } from './ask-store';
import { tryStore } from './try-store';

const proposed = 'Svar med høyst tre avsnitt.\nStart med svaret, så begrunnelsen.';

const withInstructions = (draft: Record<string, unknown>, text: string) => {
  const next = structuredClone(draft) as {
    spec: { strategy: { config?: Record<string, unknown> } };
  };
  next.spec.strategy.config = { ...next.spec.strategy.config, instructions: text };
  return next as unknown as Record<string, unknown>;
};

const reply = (draft: Record<string, unknown>): AssistantTurn => ({
  turnId: 'trn_test',
  status: 'completed',
  message: 'Svarene er lange. Jeg foreslår nye instruksjoner.',
  proposals: [
    {
      id: 'prp_test',
      level: 1,
      kind: 'change',
      title: 'Kortere svar',
      detail: 'Kortere svar',
      section: 'instructions',
      after: withInstructions(draft, proposed),
      validation: { ok: true },
      requiresApproval: false,
      appliedToDraft: false,
    },
  ],
  usage: { tokens: 10, budgetLeftToday: 1000, dailyBudget: 2000 },
});

const setup = (runs: PlaygroundRunRequest[], turns: AssistantTurnRequest[], scripted = true) => ({
  features: {
    flags: { tenant: {} },
    playground: { runs },
    assistant: scripted ? { turns, reply } : { turns },
  },
});

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
  tryStore.clear();
  askDecisions.clear();
});
afterEach(cleanup);

const rail = async () => {
  const opener = await waitFor(
    () =>
      screen.queryByRole('complementary') ??
      screen.getByRole('button', { name: 'Prøv tjenesten eller få hjelp' }),
    { timeout: 10000 },
  );
  if (opener.tagName !== 'ASIDE') fireEvent.click(opener);
  return screen.findByRole('complementary', {}, { timeout: 10000 });
};

const instructionsOf = (run: PlaygroundRunRequest | undefined) =>
  (run?.setup.service?.definition as { spec: { strategy: { config: { instructions?: string } } } })
    .spec.strategy.config.instructions;

const tryOnce = async (runs: PlaygroundRunRequest[]) => {
  const before = runs.length;
  fireEvent.click(within(await rail()).getByRole('tab', { name: 'Prøv tjenesten' }));
  const region = await within(await rail()).findByRole(
    'region',
    { name: 'Mine testspørsmål' },
    { timeout: 10000 },
  );
  await waitFor(() => expect(region.querySelector('.v3-try-chip:not([data-new])')).not.toBeNull(), {
    timeout: 10000,
  });
  const chips = [...region.querySelectorAll('.v3-try-chip:not([data-new]):not([data-more])')];
  const answered = within(await rail()).queryAllByRole('button', { name: 'Se stegene' }).length;
  fireEvent.click(chips[0] as HTMLElement);
  await waitFor(() => expect(runs).toHaveLength(before + 1));
  await waitFor(
    async () =>
      expect(within(await rail()).getAllByRole('button', { name: 'Se stegene' })).toHaveLength(
        answered + 1,
      ),
    { timeout: 10000 },
  );
  return instructionsOf(runs.at(-1));
};

const openAsk = async () => {
  fireEvent.click(within(await rail()).getByRole('tab', { name: 'Hjelp med oppsettet' }));
  return rail();
};

const askForChange = async () => {
  const pane = await openAsk();
  const box = within(pane).getByRole('textbox', { name: 'Spørsmål om tjenesten' });
  fireEvent.change(box, { target: { value: 'Gjør svarene kortere.' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  return within(await rail()).findByRole('article', { name: /^Forslag: / }, { timeout: 10000 });
};

describe('Spør', () => {
  it(
    'Spør from a section sends the topic with the message and shows only what the owner wrote',
    { timeout: 40000 },
    async () => {
      const turns: AssistantTurnRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup', setup([], turns));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Spør om Instruksjoner' }, { timeout: 15000 }),
      );
      const pane = await rail();
      const box = await within(pane).findByRole('textbox', { name: 'Spørsmål om tjenesten' });
      fireEvent.change(box, { target: { value: 'Gjør svarene kortere.' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      await waitFor(() => expect(turns.length).toBeGreaterThan(0), { timeout: 10000 });
      expect(turns.at(-1)?.message).toBe('Om: Instruksjoner\n\nGjør svarene kortere.');
      const you = await within(await rail()).findByText('Gjør svarene kortere.');
      expect(you.textContent).toBe('Gjør svarene kortere.');
    },
  );

  it(
    'a Spør proposal changes nothing before «Bruk» and writes exactly the proposed text after it',
    { timeout: 40000 },
    async () => {
      const runs: PlaygroundRunRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup', setup(runs, []));
      const card = await askForChange();
      expect(
        within(card)
          .getByText(/Start med svaret/u)
          .closest('ins'),
      ).toBeTruthy();
      const untouched = await tryOnce(runs);
      expect(untouched).not.toBe(proposed);
      fireEvent.click(within(await openAsk()).getByRole('button', { name: 'Bruk' }));
      expect(await within(await rail()).findByText('Brukt i testutgaven')).toBeTruthy();
      expect(await tryOnce(runs)).toBe(proposed);
    },
  );

  it(
    '«Angre» after «Bruk» puts the testutgave back and offers «Bruk» again',
    { timeout: 40000 },
    async () => {
      const runs: PlaygroundRunRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup', setup(runs, []));
      const original = await tryOnce(runs);
      await askForChange();
      fireEvent.click(within(await openAsk()).getByRole('button', { name: 'Bruk' }));
      fireEvent.click(await within(await rail()).findByRole('button', { name: 'Angre' }));
      expect(await within(await rail()).findByRole('button', { name: 'Bruk' })).toBeTruthy();
      expect(await tryOnce(runs)).toBe(original);
    },
  );

  it(
    'a question about what is already there starts on «Behold som nå»',
    { timeout: 40000 },
    async () => {
      const turns: AssistantTurnRequest[] = [];
      const asking = (): AssistantTurn => ({
        turnId: 'trn_q',
        status: 'completed',
        message: 'Ett spørsmål først.',
        questions: [
          {
            id: 'q1',
            label: 'Skal analysemalen beholdes?',
            options: ['Behold som nå', 'Bare ved full analyse', 'Forenkle'],
            allowOther: true,
          },
        ],
        proposals: [],
        usage: { tokens: 10, budgetLeftToday: 1000, dailyBudget: 2000 },
      });
      await renderLive('#/services/rapportassistenten/setup', {
        features: {
          flags: { tenant: {} },
          playground: { runs: [] },
          assistant: { turns, reply: asking },
        },
      });
      const pane = await openAsk();
      const box = within(pane).getByRole('textbox', { name: 'Spørsmål om tjenesten' });
      fireEvent.change(box, { target: { value: 'Hjelp meg med instruksjonene.' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      const keep = await within(await rail()).findByRole<HTMLInputElement>(
        'radio',
        { name: 'Behold som nå' },
        { timeout: 10000 },
      );
      expect(keep.checked).toBe(true);
      fireEvent.click(within(await rail()).getByRole('button', { name: 'Send svarene' }));
      await waitFor(() => expect(turns.at(-1)?.answers).toEqual({ q1: 'Behold som nå' }));
    },
  );

  it(
    'shows the picked answer as the one checked radio in its question, and keeps the sent answers locked and shown after the pane reopens',
    { timeout: 40000 },
    async () => {
      const turns: AssistantTurnRequest[] = [];
      const asking = (): AssistantTurn => ({
        turnId: 'trn_pick',
        status: 'completed',
        message: 'To spørsmål først.',
        questions: [
          {
            id: 'q1',
            label: 'Hvor kommer klagen inn?',
            options: ['E-post', 'Skjema'],
            allowOther: false,
          },
          {
            id: 'q2',
            label: 'Hva skal skje etterpå?',
            options: ['Opprette sak', 'Svare direkte'],
            allowOther: true,
          },
        ],
        proposals: [],
        usage: { tokens: 10, budgetLeftToday: 1000, dailyBudget: 2000 },
      });
      await renderLive('#/services/rapportassistenten/setup', {
        features: {
          flags: { tenant: {} },
          playground: { runs: [] },
          assistant: { turns, reply: asking },
        },
      });
      const pane = await openAsk();
      const box = within(pane).getByRole('textbox', { name: 'Spørsmål om tjenesten' });
      fireEvent.change(box, { target: { value: 'Lag en klagetjeneste.' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      const first = await within(await rail()).findByRole(
        'group',
        { name: '1. Hvor kommer klagen inn?' },
        { timeout: 10000 },
      );
      const second = within(await rail()).getByRole('group', {
        name: '2. Hva skal skje etterpå?',
      });
      const radios = (group: HTMLElement) => within(group).getAllByRole<HTMLInputElement>('radio');
      expect(radios(first).some((r) => r.checked)).toBe(false);

      fireEvent.click(within(first).getByRole('radio', { name: 'Skjema' }));
      fireEvent.click(within(first).getByRole('radio', { name: 'E-post' }));
      expect(
        radios(first)
          .filter((r) => r.checked)
          .map((r) => r.value),
      ).toEqual(['E-post']);
      expect(radios(second).some((r) => r.checked)).toBe(false);

      fireEvent.click(within(second).getByRole('radio', { name: 'Opprette sak' }));
      expect(
        radios(first)
          .filter((r) => r.checked)
          .map((r) => r.value),
      ).toEqual(['E-post']);
      fireEvent.click(within(second).getByRole('radio', { name: 'Annet' }));
      fireEvent.change(within(await rail()).getByRole('textbox', { name: 'Skriv eget svar' }), {
        target: { value: 'Ringe tilbake' },
      });
      fireEvent.click(within(await rail()).getByRole('button', { name: 'Send svarene' }));
      await waitFor(() =>
        expect(turns.at(-1)?.answers).toEqual({ q1: 'E-post', q2: 'Ringe tilbake' }),
      );
      await waitFor(() =>
        expect([...radios(first), ...radios(second)].every((r) => r.disabled)).toBe(true),
      );

      fireEvent.click(within(await rail()).getByRole('tab', { name: 'Prøv tjenesten' }));
      const again = await openAsk();
      const [firstAgain] = await within(again).findAllByRole(
        'group',
        { name: '1. Hvor kommer klagen inn?' },
        { timeout: 10000 },
      );
      const [secondAgain] = within(again).getAllByRole('group', {
        name: '2. Hva skal skje etterpå?',
      });
      const checked = (group: HTMLElement | undefined) =>
        radios(group as HTMLElement)
          .filter((r) => r.checked)
          .map((r) => r.value);
      expect(firstAgain).not.toBe(first);
      expect(checked(firstAgain)).toEqual(['E-post']);
      expect(checked(secondAgain)).toEqual(['__other']);
      expect(
        within(again).getAllByRole<HTMLInputElement>('textbox', { name: 'Skriv eget svar' })[0]
          ?.value,
      ).toBe('Ringe tilbake');
      expect(radios(firstAgain as HTMLElement).every((r) => r.disabled)).toBe(true);
    },
  );

  it('«Forkast» leaves the testutgave unchanged', { timeout: 40000 }, async () => {
    const runs: PlaygroundRunRequest[] = [];
    await renderLive('#/services/rapportassistenten/setup', setup(runs, []));
    const original = await tryOnce(runs);
    const card = await askForChange();
    fireEvent.click(within(card).getByRole('button', { name: 'Forkast' }));
    expect(await within(await rail()).findByText('Forkastet')).toBeTruthy();
    expect(await tryOnce(runs)).toBe(original);
  });

  it(
    '«Forbedre instruksjonene» proposes the improved instructions and writes them without its own label',
    { timeout: 40000 },
    async () => {
      const runs: PlaygroundRunRequest[] = [];
      const turns: AssistantTurnRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup', setup(runs, turns, false));
      const original = (await tryOnce(runs)) ?? '';
      const pane = await openAsk();
      fireEvent.click(within(pane).getByRole('button', { name: 'Forbedre instruksjonene' }));
      const card = await within(await rail()).findByRole(
        'article',
        { name: 'Forslag: Instruksjoner' },
        { timeout: 10000 },
      );
      expect(turns.at(-1)?.intent).toBe('improve-instructions');
      expect(within(card).getByText('Sier hva tjenesten gjør når den er usikker')).toBeTruthy();
      expect(within(card).getByRole('group', { name: 'Endringen' }).textContent).not.toMatch(
        /^\+/u,
      );
      fireEvent.click(within(card).getByRole('button', { name: 'Bruk' }));
      const written = await tryOnce(runs);
      expect(written).toBe(`${original.trim()}\n\nNår du er usikker, si det. Ikke gjett.`);
      expect(written).not.toMatch(/Forbedre instruksjonene/u);
    },
  );

  it(
    '«Prøv forslaget» answers inside the proposal card beside «Bruk» and leaves the testutgave unchanged',
    { timeout: 40000 },
    async () => {
      const runs: PlaygroundRunRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup', setup(runs, []));
      const original = await tryOnce(runs);
      const question = runs.at(-1)?.input;
      const card = await askForChange();
      fireEvent.click(within(card).getByRole('button', { name: 'Prøv forslaget' }));
      await waitFor(() => expect(runs).toHaveLength(2));
      expect(runs[1]?.input).toEqual(question);
      expect(instructionsOf(runs[1])).toBe(proposed);
      expect(
        (
          runs[1]?.compareWith?.service?.definition as (typeof runs)[1]['setup']['service'] & {
            spec: { strategy: { config: { instructions?: string } } };
          }
        )?.spec.strategy.config.instructions,
      ).toBe(original);
      const trial = await within(card).findByRole('region', { name: 'Med forslaget' });
      await waitFor(() => expect(trial.querySelector('.v3-run-meta')?.textContent).toMatch(/kr/u));
      expect(
        within(await rail()).getByRole('tab', { name: 'Hjelp med oppsettet', selected: true }),
      ).toBeTruthy();
      expect(within(card).getByRole('button', { name: 'Bruk' })).toBeTruthy();
      expect(await tryOnce(runs)).toBe(original);
    },
  );

  it(
    'a proposal trial with the same answer as before says «Samme svar som før»',
    { timeout: 40000 },
    async () => {
      const runs: PlaygroundRunRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup', setup(runs, []));
      await tryOnce(runs);
      const card = await askForChange();
      fireEvent.click(within(card).getByRole('button', { name: 'Prøv forslaget' }));
      expect(
        await within(card).findByText('Samme svar som før', {}, { timeout: 10000 }),
      ).toBeTruthy();
    },
  );

  it(
    '«Forbedre» keeps the page where it is and scrolls only inside the rail',
    { timeout: 40000 },
    async () => {
      const scrolled = vi.fn();
      Element.prototype.scrollIntoView = function (this: Element) {
        if (this.closest('.v3-rail')) scrolled();
      };
      try {
        await renderLive('#/services/rapportassistenten/setup', setup([], [], false));
        const pane = await openAsk();
        fireEvent.click(within(pane).getByRole('button', { name: 'Forbedre instruksjonene' }));
        await within(await rail()).findByRole(
          'article',
          { name: 'Forslag: Instruksjoner' },
          { timeout: 10000 },
        );
        expect(scrolled).not.toHaveBeenCalled();
      } finally {
        delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      }
    },
  );

  it(
    'publishes the flows of a proposal only when «Bruk» is pressed',
    { timeout: 40000 },
    async () => {
      const flow = {
        apiVersion: 'genai/v1',
        kind: 'StepFlow',
        metadata: { tenant: '999888777', id: 'forslag-flyt', name: 'Forslag', version: 1 },
        spec: { purpose: 'Svar', steps: [{ id: 'svar', block: 'generate@1', input: {} }] },
      };
      const withFlow = (draft: Record<string, unknown>): AssistantTurn => {
        const turn = reply(draft);
        return { ...turn, proposals: turn.proposals.map((p) => ({ ...p, flows: [flow] })) };
      };
      const published: string[] = [];
      await renderLive(
        '#/services/rapportassistenten/setup',
        {
          features: {
            flags: { tenant: {} },
            playground: { runs: [] },
            assistant: { turns: [], reply: withFlow },
          },
        },
        (url, method) => {
          if (method === 'POST' && /\/definitions$/.test(url)) published.push(url);
          return undefined;
        },
      );
      const card = await askForChange();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(published).toHaveLength(0);
      fireEvent.click(within(card).getByRole('button', { name: 'Bruk' }));
      fireEvent.click(within(card).getByRole('button', { name: 'Bruk' }));
      expect(await within(await rail()).findByText('Brukt i testutgaven')).toBeTruthy();
      expect(published).toHaveLength(1);
    },
  );

  it(
    '«Prøv forslaget» pressed twice quickly runs the proposal once',
    { timeout: 40000 },
    async () => {
      const runs: PlaygroundRunRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup', setup(runs, []));
      await tryOnce(runs);
      const card = await askForChange();
      const button = within(card).getByRole('button', { name: 'Prøv forslaget' });
      fireEvent.click(button);
      fireEvent.click(button);
      await within(card).findByRole('region', { name: 'Med forslaget' });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(runs).toHaveLength(2);
    },
  );
});

const streamingTurn = () => {
  let push: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      push = controller;
    },
  });
  const send = (event: string, data: unknown) =>
    push?.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const override = (url: string, method: string) =>
    method === 'POST' && url.endsWith('/assistant/turns')
      ? new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      : undefined;
  return { override, send, close: () => push?.close() };
};

const askAndWait = async (
  override?: (url: string, method: string) => Response | undefined,
  extras: Parameters<typeof renderLive>[1] = setup([], []),
) => {
  await renderLive('#/services/rapportassistenten/setup', extras, override);
  const pane = await openAsk();
  const box = within(pane).getByRole('textbox', { name: 'Spørsmål om tjenesten' });
  fireEvent.change(box, { target: { value: 'Gjør svarene kortere.' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  return pane;
};

describe('Spør while it works', () => {
  it('the Spør input takes focus when the chat opens', { timeout: 40000 }, async () => {
    await renderLive('#/services/rapportassistenten/setup', setup([], []));
    const pane = await openAsk();
    const box = within(pane).getByRole('textbox', { name: 'Spørsmål om tjenesten' });
    await waitFor(() => expect(document.activeElement).toBe(box));
  });

  it('the Spør input starts with room for three lines', { timeout: 40000 }, async () => {
    await renderLive('#/services/rapportassistenten/setup', setup([], []));
    const pane = await openAsk();
    const box = within(pane).getByRole('textbox', { name: 'Spørsmål om tjenesten' });
    expect(box.getAttribute('rows')).toBe('3');
  });

  it(
    'shows the question and that it is thinking until the first words arrive',
    { timeout: 40000 },
    async () => {
      const turn = streamingTurn();
      const pane = await askAndWait(turn.override);
      expect(await within(pane).findByText('Gjør svarene kortere.')).toBeTruthy();
      expect(within(pane).getByRole('status').textContent).toBe('Tenker …');
      turn.send('delta', { text: 'Svarene er lange.' });
      await within(pane).findByText('Svarene er lange.');
      expect(within(pane).queryByText('Tenker …')).toBeNull();
      turn.close();
    },
  );

  it('the answer streams into the chat as it arrives', { timeout: 40000 }, async () => {
    const turn = streamingTurn();
    const pane = await askAndWait(turn.override);
    turn.send('delta', { text: 'Svarene ' });
    expect(await within(pane).findByText('Svarene')).toBeTruthy();
    turn.send('delta', { text: 'er lange.' });
    expect(await within(pane).findByText('Svarene er lange.')).toBeTruthy();
    expect(pane.querySelector('.v3-ask-reply[aria-busy]')).not.toBeNull();
    turn.close();
  });

  it(
    'a proposal shows as soon as it arrives, before the answer is done',
    { timeout: 40000 },
    async () => {
      const turn = streamingTurn();
      const pane = await askAndWait(turn.override);
      turn.send('delta', { text: 'Jeg foreslår nye instruksjoner.' });
      const draft = { spec: { strategy: { config: { instructions: 'Gammel.' } } } };
      turn.send('proposal', { ...reply(draft).proposals[0], appliedToDraft: false });
      expect(
        await within(pane).findByRole('article', { name: /^Forslag: / }, { timeout: 10000 }),
      ).toBeTruthy();
      expect(pane.querySelector('.v3-ask-reply[aria-busy]')).not.toBeNull();
      turn.close();
    },
  );
});

describe('Spør when a turn fails or is refused', () => {
  it('a refused turn leaves no empty answer behind', { timeout: 40000 }, async () => {
    const pane = await askAndWait(undefined, {
      features: {
        flags: { tenant: {} },
        playground: { runs: [] },
        assistant: { status: 'budget_exhausted' },
      },
    });
    expect(await within(pane).findByText('Dagens grense for Spør er brukt opp.')).toBeTruthy();
    expect(within(pane).queryByText('Gjør svarene kortere.')).toBeNull();
    expect(within(pane).queryByText('Tenker …')).toBeNull();
  });

  it(
    'a turn that fails before any words arrive leaves no empty answer behind',
    {
      timeout: 40000,
    },
    async () => {
      const pane = await askAndWait((url, method) =>
        method === 'POST' && url.endsWith('/assistant/turns')
          ? new Response(JSON.stringify({ title: 'Bad Gateway', status: 502 }), {
              status: 502,
              headers: { 'content-type': 'application/problem+json' },
            })
          : undefined,
      );
      expect(await within(pane).findByText('Spør er ikke tilgjengelig akkurat nå.')).toBeTruthy();
      expect(within(pane).queryByText('Gjør svarene kortere.')).toBeNull();
      expect(within(pane).queryByText('Tenker …')).toBeNull();
    },
  );

  it(
    'a turn that breaks off keeps the words that arrived and stops looking busy',
    {
      timeout: 40000,
    },
    async () => {
      const turn = streamingTurn();
      const pane = await askAndWait(turn.override);
      turn.send('delta', { text: 'Svarene er lange.' });
      await within(pane).findByText('Svarene er lange.');
      turn.close();
      expect(await within(pane).findByText('Spør er ikke tilgjengelig akkurat nå.')).toBeTruthy();
      expect(within(pane).getByText('Svarene er lange.')).toBeTruthy();
      expect(within(pane).getByText('Gjør svarene kortere.')).toBeTruthy();
      expect(pane.querySelector('.v3-ask-reply[aria-busy]')).toBeNull();
      expect(within(pane).queryByText('Tenker …')).toBeNull();
    },
  );
});

describe('Spør in I bruk', () => {
  it(
    'offers no way to ask, no «Forbedre» and no «Bruk» in the read-only I bruk',
    { timeout: 40000 },
    async () => {
      const turns: AssistantTurnRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup?edition=in-use', setup([], turns));
      await screen.findByRole('heading', { name: 'Instruksjoner' }, { timeout: 12000 });
      expect(screen.queryByRole('button', { name: /^Forbedre|^Spør om/u })).toBeNull();
      const pane = await openAsk();
      expect(within(pane).queryByRole('textbox', { name: 'Spørsmål om tjenesten' })).toBeNull();
      expect(within(pane).queryByRole('button', { name: /^Forbedre/u })).toBeNull();
      expect(within(pane).queryByRole('button', { name: 'Bruk' })).toBeNull();
      expect(turns).toHaveLength(0);
    },
  );
});
