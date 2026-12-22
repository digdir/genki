// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AssistantProposal, AssistantTurn, AssistantTurnRequest } from '../../api/assistant';
import { renderLive } from '../../test-utils';
import { askDecisions } from './ask-store';
import { askSectionOf } from './ask-section';
import { tryStore } from './try-store';

type Edit = (
  spec: Record<string, unknown> & { strategy: { config: Record<string, unknown> } },
) => void;

const proposal = (draft: Record<string, unknown>, id: string, edit: Edit): AssistantProposal => {
  const after = structuredClone(draft) as { spec: Parameters<Edit>[0] };
  edit(after.spec);
  return {
    id,
    level: 1,
    kind: 'change',
    title: id,
    detail: id,
    after: after as unknown as Record<string, unknown>,
    validation: { ok: true },
    requiresApproval: false,
    appliedToDraft: false,
  };
};

const toPurpose: Edit = (spec) => {
  spec.purpose = 'Et helt annet formål';
};
const toInstructions: Edit = (spec) => {
  spec.strategy.config.instructions = 'Svar med høyst tre avsnitt.';
};
const toModel: Edit = (spec) => {
  spec.model = { ...(spec.model as Record<string, unknown>), primary: 'en-annen-modell' };
};

const replyWith =
  (...edits: [string, Edit][]) =>
  (draft: Record<string, unknown>): AssistantTurn => ({
    turnId: 'trn_section',
    status: 'completed',
    message: 'Her er et forslag.',
    proposals: edits.map(([id, edit]) => proposal(draft, id, edit)),
    usage: { tokens: 10, budgetLeftToday: 1000, dailyBudget: 2000 },
  });

const setup = (
  turns: AssistantTurnRequest[],
  reply: (d: Record<string, unknown>) => AssistantTurn,
) => ({
  features: { flags: { tenant: {} }, playground: { runs: [] }, assistant: { turns, reply } },
});

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
  tryStore.clear();
  askDecisions.clear();
});
afterEach(cleanup);

const rail = () => screen.findByRole('complementary', { name: 'Assistent' }, { timeout: 10000 });

