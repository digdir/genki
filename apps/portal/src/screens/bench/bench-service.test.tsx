// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PlaygroundRunRequest } from '../../api/playground';
import { renderLive } from '../../test-utils';

interface Write {
  method: string;
  path: string;
  body: unknown;
}

const setup = async (hash: string) => {
  const runs: PlaygroundRunRequest[] = [];
  const writes: Write[] = [];
  await renderLive(
    hash,
    { features: { flags: { tenant: { serviceV4: true as const } }, playground: { runs } } },
    (url, method, init) => {
      const path = new URL(url, 'http://x').pathname;
      const opensDraft = url.includes('/draft?rebase=clean');
      if (/\/services\/[^/]+\/draft/.test(path) && (method !== 'GET' || opensDraft))
        writes.push({
          method,
          path,
          body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        });
      return undefined;
    },
  );
  return { runs, writes };
};

const ask = async (question: string) => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Melding' }), {
    target: { value: question },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
};

const modelOf = (body: unknown) =>
  (body as { definition: { spec: { model: { primary: string } } } }).definition.spec.model.primary;

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
});
afterEach(cleanup);

describe('Prøveområdet with a service', () => {
  it(
    'draws the figures a run of the service gives under its answer',
    { timeout: 30000 },
    async () => {
      await setup('#/playground?service=rapportassistenten&edition=test');
      await screen.findByRole('combobox', { name: 'Modell' }, { timeout: 15000 });
      await ask('Hvilke virksomheter ligger under DFD, ifølge statens organisering?');
      const figure = await screen.findByRole(
        'figure',
        { name: 'Virksomheter under Digitaliserings- og forvaltningsdepartementet' },
        { timeout: 10000 },
      );
      fireEvent.click(within(figure).getByRole('radio', { name: 'Tabell' }));
      expect(
        within(figure).getByRole('cell', { name: 'Digitaliseringsdirektoratet' }),
      ).toBeTruthy();
    },
  );

  it(
    'overrides in the Playground do not change the service until «Lagre som endring i testutgaven» is used',
    { timeout: 30000 },
    async () => {
      const { runs, writes } = await setup('#/playground?service=rapportassistenten&edition=test');
      const model = (await screen.findByRole(
        'combobox',
        { name: 'Modell' },
        { timeout: 15000 },
      )) as HTMLSelectElement;
      expect(model.value).toBe('aivar/borealis-27b');
      fireEvent.change(model, { target: { value: 'aivar/qwen3-8' } });
      expect(screen.getByRole('button', { name: 'Tilbakestill Modell' })).toBeDefined();

      await ask('Hva sier evalueringene?');
      await waitFor(() => expect(runs).toHaveLength(1));
      expect(runs[0]?.setup.service?.id).toBe('rapportassistenten');
      expect(runs[0]?.setup.service?.version).toBe('draft');
      expect(runs[0]?.setup.model).toBe('aivar/qwen3-8');
      const save = await screen.findByRole(
        'button',
        { name: 'Lagre som endring i testutgaven' },
        { timeout: 10000 },
      );
      expect(writes).toEqual([]);

      fireEvent.click(save);
      const dialog = await screen.findByRole('dialog');
      expect(writes).toEqual([]);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lagre' }));
      await waitFor(() => expect(writes.some((w) => w.method === 'PUT')).toBe(true));
      const put = writes.filter((w) => w.method === 'PUT');
      expect(put).toHaveLength(1);
      expect(modelOf(put[0]?.body)).toBe('aivar/qwen3-8');
    },
  );

  it(
    'only the explicit save calls the save API: runs, resets and edition changes do not',
    { timeout: 30000 },
    async () => {
      const { runs, writes } = await setup('#/playground?service=rapportassistenten&edition=test');
      const model = (await screen.findByRole(
        'combobox',
        { name: 'Modell' },
        { timeout: 15000 },
      )) as HTMLSelectElement;
      fireEvent.change(model, { target: { value: 'aivar/qwen3-8' } });
      await ask('Første spørsmål');
      await waitFor(() => expect(runs).toHaveLength(1));
      await screen.findByRole('button', { name: 'Lagre som endring i testutgaven' });
      fireEvent.click(screen.getByRole('button', { name: 'Tilbakestill Modell' }));
      expect(model.value).toBe('aivar/borealis-27b');
      expect(screen.queryByRole('button', { name: 'Lagre som endring i testutgaven' })).toBeNull();

      fireEvent.click(screen.getByRole('radio', { name: 'I bruk' }));
      await screen.findByRole('combobox', { name: 'Modell' }, { timeout: 10000 });
      await ask('Andre spørsmål');
      await waitFor(() => expect(runs).toHaveLength(2));
      expect(typeof runs[1]?.setup.service?.version).toBe('number');
      expect(runs[1]?.history).toBeDefined();
      expect(writes).toEqual([]);
    },
  );
});
