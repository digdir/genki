import { catalogueProblems } from '@genai/i18n';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { problem } from '../http.js';
import { setup } from '../testkit.js';
import {
  densityProblem,
  filmStyleProblem,
  pageProblem,
  sceneProblem,
  stepSoundProblem,
} from '@genai/contracts';
import { researchLimitReached, researchOff } from '../research-turns.js';
import {
  en,
  localeMiddleware,
  nb,
  requestLocale,
  t,
  translateMessage,
  translateRunError,
} from './index.js';

const app = new Hono();
app.use('*', localeMiddleware);
app.get('/nope', (c) => problem(c, 401, 'Du er ikke logget inn'));
app.get('/missing', (c) => problem(c, 404, 'Not found'));
app.get('/reason', (c) =>
  problem(c, 400, t('problems.reasonTooShort', { count: 10 }), {
    errors: [{ path: 'change-reason', message: 'Skriv en begrunnelse på minst 10 tegn.' }],
  }),
);
app.get('/file', (c) => problem(c, 404, 'no file rapport.pdf'));
app.get('/input', (c) =>
  c.json(
    {
      type: 'about:blank',
      title: 'Ugyldig input',
      status: 400,
      detail: '«År» må fylles ut. Fyll ut skjemaet eller skriv et spørsmål.',
      code: 'invalid_input',
      errors: [
        { path: 'year', message: '«År» må fylles ut.' },
        { path: 'query', message: 'Fyll ut skjemaet eller skriv et spørsmål.' },
      ],
    },
    400,
  ),
);
app.get('/openai', (c) =>
  c.json({ error: { message: '`model` is required.', code: 'missing_model' } }, 400),
);
app.get('/plain', (c) => c.json({ locale: requestLocale() }));

interface Body {
  title: string;
  errors: { path: string; message: string }[];
  [field: string]: unknown;
}
const body = async (response: Response | Promise<Response>) =>
  (await (await response).json()) as Body;

const get = (path: string, language?: string) =>
  app.request(path, language ? { headers: { 'accept-language': language } } : {});

