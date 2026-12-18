// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exampleServices, mockFetch } from '../../mock';
import { renderLive } from '../../test-utils';

const v3On = {
  features: { flags: { tenant: {} }, quality: { example: true } },
};

const riskStepOn = {
  features: { flags: { tenant: { riskStep: true } }, quality: { example: true } },
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

const plain = (text: string | null | undefined) => (text ?? '').replace(/\s/g, ' ');

const publishPage = '#/services/rapportassistenten/setup/publish';

const noGates = (url: string, method: string) =>
  method === 'GET' && /\/tenants\/[^/]+\/gates$/.test(url)
    ? json({ data: [] })
    : method === 'GET' && /\/services\/rapportassistenten\/draft\/checks$/.test(url)
      ? json({ service: 'rapportassistenten', revision: 3, ready: true, problems: [] })
      : undefined;

const qualityCells = async () => {
  const heading = await screen.findByRole('heading', { name: 'Kvalitet' }, { timeout: 12000 });
  const section = heading.closest('section') as HTMLElement;
  await within(section).findAllByRole('definition', undefined, { timeout: 12000 });
  return section;
};

const passedCell = (section: HTMLElement) =>
  plain(section.querySelector('[data-metric="passed"]')?.textContent);

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
});
afterEach(cleanup);

describe('Publiser on the v3 service page', () => {
  it('shows the same numbers as Kvalitet for the same run', { timeout: 40000 }, async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    const table = await screen.findByRole(
      'table',
      { name: 'I bruk mot testutgaven' },
      { timeout: 12000 },
    );
    const row = within(table).getByRole('rowheader', { name: 'Andel bestått' }).closest('tr');
    await waitFor(() => expect(plain(row?.querySelector('td')?.textContent)).toBe('86 %'));
    const [inUse, draft] = [...(row?.querySelectorAll('td') ?? [])].map((c) =>
      plain(c.textContent),
    );

    window.location.hash = publishPage;
    const section = await qualityCells();
    await waitFor(() => expect(passedCell(section)).toContain(`${draft}fra ${inUse}`));
  });

  it(
    'prefills the publish reason from the changes and requires it',
    { timeout: 30000 },
    async () => {
      await renderLive(publishPage, v3On);
      const reason = (await screen.findByRole(
        'textbox',
        { name: 'Hvorfor publiserer du?' },
        { timeout: 12000 },
      )) as HTMLTextAreaElement;
      await waitFor(() => expect(reason.value).toMatch(/^Endrer Instruksjoner/));
      expect(reason.required).toBe(true);

      fireEvent.change(reason, { target: { value: '' } });
      const publish = screen.getAllByRole('button', { name: 'Publiser' }).at(-1) as HTMLElement;
      fireEvent.click(publish);
      expect(await screen.findByText('Skriv en begrunnelse på minst 10 tegn.')).toBeTruthy();
    },
  );

  it(
    'shows a gate refusal in plain words with a way to run the testspørsmål, never the gate id',
    {
      timeout: 30000,
    },
    async () => {
      await renderLive(publishPage, v3On);
      const heading = await screen.findByRole(
        'heading',
        { name: 'Må fikses før publisering' },
        { timeout: 12000 },
      );
      const section = heading.closest('section') as HTMLElement;
      expect(within(section).getByText(/^Kjør testspørsmålene/)).toBeTruthy();
      const main = document.querySelector('main') as HTMLElement;
      expect(main.textContent).not.toMatch(
        /andel-bestatt|ingen-tilbakegang|avslag-uten-kilde|evaluation gates|evalueringsportene|draft-rapport/,
      );
    },
  );

  it(
    'hides «Du kan publisere likevel» while a mandatory gate refuses',
    { timeout: 30000 },
    async () => {
      await renderLive(publishPage, v3On);
      await screen.findByRole('heading', { name: 'Må fikses før publisering' }, { timeout: 12000 });
      expect(screen.queryByText(/Du kan publisere likevel/)).toBeNull();
    },
  );

  it(
    'says «Du kan publisere likevel» for an old measurement when no gate refuses',
    {
      timeout: 30000,
    },
    async () => {
      await renderLive(publishPage, v3On, noGates);
      expect(
        await screen.findByText(/Du kan publisere likevel/, undefined, { timeout: 12000 }),
      ).toBeTruthy();
    },
  );

  it(
    'says what is left when Publiser is pressed with blockers, and does not publish',
    {
      timeout: 30000,
    },
    async () => {
      const urls = await renderLive(publishPage, v3On);
      await screen.findByRole('heading', { name: 'Må fikses før publisering' }, { timeout: 12000 });
      fireEvent.click(screen.getAllByRole('button', { name: 'Publiser' }).at(-1) as HTMLElement);
      expect(await screen.findByText(/først\.$/)).toBeTruthy();
      expect(urls.some((u) => /\/definitions$/.test(u))).toBe(false);
    },
  );
});