const send = async (turns: AssistantTurnRequest[]) => {
  const box = await within(await rail()).findByRole('textbox', { name: 'Spørsmål om tjenesten' });
  const before = turns.length;
  fireEvent.change(box, { target: { value: 'Gjør dette bedre.' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(turns.length).toBe(before + 1), { timeout: 10000 });
  return turns.at(-1);
};

const askVia = async (button: string, turns: AssistantTurnRequest[]) => {
  fireEvent.click(await screen.findByRole('button', { name: button }, { timeout: 15000 }));
  return send(turns);
};

const cards = async () => {
  await waitFor(async () =>
    expect(
      within(await rail()).getAllByRole('article', { name: /^Forslag: / }).length,
    ).toBeGreaterThan(0),
  );
  return within(await rail()).getAllByRole('article', { name: /^Forslag: / });
};

describe('«Spør» on a setup section', () => {
  it('maps each section id to its own section and nothing else', () => {
    expect(askSectionOf('omrade-instructions')).toBe('instructions');
    expect(askSectionOf('omrade-sources')).toBe('sources');
    expect(askSectionOf('omrade-tools')).toBe('tools');
    expect(askSectionOf('omrade-how')).toBe('how');
    expect(askSectionOf('omrade-depth')).toBe('depth');
    expect(askSectionOf('omrade-model')).toBe('model');
    expect(askSectionOf('omrade-purpose')).toBeUndefined();
  });

  it.each([
    ['Spør om Instruksjoner', 'instructions'],
    ['Spør om Kunnskap', 'sources'],
    ['Spør om Verktøy', 'tools'],
    ['Spør om Teknikk', 'how'],
    ['Spør om Grundighet', 'depth'],
    ['Spør om Modell', 'model'],
  ])(
    '%s sends its own section, and a change to Formål is not offered with «Bruk»',
    { timeout: 40000 },
    async (button, section) => {
      const turns: AssistantTurnRequest[] = [];
      await renderLive(
        '#/services/rapportassistenten/setup',
        setup(turns, replyWith(['formål', toPurpose])),
      );
      expect((await askVia(button, turns))?.section).toBe(section);
      const [shown] = await cards();
      expect(within(shown as HTMLElement).queryByRole('button', { name: 'Bruk' })).toBeNull();
      expect(within(shown as HTMLElement).getByText(/kan ikke brukes herfra/)).toBeTruthy();
    },
  );

  it(
    'a «Spør» on Instruksjoner never yields an applicable change to Formål, alone or mixed with the instructions',
    { timeout: 40000 },
    async () => {
      const turns: AssistantTurnRequest[] = [];
      await renderLive(
        '#/services/rapportassistenten/setup',
        setup(
          turns,
          replyWith(
            ['formål', toPurpose],
            ['begge', (spec) => (toPurpose(spec), toInstructions(spec))],
            ['instruksjoner', toInstructions],
          ),
        ),
      );
      await askVia('Spør om Instruksjoner', turns);
      await waitFor(async () => expect(await cards()).toHaveLength(3));
      const [purpose, both, instructions] = await cards();
      expect(within(purpose as HTMLElement).queryByRole('button', { name: 'Bruk' })).toBeNull();
      expect(within(both as HTMLElement).queryByRole('button', { name: 'Bruk' })).toBeNull();
      expect(
        within(instructions as HTMLElement).getByRole('button', { name: 'Bruk' }),
      ).toBeTruthy();
    },
  );

  it(
    'a proposal for another section offers to ask about that section instead',
    { timeout: 40000 },
    async () => {
      const turns: AssistantTurnRequest[] = [];
      await renderLive(
        '#/services/rapportassistenten/setup',
        setup(turns, replyWith(['modell', toModel])),
      );
      await askVia('Spør om Instruksjoner', turns);
      const [shown] = await cards();
      fireEvent.click(within(shown as HTMLElement).getByRole('button', { name: 'Spør om Modell' }));
      const box = await within(await rail()).findByRole('textbox', {
        name: 'Spørsmål om tjenesten',
      });
      const form = box.closest('form') as HTMLElement;
      expect(await within(form).findByText('Om: Modell')).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(box));
      expect(await send(turns)).toMatchObject({ section: 'model' });
    },
  );

  it(
    'a proposal outside the section with no section of its own offers to ask without the topic',
    { timeout: 40000 },
    async () => {
      const turns: AssistantTurnRequest[] = [];
      await renderLive(
        '#/services/rapportassistenten/setup',
        setup(turns, replyWith(['formål', toPurpose])),
      );
      await askVia('Spør om Instruksjoner', turns);
      const [shown] = await cards();
      fireEvent.click(within(shown as HTMLElement).getByRole('button', { name: 'Spør uten tema' }));
      await waitFor(async () =>
        expect(within(await rail()).queryByText('Om: Instruksjoner')).toBeNull(),
      );
    },
  );

  it(
    'the topic chip can be removed, and the next message goes without a topic',
    { timeout: 40000 },
    async () => {
      const turns: AssistantTurnRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup', setup(turns, replyWith()));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Spør om Kunnskap' }, { timeout: 15000 }),
      );
      fireEvent.click(
        await within(await rail()).findByRole('button', { name: 'Fjern temaet Kunnskap' }),
      );
      const box = await within(await rail()).findByRole('textbox', {
        name: 'Spørsmål om tjenesten',
      });
      await waitFor(() =>
        expect(within(box.closest('form') as HTMLElement).queryByText('Om: Kunnskap')).toBeNull(),
      );
      await waitFor(() => expect(document.activeElement).toBe(box));
      fireEvent.change(box, { target: { value: 'Hva mangler?' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      await waitFor(() => expect(turns).toHaveLength(1), { timeout: 10000 });
      expect(turns[0]?.message).toBe('Hva mangler?');
      expect(turns[0]?.section).toBeUndefined();
    },
  );

  it('the launcher opens the assistant without the last topic', { timeout: 40000 }, async () => {
    await renderLive('#/services/rapportassistenten/setup', setup([], replyWith()));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Spør om Verktøy' }, { timeout: 15000 }),
    );
    fireEvent.click(within(await rail()).getByRole('button', { name: 'Lukk' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Prøv tjenesten eller få hjelp' }));
    fireEvent.click(within(await rail()).getByRole('tab', { name: 'Hjelp med oppsettet' }));
    await within(await rail()).findByRole('textbox', { name: 'Spørsmål om tjenesten' });
    expect(within(await rail()).queryByText('Om: Verktøy')).toBeNull();
  });

  const openWithKeyboard = async (name: string) => {
    const button = await screen.findByRole('button', { name }, { timeout: 15000 });
    button.focus();
    fireEvent.click(button);
    return button;
  };
  const closePanel = async () => {
    const close = within(await rail()).getByRole('button', { name: 'Lukk' });
    close.focus();
    fireEvent.click(close);
  };

  it(
    'closing the panel puts focus back on the «Spør» button that opened it',
    { timeout: 40000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', setup([], replyWith()));
      const button = await openWithKeyboard('Spør om Instruksjoner');
      await closePanel();
      await waitFor(() => expect(document.activeElement).toBe(button));
    },
  );

  it(
    'focus goes back to the «Spør» button also after asking about another section inside the panel',
    { timeout: 40000 },
    async () => {
      const turns: AssistantTurnRequest[] = [];
      await renderLive(
        '#/services/rapportassistenten/setup',
        setup(turns, replyWith(['modell', toModel])),
      );
      const button = await openWithKeyboard('Spør om Instruksjoner');
      await send(turns);
      const [shown] = await cards();
      const other = within(shown as HTMLElement).getByRole('button', { name: 'Spør om Modell' });
      other.focus();
      fireEvent.click(other);
      await within(await rail()).findByText('Om: Modell');
      await closePanel();
      await waitFor(() => expect(document.activeElement).toBe(button));
    },
  );

  const launcher = () => screen.getByRole('button', { name: 'Prøv tjenesten eller få hjelp' });

  it(
    'focus goes back to the last «Spør» button pressed outside the panel',
    { timeout: 40000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', setup([], replyWith()));
      await openWithKeyboard('Spør om Instruksjoner');
      const last = await openWithKeyboard('Spør om Modell');
      await closePanel();
      await waitFor(() => expect(document.activeElement).toBe(last));
    },
  );

  it(
    'the launcher gets focus when the button that opened the panel is gone',
    { timeout: 40000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', setup([], replyWith()));
      const button = await openWithKeyboard('Spør om Instruksjoner');
      await rail();
      act(() => {
        window.location.hash = '#/services/rapportassistenten/log';
      });
      await waitFor(() => expect(button.isConnected).toBe(false), { timeout: 10000 });
      await closePanel();
      await waitFor(() => expect(document.activeElement).toBe(launcher()));
    },
  );

  it(
    'the launcher gets focus, not the page area, when a link from another area opened the panel',
    { timeout: 40000 },
    async () => {
      await renderLive('#/log', setup([], replyWith()));
      const page = await waitFor(() => {
        const main = document.getElementById('hovedinnhold');
        expect(main).toBeTruthy();
        return main;
      });
      act(() => {
        window.location.hash = '#/services/rapportassistenten/setup/try';
      });
      await waitFor(() => expect(document.activeElement).toBe(page));
      await closePanel();
      await waitFor(() => expect(document.activeElement).toBe(launcher()));
    },
  );
});
