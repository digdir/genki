// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { ApiClient } from '../../api';

import type { ServiceDefinition } from '../../data/service-definition';
import { refusedUnmaskedInput } from '../../data/unmasked-input';
import type { PublishedDefinition } from '../../types';
import { OverviewSection } from '../service/OverviewSection';

document.getAnimations ??= () => [];
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
beforeEach(() => {
  window.location.hash = '';
});
afterEach(cleanup);

describe('the published version', () => {
  const tenant = '991825827';
  const consented: ServiceDefinition = {
    apiVersion: 'genai/v1',
    kind: 'Service',
    metadata: { tenant, id: 'uttrekk', name: 'Uttrekk' },
    spec: {
      purpose: 'Hent ut felter',
      riskClass: 'minimal',
      riskConfirmation: {
        by: 'employee:ansattporten:kari',
        at: '2026-11-10T09:30:00Z',
        reasons: [],
        riskClass: 'minimal',
        unmaskedInput: [{ mediaType: 'text/plain', reason: 'Innsendte skjemaer må leses' }],
      },
      input: { accepts: ['text/plain'] },
      output: { kind: 'answer' },
      strategy: { id: 'step-flow', version: 1, config: { flow: 'uttrekk@1' } },
      model: { primary: 'foundry-openai/gpt-4.1-mini', residency: 'global' },
    },
  } as ServiceDefinition;

  it('shows who recorded the unmasked input, when and why', async () => {
    const api = {
      usage: async () => ({ byService: [] }),
      tasks: async () => ({ data: [] }),
      serviceRequests: { share: async () => undefined, address: async () => undefined },
    } as unknown as ApiClient;
    const latest = {
      kind: 'Service',
      tenant,
      id: 'uttrekk',
      version: 1,
      publishedBy: 'employee:ansattporten:kari',
      publishedByName: 'Kari Nordmann',
      publishedAt: '2026-11-10T09:30:00Z',
      reason: 'Første versjon',
      definition: consented,
      files: {},
    } as unknown as PublishedDefinition;
    render(
      <OverviewSection
        api={api}
        tenant={tenant}
        id="uttrekk"
        definition={consented}
        versions={[]}
        published={latest}
      />,
    );
    expect(await screen.findByText('Sendes umaskert')).toBeTruthy();
    expect(screen.getByText('Tekstfiler (text/plain): Innsendte skjemaer må leses')).toBeTruthy();
    expect(screen.getByText(/^Bekreftet av Kari Nordmann, /)).toBeTruthy();
  });
});

describe('reading a refusal', () => {
  it('reads the unmasked refusal in linear time on a long adversarial message', () => {
    const message = `step ${'a: '.repeat(50_000)}`;
    const started = performance.now();
    expect(refusedUnmaskedInput([{ message }])).toEqual([]);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