describe('Publiser rules', () => {
  it(
    'prices a test run by every edition the click runs, the same on Publiser as on Kvalitet',
    { timeout: 40000 },
    async () => {
      const examples = mockFetch(undefined, undefined, undefined, undefined, v3On);
      const draftRunsOnly = (url: string, method: string) =>
        method === 'GET' && /\/services\/rapportassistenten\/eval-runs$/.test(url)
          ? (examples(url).then(async (res) => {
              const body = (await res.json()) as { data: { version: unknown }[] };
              return json({ data: body.data.filter((r) => r.version === 'draft') });
            }) as unknown as Response)
          : undefined;
      const price = (name: string | undefined) => /\(ca\. (.+)\)/.exec(name ?? '')?.[1];
      await renderLive('#/services/rapportassistenten/quality', v3On, draftRunsOnly);
      const onQuality = price(
        (await screen.findByRole('button', { name: /^Kjør \(ca\./ }, { timeout: 12000 }))
          .textContent ?? undefined,
      );
      window.location.hash = publishPage;
      const onPublish = price(
        (
          await screen.findByRole(
            'button',
            { name: /^Kjør testspørsmålene \(ca\./ },
            { timeout: 12000 },
          )
        ).textContent ?? undefined,
      );
      expect(onQuality).toBeDefined();
      expect(onPublish).toBe(onQuality);
    },
  );

  it(
    'starts the test run from Publiser and shows the new measurement',
    { timeout: 40000 },
    async () => {
      const posted: string[] = [];
      await renderLive(publishPage, v3On, (url, method) => {
        if (method === 'POST' && /\/eval-runs$/.test(url)) posted.push(url);
        return undefined;
      });
      const run = await screen.findByRole(
        'button',
        { name: /^Kjør testspørsmålene/ },
        { timeout: 12000 },
      );
      fireEvent.click(run);
      await waitFor(() => expect(posted).toHaveLength(1), { timeout: 12000 });
      await waitFor(() => expect(screen.queryByText(/før siste endring$/)).toBeNull(), {
        timeout: 12000,
      });
      expect(posted).toHaveLength(1);
    },
  );

  it(
    '«Kjør testspørsmålene» pressed again before the run shows starts no second run',
    { timeout: 30000 },
    async () => {
      const posted: string[] = [];
      await renderLive(publishPage, v3On, (url, method) => {
        if (/\/eval-runs$/.test(url) && method === 'POST') posted.push(url);
        if (/\/eval-runs$/.test(url) && method === 'GET' && posted.length)
          return new Promise<never>(() => undefined) as unknown as Response;
        return undefined;
      });
      fireEvent.click(
        await screen.findByRole('button', { name: /^Kjør testspørsmålene/ }, { timeout: 12000 }),
      );
      await waitFor(() => expect(posted.length).toBeGreaterThan(0));
      await new Promise((resolve) => setTimeout(resolve, 200));
      const once = posted.length;
      fireEvent.click(screen.getByRole('button', { name: /^Kjør testspørsmålene/ }));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(posted).toHaveLength(once);
      expect(once).toBeLessThanOrEqual(2);
    },
  );

  it(
    'shows Publiser as unavailable with the reason while something blocks it',
    { timeout: 30000 },
    async () => {
      await renderLive(publishPage, v3On);
      await screen.findByRole('heading', { name: 'Må fikses før publisering' }, { timeout: 12000 });
      const publish = screen.getAllByRole('button', { name: 'Publiser' }).at(-1) as HTMLElement;
      await waitFor(() => expect(publish.getAttribute('aria-disabled')).toBe('true'));
      const reason = document.getElementById(publish.getAttribute('aria-describedby') ?? '');
      const items = screen
        .getByRole('heading', { name: 'Må fikses før publisering' })
        .closest('section')
        ?.querySelectorAll('li').length;
      expect(reason?.textContent).toContain('«Må fikses før publisering»');
      if ((items ?? 0) > 1) expect(reason?.textContent).toContain(`${items} punktene`);
    },
  );

  it(
    'lets Publiser try again after a gate refusal and a new passing measurement',
    { timeout: 40000 },
    async () => {
      let publishes = 0;
      await renderLive(publishPage, v3On, (url, method) => {
        if (method === 'POST' && /\/definitions$/.test(url)) {
          publishes += 1;
          if (publishes === 1)
            return new Response(
              JSON.stringify({
                title: 'Avvist',
                status: 422,
                errors: [
                  {
                    path: 'spec.evaluation',
                    message: 'refused by evaluation gates (andel-bestatt)',
                  },
                ],
              }),
              { status: 422, headers: { 'content-type': 'application/problem+json' } },
            );
        }
        return noGates(url, method);
      });
      const publish = async () => {
        const button = (await screen.findAllByRole('button', { name: 'Publiser' })).at(
          -1,
        ) as HTMLElement;
        await waitFor(() => expect(button.getAttribute('aria-disabled')).toBeNull(), {
          timeout: 12000,
        });
        fireEvent.click(button);
      };
      fireEvent.click(
        await screen.findByRole('button', { name: /^Bekreft risikonivå/ }, { timeout: 12000 }),
      );
      await publish();
      await waitFor(() => expect(publishes).toBe(1), { timeout: 12000 });
      await screen.findByRole('heading', { name: 'Må fikses før publisering' }, { timeout: 12000 });

      window.location.hash = '#/services/rapportassistenten/quality';
      await screen.findByRole('table', { name: 'I bruk mot testutgaven' }, { timeout: 12000 });
      window.location.hash = publishPage;
      await publish();
      await waitFor(() => expect(publishes).toBe(2), { timeout: 12000 });
    },
  );

  it(
    'asks for the risk level with one control only while the risk step is on',
    { timeout: 30000 },
    async () => {
      await renderLive(publishPage, riskStepOn);
      await screen.findByRole('heading', { name: 'Risiko og KI-forordningen' }, { timeout: 12000 });
      expect(screen.queryByRole('checkbox', { name: /er fortsatt riktig/ })).toBeNull();
      expect(screen.getAllByRole('button', { name: 'Bekreft risikonivå' })).toHaveLength(1);
    },
  );

  it('marks no tab as current on the publish page', { timeout: 30000 }, async () => {
    await renderLive(publishPage, v3On);
    await screen.findByRole('heading', { name: /^Publiser / }, { timeout: 12000 });
    expect(screen.queryAllByRole('tab', { selected: true })).toHaveLength(0);
  });

  it('says everything in the testutgave goes out together', { timeout: 30000 }, async () => {
    await renderLive(publishPage, v3On);
    expect(
      await screen.findByText('Alt under går ut samtidig.', undefined, { timeout: 12000 }),
    ).toBeTruthy();
  });
});

const publishedSpec = (exampleServices.find((x) => x.id === 'rapportassistenten')?.latest
  .definition ?? {}) as { spec: Record<string, unknown> };

const withDraft = (spec: Record<string, unknown>, riskStep = false) => ({
  features: {
    flags: { tenant: { riskStep } },
    quality: {
      drafts: {
        rapportassistenten: {
          definition: { ...publishedSpec, spec: { ...publishedSpec.spec, ...spec } },
        },
      },
    },
  },
});

const checksSay =
  (problems: { path: string; message: string }[], also?: (url: string) => Response | undefined) =>
  (url: string, method: string) =>
    method === 'GET' && /\/tenants\/[^/]+\/gates$/.test(url)
      ? json({ data: [] })
      : method === 'GET' && /\/services\/rapportassistenten\/draft\/checks$/.test(url)
        ? json({
            service: 'rapportassistenten',
            revision: 1,
            ready: problems.length === 0,
            problems,
          })
        : method === 'GET'
          ? also?.(url)
          : undefined;

const publishButton = () =>
  screen.getAllByRole('button', { name: 'Publiser' }).at(-1) as HTMLElement;

describe('Publiser and the risk confirmation', () => {
  it(
    'stamps the risk level confirmed with «Bekreft risikonivå» on publish, keeping the unmasked input, while the risk step is on',
    { timeout: 30000 },
    async () => {
      const unmaskedInput = [{ mediaType: 'text/plain', reason: 'Innsendte skjemaer må leses' }];
      const posted: unknown[] = [];
      const answer = checksSay([]);
      await renderLive(
        publishPage,
        withDraft(
          {
            riskClass: 'limited',
            riskConfirmation: {
              by: 'employee:ansattporten:kari',
              at: '2026-11-10T09:30:00Z',
              reasons: [],
              riskClass: 'minimal',
              unmaskedInput,
            },
          },
          true,
        ),
        (url, method, init) => {
          if (method === 'POST' && /\/definitions$/.test(url))
            posted.push(JSON.parse(String(init?.body)));
          return answer(url, method);
        },
      );
      const reason = (await screen.findByRole(
        'textbox',
        { name: 'Hvorfor publiserer du?' },
        { timeout: 12000 },
      )) as HTMLTextAreaElement;
      fireEvent.change(reason, { target: { value: 'Retter oppsettet før bruk' } });
      fireEvent.click(screen.getByRole('button', { name: 'Bekreft risikonivå' }));
      await waitFor(() => expect(publishButton().getAttribute('aria-disabled')).toBeNull());
      fireEvent.click(publishButton());
      await waitFor(() => expect(posted).toHaveLength(1), { timeout: 12000 });
      expect(posted[0]).toMatchObject({
        definition: { spec: { riskConfirmation: { riskClass: 'limited', unmaskedInput } } },
      });
    },
  );

  it(
    'lists an unconfirmed risk the check reports once, and «Bekreft risikonivå» answers it, while the risk step is on',
    { timeout: 30000 },
    async () => {
      await renderLive(
        publishPage,
        withDraft({ riskClass: 'high', riskConfirmation: undefined }, true),
        checksSay([
          {
            path: 'spec.riskConfirmation',
            message:
              'risk class high must be confirmed by a person with the publish right before publishing',
          },
        ]),
      );
      const missing = (
        await screen.findByRole(
          'heading',
          { name: 'Må fikses før publisering' },
          { timeout: 12000 },
        )
      ).closest('section') as HTMLElement;
      await waitFor(() => expect(within(missing).getAllByRole('listitem')).toHaveLength(1));
      fireEvent.click(screen.getByRole('button', { name: 'Bekreft risikonivå' }));
      await waitFor(() => expect(publishButton().getAttribute('aria-disabled')).toBeNull());
    },
  );

  it(
    'keeps Publiser locked by a risk problem publishing cannot stamp',
    { timeout: 30000 },
    async () => {
      await renderLive(
        publishPage,
        withDraft({ riskClass: undefined, riskConfirmation: undefined }),
        checksSay([{ path: 'spec.riskClass', message: 'Required' }]),
      );
      await screen.findByRole('heading', { name: 'Risiko og KI-forordningen' }, { timeout: 12000 });
      await waitFor(() => expect(publishButton().getAttribute('aria-disabled')).toBe('true'));
    },
  );
});

describe('Publiser while the risk step is off', () => {
  const publishing = async (spec: Record<string, unknown>) => {
    const posted: { definition: { spec: Record<string, unknown> } }[] = [];
    const answer = checksSay([]);
    await renderLive(publishPage, withDraft(spec), (url, method, init) => {
      if (method === 'POST' && /\/definitions$/.test(url))
        posted.push(JSON.parse(String(init?.body)) as (typeof posted)[number]);
      return answer(url, method);
    });
    const reason = await screen.findByRole(
      'textbox',
      { name: 'Hvorfor publiserer du?' },
      { timeout: 12000 },
    );
    fireEvent.change(reason, { target: { value: 'Retter oppsettet før bruk' } });
    return posted;
  };

  it(
    'publishes a minimal service with no risk level section and no risk blocker',
    { timeout: 30000 },
    async () => {
      const posted = await publishing({ riskClass: 'minimal', riskConfirmation: undefined });
      expect(screen.queryByRole('heading', { name: 'Risikonivå' })).toBeNull();
      expect(screen.queryByRole('radio', { name: 'Minimal risiko' })).toBeNull();
      expect(screen.queryByText(/Bekreft risikonivå|må bekreftes/)).toBeNull();
      await waitFor(() => expect(publishButton().getAttribute('aria-disabled')).toBeNull());
      fireEvent.click(publishButton());
      await waitFor(() => expect(posted).toHaveLength(1), { timeout: 12000 });
      expect(posted[0]?.definition.spec.riskClass).toBe('minimal');
      expect(posted[0]?.definition.spec.riskConfirmation).toBeUndefined();
    },
  );

  it(
    'puts keyboard focus on the message that the service is published, after Publiser',
    { timeout: 30000 },
    async () => {
      await publishing({ riskClass: 'minimal', riskConfirmation: undefined });
      await waitFor(() => expect(publishButton().getAttribute('aria-disabled')).toBeNull());
      publishButton().focus();
      fireEvent.click(publishButton());
      await waitFor(
        () => {
          expect(window.location.hash).toBe('#/services/rapportassistenten/setup');
          expect(screen.queryByRole('heading', { name: /^Publiser / })).toBeNull();
          const status = screen.getByText(/^Rapportassistenten er publisert som versjon \d+\.$/);
          expect(document.activeElement).toBe(status.closest('[role="status"]'));
        },
        { timeout: 12000 },
      );
    },
  );

  it(
    'says in one line that a limited service must confirm its risk level, and confirms it there',
    { timeout: 30000 },
    async () => {
      const posted = await publishing({ riskClass: 'limited', riskConfirmation: undefined });
      const missing = (
        await screen.findByRole(
          'heading',
          { name: 'Må fikses før publisering' },
          { timeout: 12000 },
        )
      ).closest('section') as HTMLElement;
      const line = within(missing)
        .getByText('Risikonivået «Begrenset risiko» må bekreftes før publisering.')
        .closest('li') as HTMLElement;
      expect(screen.queryByRole('heading', { name: 'Risikonivå' })).toBeNull();
      expect(screen.queryByRole('radio', { name: 'Begrenset risiko' })).toBeNull();
      fireEvent.click(within(line).getByRole('button', { name: /^Bekreft risikonivå/ }));
      await waitFor(() => expect(publishButton().getAttribute('aria-disabled')).toBeNull());
      expect(screen.queryByText(/må bekreftes/)).toBeNull();
      fireEvent.click(publishButton());
      await waitFor(() => expect(posted).toHaveLength(1), { timeout: 12000 });
      expect(posted[0]?.definition.spec.riskConfirmation).toMatchObject({ riskClass: 'limited' });
    },
  );

  it(
    'offers the confirm for a high risk the check reports, so the blocker always has a button',
    { timeout: 30000 },
    async () => {
      await renderLive(
        publishPage,
        withDraft({ riskClass: 'high', riskConfirmation: undefined }),
        checksSay([
          {
            path: 'spec.riskConfirmation',
            message:
              'risk class high must be confirmed by a person with the publish right before publishing',
          },
        ]),
      );
      const missing = (
        await screen.findByRole(
          'heading',
          { name: 'Må fikses før publisering' },
          { timeout: 12000 },
        )
      ).closest('section') as HTMLElement;
      await waitFor(() => expect(within(missing).getAllByRole('listitem')).toHaveLength(1));
      expect(
        within(missing).getByText('Risikonivået «Høy risiko» må bekreftes før publisering.'),
      ).toBeTruthy();
      fireEvent.click(within(missing).getByRole('button', { name: /^Bekreft risikonivå/ }));
      await waitFor(() => expect(publishButton().getAttribute('aria-disabled')).toBeNull());
    },
  );

  it(
    'says the risk level is confirmed, and moves focus there, once its line is confirmed',
    { timeout: 30000 },
    async () => {
      await publishing({ riskClass: 'limited', riskConfirmation: undefined });
      const confirm = await screen.findByRole(
        'button',
        { name: /^Bekreft risikonivå/ },
        { timeout: 12000 },
      );
      expect(screen.queryByText('Risikonivået er bekreftet.')).toBeNull();
      fireEvent.click(confirm);
      const done = await screen.findByText('Risikonivået er bekreftet.', {}, { timeout: 12000 });
      expect(done.getAttribute('role')).toBe('status');
      await waitFor(() => expect(document.activeElement).toBe(done));
    },
  );

  it(
    'asks for the risk level of a service with none, and keeps the choice in view after a pick',
    { timeout: 30000 },
    async () => {
      await publishing({ riskClass: undefined, riskConfirmation: undefined });
      fireEvent.click(
        await screen.findByRole('radio', { name: 'Minimal risiko' }, { timeout: 12000 }),
      );
      await waitFor(() =>
        expect(
          (screen.getByRole('radio', { name: 'Minimal risiko' }) as HTMLInputElement).checked,
        ).toBe(true),
      );
      expect(screen.getByRole('heading', { name: 'Risikonivå' })).toBeTruthy();
      expect(screen.getByRole('radio', { name: 'Begrenset risiko' })).toBeTruthy();
    },
  );

  it(
    'says the risk level is confirmed, and moves focus there, when it was picked on the page',
    { timeout: 30000 },
    async () => {
      await publishing({ riskClass: undefined, riskConfirmation: undefined });
      fireEvent.click(
        await screen.findByRole('radio', { name: 'Begrenset risiko' }, { timeout: 12000 }),
      );
      fireEvent.click(
        await screen.findByRole('button', { name: /^Bekreft risikonivå/ }, { timeout: 12000 }),
      );
      const done = await screen.findByText('Risikonivået er bekreftet.', {}, { timeout: 12000 });
      expect(done.getAttribute('role')).toBe('status');
      await waitFor(() => expect(document.activeElement).toBe(done));
      expect(screen.getAllByText('Risikonivået er bekreftet.')).toHaveLength(1);
    },
  );

  it(
    'draws the confirm in the list of what must be fixed as a link, like «Gå dit» beside it',
    { timeout: 30000 },
    async () => {
      await publishing({ riskClass: 'limited', riskConfirmation: undefined });
      const confirm = await screen.findByRole(
        'button',
        { name: /^Bekreft risikonivå/ },
        { timeout: 12000 },
      );
      expect(confirm.classList.contains('ds-link')).toBe(true);
      expect(confirm.classList.contains('link-button')).toBe(false);
    },
  );

  it(
    'sends a risk level the check refuses to Avansert, Risiko og sikkerhet, where the level is set',
    { timeout: 30000 },
    async () => {
      const answer = checksSay([]);
      await renderLive(
        publishPage,
        withDraft({ riskClass: 'high', riskConfirmation: undefined }),
        (url, method) =>
          method === 'POST' && /\/definitions\/validate$/.test(url)
            ? new Response(
                JSON.stringify({
                  title: 'Invalid definition',
                  status: 422,
                  errors: [
                    { path: 'spec.riskClass', message: 'high-risk services are not offered yet' },
                  ],
                }),
                { status: 422, headers: { 'content-type': 'application/problem+json' } },
              )
            : answer(url, method),
      );
      const refused = (
        await screen.findByText(
          'Risiko og KI-forordningen: high-risk services are not offered yet',
          {},
          { timeout: 12000 },
        )
      ).closest('li') as HTMLElement;
      expect(
        within(refused)
          .getByRole('link', { name: /^Gå dit/ })
          .getAttribute('href'),
      ).toBe('#/services/rapportassistenten/advanced/access');
    },
  );

  it(
    'leaves out «Du må bekrefte» under Avansert for a minimal service, which publishes without',
    { timeout: 30000 },
    async () => {
      await renderLive(
        '#/services/rapportassistenten/advanced/access',
        withDraft({ riskClass: 'minimal', riskConfirmation: undefined }),
      );
      fireEvent.click(
        await screen.findByRole('button', { name: /Velg et annet nivå/ }, { timeout: 12000 }),
      );
      await screen.findByRole('radio', { name: 'Minimal risiko' }, { timeout: 12000 });
      expect(screen.queryByText('Du må bekrefte før tjenesten kan publiseres.')).toBeNull();
    },
  );

  it(
    'keeps «Du må bekrefte» under Avansert for a limited service, which must confirm',
    { timeout: 30000 },
    async () => {
      await renderLive(
        '#/services/rapportassistenten/advanced/access',
        withDraft({ riskClass: 'limited', riskConfirmation: undefined }),
      );
      fireEvent.click(
        await screen.findByRole('button', { name: /Velg et annet nivå/ }, { timeout: 12000 }),
      );
      expect(
        await screen.findByText(
          'Du må bekrefte før tjenesten kan publiseres.',
          {},
          { timeout: 12000 },
        ),
      ).toBeTruthy();
    },
  );
});

describe('what the publish page says is missing', () => {
  it('shows the reason a check gives for a missing area', { timeout: 30000 }, async () => {
    await renderLive(
      publishPage,
      withDraft({}),
      checksSay([
        {
          path: 'spec.knowledge.datasets[0].dataset',
          message:
            'Dokumentsamlingen kudos lagres utenfor EU/EØS. Tjenesten krever at data behandles i EU/EØS.',
        },
      ]),
    );
    expect(
      await screen.findByText(/Dokumentsamlingen kudos lagres utenfor EU\/EØS/, undefined, {
        timeout: 12000,
      }),
    ).toBeTruthy();
    await waitFor(() => expect(publishButton().getAttribute('aria-disabled')).toBe('true'));
  });

  it(
    'shows a new model with the one in use and the one after publishing',
    { timeout: 30000 },
    async () => {
      const model = publishedSpec.spec.model as Record<string, unknown>;
      await renderLive(
        publishPage,
        withDraft({ model: { ...model, primary: 'foundry-openai/gpt-4.1' } }),
        checksSay([]),
      );
      const after = await screen.findByText(
        /gpt-4\.1/i,
        { selector: 'strong' },
        { timeout: 12000 },
      );
      const line = after.closest('li') as HTMLElement;
      expect(within(line).getByLabelText('blir')).toBeTruthy();
    },
  );
});
