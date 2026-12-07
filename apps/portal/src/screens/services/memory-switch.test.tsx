// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../../api';
import { applySpec, type ServiceDefinition } from '../../data/service-definition';
import { MemorySwitch } from './MemorySwitch';
import { draftChanges } from './setup-diff';

document.getAnimations ??= () => [];
afterEach(cleanup);

const base = {
  apiVersion: 'genai/v1',
  kind: 'Service',
  metadata: { tenant: '991825827', id: 'ka', name: 'KA' },
  spec: {
    purpose: 'Svar på spørsmål',
    input: { accepts: ['text/plain'] },
    output: { kind: 'answer' },
    strategy: { id: 'single-call', version: 1, config: {} },
    model: { primary: 'a/one' },
  },
} as unknown as ServiceDefinition;

const Harness = ({
  initial = base,
  onChange,
  clear,
}: {
  initial?: ServiceDefinition;
  onChange: (d: ServiceDefinition) => void;
  clear?: { api: ApiClient; tenant: string; service: string };
}) => {
  const [d, setD] = useState(initial);
  return (
    <MemorySwitch
      spec={d.spec}
      patch={(edit) =>
        setD((cur) => {
          const next = applySpec(cur, edit);
          onChange(next);
          return next;
        })
      }
      clear={clear}
    />
  );
};

describe('«Husk brukeren» in the service setup', () => {
  it('the switch adds spec.memory with the defaults and removes it again', () => {
    let latest = base;
    render(<Harness onChange={(d) => (latest = d)} />);
    const toggle = screen.getByRole('switch', { name: 'Husk brukeren' });

    fireEvent.click(toggle);
    expect(latest.spec.memory).toEqual({});
    expect(draftChanges(base, latest)).toContainEqual({
      area: 'sources',
      topic: 'memory',
      kind: 'added',
    });

    fireEvent.click(toggle);
    expect('memory' in latest.spec).toBe(false);
  });

  it('saves the retention in days under Avansert', () => {
    let latest = base;
    render(
      <Harness
        initial={{ ...base, spec: { ...base.spec, memory: {} } }}
        onChange={(d) => (latest = d)}
      />,
    );
    fireEvent.click(screen.getByText('Avansert'));
    fireEvent.change(screen.getByLabelText('Oppbevaring (dager)'), { target: { value: '30' } });

    expect(latest.spec.memory).toEqual({ retentionDays: 30 });
  });

  it('«Slett alle minner» sends the reason given and says how many went', async () => {
    const clear = vi.fn(async () => ({ cleared: 3 }));
    const api = { serviceMemory: { clear } } as unknown as ApiClient;
    render(
      <Harness
        initial={{ ...base, spec: { ...base.spec, memory: {} } }}
        onChange={() => undefined}
        clear={{ api, tenant: '991825827', service: 'ka' }}
      />,
    );
    fireEvent.click(screen.getByText('Avansert'));
    fireEvent.click(screen.getByRole('button', { name: 'Slett alle minner' }));
    fireEvent.click(screen.getByRole('button', { name: 'Slett' }));
    expect(clear).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Testbrukerne er ferdige' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Slett' }));

    await waitFor(() =>
      expect(clear).toHaveBeenCalledWith('991825827', 'ka', 'Testbrukerne er ferdige'),
    );
    expect(await screen.findByText('Minner slettet: 3.')).toBeTruthy();
  });
});