describe('API languages', () => {
  it('has a complete English catalogue', () => {
    expect(catalogueProblems(nb, en)).toEqual([]);
  });

  it('translates problem details to the requested language and keeps them without a header', async () => {
    expect((await body(get('/nope', 'en-GB,en;q=0.9'))).title).toBe('You are not signed in');
    expect((await body(get('/nope'))).title).toBe('Du er ikke logget inn');
    const reason = await body(get('/reason', 'en'));
    expect(reason.title).toBe('Write a reason of at least 10 characters.');
    expect(reason.errors[0]).toEqual({
      path: 'change-reason',
      message: 'Write a reason of at least 10 characters.',
    });
    const response = await get('/nope', 'en');
    expect(response.headers.get('content-language')).toBe('en');
    expect(response.headers.get('content-type')).toContain('application/problem+json');
    expect(response.status).toBe(401);
  });

  it('shows residency and kernel limit messages in bokmål on bokmål screens', () => {
    expect(translateMessage('model foundry/x runs in global, outside norway', 'nb')).toBe(
      'Modellen «foundry/x» kan behandle data utenfor EU/EØS, men tjenesten krever at data behandles i Norge.',
    );
    expect(translateMessage('task emitted more than 10000 events', 'nb')).toBe(
      'Kjøringen ble stoppet fordi den laget mer enn 10000 hendelser.',
    );
  });

  it("shows a knowledge run's nothing-searchable error in bokmål on bokmål screens", () => {
    // The worker's nothingSearchableMessage, word for word: the lookup matches the English text.
    expect(
      translateMessage(
        'the run wrote nothing searchable: every document it indexed was skipped or failed',
        'nb',
      ),
    ).toBe(
      'innlesingen skrev ingenting som er søkbart: alle dokumentene den leste ble hoppet over eller feilet',
    );
  });

  it("shows a JSONL run's line and fetch errors in bokmål on bokmål screens", () => {
    expect(translateMessage('JSONL line 12 is not valid JSON', 'nb')).toBe(
      'JSONL-linje 12 er ikke gyldig JSON',
    );
    expect(translateMessage('JSONL line 3 is not a JSON object', 'nb')).toBe(
      'JSONL-linje 3 er ikke et JSON-objekt',
    );
    expect(translateMessage('the JSONL file has no key sektor', 'nb')).toBe(
      'JSONL-filen har ingen nøkkel sektor',
    );
    expect(translateMessage('the JSONL file could not be fetched (http_404)', 'nb')).toBe(
      'JSONL-filen kunne ikke hentes (http_404)',
    );
    expect(translateMessage('the JSONL scratch file could not be made (ENOTDIR)', 'nb')).toBe(
      'den midlertidige JSONL-filen kunne ikke lages (ENOTDIR)',
    );
    expect(translateMessage('a JSONL source takes no lookups', 'nb')).toBe(
      'en JSONL-kilde tar ingen oppslag',
    );
  });

  it('shows a refused listing and the refusal inside it in the same language, both ways', () => {
    // The worker's sourceRefusedMessage around a source's own message, word for word.
    const english =
      'the source refused the listing, and sending the run back gets the same answer: JSONL line 2 is not valid JSON';
    const bokmal =
      'kilden avviste innlesingen, og å sende kjøringen tilbake gir samme svar: JSONL-linje 2 er ikke gyldig JSON';
    expect(translateRunError(english, 'nb')).toBe(bokmal);
    expect(translateRunError(bokmal, 'en')).toBe(english);
    expect(translateRunError(english, 'en')).toBe(english);
  });

  it.each([
    [
      'Website answered HTTP 404 for https://www.example.no/sitemap.xml',
      'Nettstedet svarte med HTTP 404 for https://www.example.no/sitemap.xml',
    ],
    ['Sitemap has more than 5 sitemaps', 'Nettstedskartet viser til mer enn 5 nettstedskart'],
    [
      '10 documents failed to import; stopping the run',
      'kjøringen stoppet fordi for mange dokumenter feilet: 10',
    ],
    [
      'www.example.no refused 10 requests in a row (HTTP 403, cf-mitigated: challenge)',
      'www.example.no avviste 10 forespørsler på rad (HTTP 403, cf-mitigated: challenge)',
    ],
    [
      'opensearch index for dataset digdir/sider needs vectors, but no embedding model is configured',
      'opensearch-indeksen for dokumentsamlingen digdir/sider trenger vektorer, men ingen vektormodell er satt opp',
    ],
    [
      'opensearch index for dataset digdir/sider expects 1024 dimensions, but embedder e5 returns 768',
      'opensearch-indeksen for dokumentsamlingen digdir/sider venter 1024 dimensjoner, men vektormodellen e5 gir 768',
    ],
    ['fetch failed', 'fikk ikke kontakt med serveren'],
    [
      'the source refused the listing, and sending the run back gets the same answer: the uploaded Parquet file is not in the dataset',
      'kilden avviste innlesingen, og å sende kjøringen tilbake gir samme svar: den opplastede Parquet-filen finnes ikke i datasettet',
    ],
    [
      'the source refused the listing, and sending the run back gets the same answer: CELLAR refused the query works at offset 0, HTTP 400',
      'kilden avviste innlesingen, og å sende kjøringen tilbake gir samme svar: CELLAR avviste spørringen works fra posisjon 0, HTTP 400',
    ],
    [
      'CELLAR refused the query works at offset 0, HTTP 400: Virtuoso 37000',
      'CELLAR avviste spørringen works fra posisjon 0, HTTP 400: Virtuoso 37000',
    ],
  ])('shows the run error "%s" in bokmål on a bokmål screen', (english, bokmal) => {
    expect(translateRunError(english, 'nb')).toBe(bokmal);
    expect(translateRunError(bokmal, 'en')).toBe(english);
  });

  it('leaves a run error it has no entry for as it is, never half-translated', () => {
    expect(translateRunError('embedding failed', 'nb')).toBe('embedding failed');
  });

  it('shows every refusal of a demo scene or page in bokmål on bokmål screens', () => {
    for (const scene of [
      {},
      { template: 'title', base: 'x', nope: 1 },
      { template: 'board', title: 'T', columns: [] },
      { template: 'board', title: 'T', columns: [{ title: 'K' }] },
      { template: 'code', title: 'K', definition: 'x', lines: 2 },
      { template: 'close' },
    ]) {
      const english = sceneProblem(scene) ?? '';
      expect(translateMessage(english, 'nb')).not.toBe(english);
    }
    expect(translateMessage(pageProblem('//x') ?? '', 'nb')).toMatch(/^page er en sti/);
  });

  it('shows every refusal of a recorder scene, style, density or sound in bokmål on bokmål screens', () => {
    const recorded = (scene: unknown) => sceneProblem(scene, 'recorder');
    for (const english of [
      recorded({ template: 'title', logo: true, reveal: 'yes' }),
      recorded({ template: 'title', title: 'T', reveal: true }),
      recorded({ template: 'screen', title: 'T', series: { n: 3, of: 2 } }),
      recorded({ template: 'diagram', parts: ['a'] }),
      recorded({ template: 'diagram', centre: 'KI', parts: [] }),
      recorded({ template: 'diagram', centre: 'KI', parts: ['a'], groups: [] }),
      filmStyleProblem('pink'),
      densityProblem('huge'),
      stepSoundProblem({ music: 'pulse' }),
      stepSoundProblem({ music: 'loud' }),
      stepSoundProblem({ effect: 'boom' }),
      stepSoundProblem({ cardEffect: 'bang' }),
    ]) {
      expect(english).toBeDefined();
      expect(translateMessage(english ?? '', 'nb')).not.toBe(english);
    }
  });

  it('names a variant a variant, never a mode, in bokmål validation messages', () => {
    expect(
      translateMessage('the first variant is the default and must be a chat variant', 'nb'),
    ).toBe('Den første varianten er standard og må kunne brukes i chat.');
    expect(translateMessage('duplicate variant rask', 'nb')).toBe(
      'Varianten «rask» finnes to ganger.',
    );
    expect(translateMessage('no published step flow arsrapport-forst@1', 'nb')).toBe(
      'Arbeidsflyten arsrapport-forst@1 er ikke publisert.',
    );
  });

  it('shows version pin problems from metadata.version in bokmål on bokmål screens', () => {
    expect(translateMessage('`metadata.version` must be a positive whole number.', 'nb')).toBe(
      '`metadata.version` må være et positivt heltall.',
    );
    expect(
      translateMessage(
        '`GenAI-Version` asks for version 3 and `metadata.version` for version 2. Send one version.',
        'nb',
      ),
    ).toBe('`GenAI-Version` ber om versjon 3 og `metadata.version` om versjon 2. Send én versjon.');
  });

  it('exposes the request locale to handlers', async () => {
    expect(await body(get('/plain', 'en'))).toEqual({ locale: 'en' });
    expect(await body(get('/plain'))).toEqual({ locale: 'nb' });
    expect(await body(get('/reason', 'nb'))).toMatchObject({
      title: 'Skriv en begrunnelse på minst 10 tegn.',
    });
  });

  it('picks the most specific template and keeps machine-readable fields', async () => {
    expect((await body(get('/file', 'nb'))).title).toBe('ingen fil rapport.pdf');
    const input = await body(get('/input', 'en'));
    expect(input).toMatchObject({
      title: 'Invalid input',
      code: 'invalid_input',
      detail: '«År» must be filled in. Fill in the form or write a question.',
      errors: [{ path: 'year' }, { path: 'query' }],
    });
    expect(await body(get('/openai', 'nb'))).toEqual({
      error: { message: '`model` er påkrevd.', code: 'missing_model' },
    });
  });

  const refusal = async (message: string, language: string) => {
    const refusing = new Hono();
    refusing.use('*', localeMiddleware);
    refusing.get('/', (c) => c.json({ error: { message, code: 'refused' } }, 400));
    const answer = await body(refusing.request('/', { headers: { 'accept-language': language } }));
    return (answer.error as { message: string }).message;
  };

  it("refuses deep research past the monthly cap in the reader's language", async () => {
    expect(await refusal(researchLimitReached, 'nb')).toBe(
      'Månedens dyp research for denne tjenesten er brukt opp.',
    );
    expect(await refusal(researchLimitReached, 'en')).toBe(
      "This month's deep research allowance for this service is used up.",
    );
  });

  it("says a service has no deep research in the reader's language, from the API and the adapter alike", async () => {
    expect(await refusal(researchOff, 'nb')).toBe('Tjenesten har ikke dyp research.');
    expect(await refusal('This service has no deep research.', 'nb')).toBe(
      'Tjenesten har ikke dyp research.',
    );
    expect(await refusal(researchOff, 'en')).toBe('This service has no deep research.');
  });

  it('translates problems from the real app in both directions', async () => {
    const { app: real } = setup();
    const call = (path: string, language: string, init: RequestInit = {}) =>
      real.request(path, {
        ...init,
        headers: {
          'accept-language': language,
          'change-reason': 'kort',
          'content-type': 'application/json',
        },
      });
    expect((await body(call('/nowhere', 'nb'))).title).toBe('Fant ikke');
    expect((await body(call('/nowhere', 'en'))).title).toBe('Not found');
    const unreasoned = await call('/definitions', 'en', { method: 'POST', body: '{}' });
    expect(await body(unreasoned)).toMatchObject({
      title: 'Invalid request',
      errors: [{ path: 'change-reason', message: 'Write a reason of at least 10 characters.' }],
    });
    const nbInvalid = await call('/definitions', 'nb', { method: 'POST', body: '{}' });
    expect((await body(nbInvalid)).title).toBe('Ugyldig forespørsel');
    const unsigned = await call('/definitions/validate', 'nb', {
      method: 'POST',
      body: JSON.stringify({ definition: {} }),
    });
    expect(unsigned.status).toBe(401);
    expect((await body(unsigned)).title).toBe('Ikke autentisert');
    expect((await body(real.request('/nowhere'))).title).toBe('Not found');
  });
});
