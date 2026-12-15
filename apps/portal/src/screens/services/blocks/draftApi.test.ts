import { HttpError, NotAsked, profileOf } from '@genai/ui-assembly';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../api/error';
import type { PlaygroundStreamEvent } from '../../../api/playground';
import { exampleOrganisationFigure } from '../../../data/playground';
import { answered, definition, fakeClient as fake, gate, result } from './draft.test-utils';
import { createDraftApi, narrowedDefinition, type DraftApiOptions } from './draftApi';
import type { DraftSource, RunProblem } from './draftService';

const at = '2026-10-07T10:00:00Z';
const now = () => new Date(at).getTime();

const failed: PlaygroundStreamEvent = {
  event: 'failed',
  setup: 'setup',
  problem: { status: 502, title: 'Feil' },
};

const drain = async <E>(events: AsyncGenerator<E, void>) => {
  const all: E[] = [];
  for await (const event of events) all.push(event);
  return all;
};

type Asked = Partial<Parameters<ReturnType<typeof createDraftApi>['ask']>[0]>;

const ask = (draftApi: ReturnType<typeof createDraftApi>, question: string, more: Asked = {}) =>
  drain(
    draftApi.ask({
      question,
      model: 'byggesak__default',
      steps: true,
      signal: new AbortController().signal,
      ...more,
    }),
  );

const draft = (
  source: DraftSource | undefined,
  events: Parameters<typeof fake>[0] = answered('Svar'),
  more: Parameters<typeof fake>[1] = {},
  options: Partial<DraftApiOptions> = {},
) => {
  const made = fake(events, more);
  return {
    ...made,
    draftApi: createDraftApi({
      api: made.api,
      tenant: 'eksempel',
      source: () => source,
      name: 'Prøveområde',
      now,
      ...options,
    }),
  };
};

describe('the draft API for the try view', () => {
  it('runs each question as a playground run of the draft, with the turns so far as history', async () => {
    const { draftApi, requests } = draft({ definition, files: { 'instruks.md': 'Svar kort.' } });
    await ask(draftApi, 'Trenger jeg søknad for en garasje?');
    await ask(draftApi, 'Og for en carport?', { conversationId: 'draft-1' });
    expect(requests[0]?.setup.service).toEqual({
      id: 'byggesak',
      version: 'draft',
      variant: 'default',
      definition,
      files: { 'instruks.md': 'Svar kort.' },
    });
    expect(requests[0]?.setup.model).toBe('modell-b');
    expect(requests[0]?.history).toBeUndefined();
    expect(requests[1]?.history).toEqual([
      { role: 'user', text: 'Trenger jeg søknad for en garasje?' },
      { role: 'assistant', text: 'Svar' },
    ]);
  });

  it("sends a question's files with it, and the thread's earlier files with every later question", async () => {
    const { draftApi, requests } = draft({ definition });
    const notat = new File(['Søker: Eksempel IL'], 'notat.txt', { type: 'text/plain' });
    await ask(draftApi, 'Hvem søker?', { files: [notat] });
    await ask(draftApi, 'Og beløpet?', { conversationId: 'draft-1' });
    const sent = {
      name: 'notat.txt',
      mediaType: 'text/plain',
      data: 'U8O4a2VyOiBFa3NlbXBlbCBJTA==',
    };

    expect(requests[0]?.input).toEqual({ text: 'Hvem søker?', files: [sent] });
    expect(requests[1]?.input).toEqual({ text: 'Og beløpet?', files: [sent] });
    const thread = await draftApi.loadThread('draft-1');
    expect(thread.turns.map((turn) => turn.attachments)).toEqual([['notat.txt'], undefined]);
  });

  it('asks each question of the draft as it is when the question is asked', async () => {
    let current: DraftSource = { definition };
    const made = fake(answered('Svar'));
    const draftApi = createDraftApi({
      api: made.api,
      tenant: 'eksempel',
      source: () => current,
      now,
    });
    await ask(draftApi, 'Hei');
    const edited = { ...definition, spec: { ...definition.spec, model: { primary: 'modell-a' } } };
    current = { definition: edited };
    await ask(draftApi, 'Hei igjen', { conversationId: 'draft-1' });
    expect(made.requests[1]?.setup.service?.definition).toEqual(edited);
    expect(made.requests[1]?.setup.model).toBe('modell-a');
  });

  it('keeps the history to the last 20 turns', async () => {
    const { draftApi, requests } = draft({ definition });
    for (let n = 0; n < 12; n += 1)
      await ask(draftApi, `Spørsmål ${n}`, n ? { conversationId: 'draft-1' } : {});
    expect(requests.at(-1)?.history).toHaveLength(20);
    expect(requests.at(-1)?.history?.[0]).toEqual({ role: 'user', text: 'Spørsmål 1' });
  });

  it('passes a step on again with its id when genki gives it a new title (#758)', async () => {
    const step = {
      id: 'e16',
      type: 'tool',
      title: 'Verktøy «state-accounts»',
      summary: 'Pågår',
      at: 0,
      blocks: [],
    };
    const { draftApi } = draft({ definition }, () => [
      { event: 'step', setup: 'setup', step },
      {
        event: 'step',
        setup: 'setup',
        step: { ...step, title: 'Slo opp i Statsregnskapet (DFØ)' },
      },
      {
        event: 'step',
        setup: 'setup',
        step: { ...step, title: 'Slo opp i Statsregnskapet (DFØ)', summary: 'Ferdig' },
      },
      result('Ja'),
    ]);
    const events = await ask(draftApi, 'Julebord?');

    expect(events.filter((e) => e.type === 'step')).toEqual([
      { type: 'step', step: { event: 'step', id: 'e16', label: 'Verktøy «state-accounts»' } },
      {
        type: 'step',
        step: { event: 'step', id: 'e16', label: 'Slo opp i Statsregnskapet (DFØ)' },
      },
    ]);
  });

  it('streams the run’s text, each step once, a retraction, and the answer with its sources by document', async () => {
    const step = {
      id: 's1',
      type: 'search',
      title: 'Søkte i byggereglene',
      summary: '',
      at: 0,
      blocks: [],
    };
    const { draftApi } = draft({ definition }, () => [
      { event: 'step', setup: 'setup', step },
      { event: 'step', setup: 'setup', step: { ...step, summary: 'ferdig' } },
      { event: 'delta', setup: 'setup', text: 'Tenk', channel: 'reasoning' },
      { event: 'delta', setup: 'setup', text: 'Nei', channel: 'answer' },
      { event: 'retract', setup: 'setup', reason: 'guardrail' },
      { event: 'delta', setup: 'compareWith', text: 'Annet', channel: 'answer' },
      { event: 'delta', setup: 'setup', text: 'Ja', channel: 'answer' },
      result('Ja'),
    ]);
    const events = await ask(draftApi, 'Trenger jeg søknad?');
    expect(events.map((e) => e.type)).toEqual([
      'conversation',
      'step',
      'reasoning',
      'text',
      'retract',
      'text',
      'done',
    ]);
    expect(events[1]).toEqual({
      type: 'step',
      step: { event: 'step', id: 's1', label: 'Søkte i byggereglene' },
    });
    const done = events.at(-1);
    expect(done?.type === 'done' && done.answer.sources).toEqual([
      {
        title: 'Plan- og bygningsloven',
        documentId: 'pbl',
        excerpts: [
          { chunkId: 'c1', text: 'Første utdrag', position: 0 },
          { chunkId: 'c2', text: 'Andre utdrag', position: 3 },
        ],
      },
    ]);
  });

  it("passes on an excerpt's heading, page and link to its page to the preview's Sources block", async () => {
    const pdf = 'https://kudos.dfo.no/dokument/d1/filer/f1.pdf';
    const paged = result('Ja');
    if (paged.event !== 'result') throw new Error('expected a result');
    paged.result.sources = [
      {
        chunkId: 'c1',
        title: 'Evaluering',
        document: 'd1',
        text: 'Funn.',
        headers: ['3 Funn', '3.1 Kommunene'],
        page: 12,
        pageEnd: 13,
        fileUrl: pdf,
      },
      { chunkId: 'c2', title: 'Evaluering', document: 'd1', text: 'Råd.', page: 14 },
    ];
    const { draftApi } = draft({ definition }, () => [paged]);
    const done = (await ask(draftApi, 'Virker ordningen?')).at(-1);
    expect(done?.type === 'done' && done.answer.sources[0]?.excerpts).toEqual([
      {
        chunkId: 'c1',
        text: 'Funn.',
        heading: '3 Funn › 3.1 Kommunene',
        page: 12,
        pageEnd: 13,
        url: `${pdf}#page=12`,
      },
      { chunkId: 'c2', text: 'Råd.', page: 14 },
    ]);
  });

  it('pairs each footnote with the excerpt the run says it cites, also in the kept thread', async () => {
    const cited = result('Ja [1], og nei [2].');
    if (cited.event !== 'result') throw new Error('expected a result');
    cited.result.citations = [
      { index: 2, chunkId: 'c1' },
      { index: 1, chunkId: 'c2' },
    ];
    cited.result.markers = [
      { marker: '1', chunk_id: 'c2', document: 'pbl' },
      { marker: '2', chunk_id: 'c1', document: 'pbl' },
    ];
    const { draftApi } = draft({ definition }, () => [cited]);
    const done = (await ask(draftApi, 'Trenger jeg søknad?')).at(-1);
    const markers = [
      { marker: '1', chunkId: 'c2', documentId: 'pbl' },
      { marker: '2', chunkId: 'c1', documentId: 'pbl' },
    ];
    expect(done?.type === 'done' && done.answer.markers).toEqual(markers);
    expect((await draftApi.loadThread('draft-1')).turns[0]?.answer?.markers).toEqual(markers);
  });

  it('gives the figures of the run with the answer, also in the kept thread', async () => {
    const withFigure = result('Fire virksomheter (figur 1).');
    if (withFigure.event !== 'result') throw new Error('expected a result');
    withFigure.result.figures = [exampleOrganisationFigure];
    const { draftApi } = draft({ definition }, () => [withFigure]);
    const done = (await ask(draftApi, 'Hva ligger under DFD?')).at(-1);
    expect(done?.type === 'done' && done.answer.figures).toEqual([exampleOrganisationFigure]);
    expect((await draftApi.loadThread('draft-1')).turns[0]?.answer?.figures).toEqual([
      exampleOrganisationFigure,
    ]);
  });

  it('keeps the words a footnote rests on, also in the kept thread', async () => {
    const cited = result('Ja [1].');
    if (cited.event !== 'result') throw new Error('expected a result');
    const quote = { type: 'TextQuoteSelector' as const, exact: 'Råd.', prefix: '', suffix: '' };
    cited.result.citations = [{ index: 1, chunkId: 'c2' }];
    cited.result.markers = [{ marker: '1', chunk_id: 'c2', document: 'pbl', quote }];
    const { draftApi } = draft({ definition }, () => [cited]);
    const done = (await ask(draftApi, 'Trenger jeg søknad?')).at(-1);
    const markers = [{ marker: '1', chunkId: 'c2', documentId: 'pbl', quote }];
    expect(done?.type === 'done' && done.answer.markers).toEqual(markers);
    expect((await draftApi.loadThread('draft-1')).turns[0]?.answer?.markers).toEqual(markers);
  });

  it('pairs no footnote with an excerpt when the run gives no markers, since [N] then names a document', async () => {
    const cited = result('Ja [1].');
    if (cited.event !== 'result') throw new Error('expected a result');
    cited.result.citations = [{ index: 1, chunkId: 'c2' }];
    const { draftApi } = draft({ definition }, () => [cited]);
    const done = (await ask(draftApi, 'Trenger jeg søknad?')).at(-1);
    expect(done?.type === 'done' && done.answer).not.toHaveProperty('markers');
    expect((await draftApi.loadThread('draft-1')).turns[0]?.answer).not.toHaveProperty('markers');
  });

  it('numbers each document the run cites by its footnote when the run cites documents, also in the kept thread', async () => {
    const cited = result('Digdir brukte 428 682 kroner [1].');
    if (cited.event !== 'result') throw new Error('expected a result');
    cited.result.sources = [
      { chunkId: 'c1', title: 'Rapport', document: 'pbl', text: 'Les.' },
      {
        chunkId: 'tool:ab12cd34:1',
        title: 'Statsregnskapet (DFØ), 2022: sum',
        document: 'tool:ab12cd34:1',
        text: 'Utgifter: 428 682 kr',
        kind: 'lookup',
      },
    ];
    cited.result.citations = [{ index: 1, chunkId: 'tool:ab12cd34:1' }];
    const { draftApi } = draft({ definition }, () => [cited]);
    const done = (await ask(draftApi, 'Hvor mye brukte Digdir på julebord?')).at(-1);
    const indexes = (sources: readonly { index?: number | undefined }[] | undefined) =>
      sources?.map((s) => s.index);

    expect(done?.type === 'done' && indexes(done.answer.sources)).toEqual([undefined, 1]);
    expect(indexes((await draftApi.loadThread('draft-1')).turns[0]?.answer?.sources)).toEqual([
      undefined,
      1,
    ]);
  });

  it('marks a source from a tool’s own data as a lookup, so «Kilder» names it «Oppslag» (#758)', async () => {
    const looked = result('Digdir brukte 428 682 kroner.');
    if (looked.event !== 'result') throw new Error('expected a result');
    looked.result.sources = [
      {
        chunkId: 'state-accounts:1',
        title: 'Statsregnskapet (DFØ), 2022: sum',
        url: 'https://statsregnskapet.dfo.no/',
        document: 'state-accounts:1',
        text: 'Utgifter: **428 682 kr**',
        kind: 'lookup',
      },
    ];
    const { draftApi } = draft({ definition }, () => [looked]);
    const done = (await ask(draftApi, 'Hvor mye brukte Digdir på julebord?')).at(-1);

    expect(done?.type === 'done' && done.answer.sources[0]).toMatchObject({ kind: 'lookup' });
    expect((await draftApi.loadThread('draft-1')).turns[0]?.answer?.sources?.[0]).toMatchObject({
      kind: 'lookup',
    });
  });

  it('answers with the clarifying question when the run asks one, and says when it found no answer', async () => {
    const asking = result('');
    if (asking.event === 'result')
      asking.result = {
        ...asking.result,
        clarification: { question: 'Hvilken kommune?', options: [] },
      };
    const empty = result('');
    if (empty.event === 'result') empty.result = { ...empty.result, noAnswer: true };
    const done = (await ask(draft({ definition }, () => [asking]).draftApi, 'Hei')).at(-1);
    expect(done?.type === 'done' && done.answer.text).toBe('Hvilken kommune?');
    const none = (await ask(draft({ definition }, () => [empty]).draftApi, 'Hei')).at(-1);
    expect(none?.type === 'done' && none.answer.noAnswer).toBe(true);
  });

  it('fails a question the run fails, with the status it failed with', async () => {
    const { draftApi } = draft({ definition }, () => [
      { event: 'delta', setup: 'setup', text: 'Ja', channel: 'answer' },
      { event: 'failed', setup: 'setup', problem: { status: 429, title: 'Kvoten er brukt opp' } },
    ]);
    const failed = await ask(draftApi, 'Hei').catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(HttpError);
    expect((failed as HttpError).status).toBe(429);
  });

  it('gives a refused request its status, so the assistant says why', async () => {
    const { draftApi } = draft({ definition }, () => {
      throw new ApiError(403, undefined);
    });
    const failed = await ask(draftApi, 'Hei').catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(HttpError);
    expect((failed as HttpError).status).toBe(403);
  });

  it('fails a stopped question and keeps no answer for it, so it is not left streaming', async () => {
    const stop = new AbortController();
    const { draftApi } = draft({ definition }, (): PlaygroundStreamEvent[] => {
      stop.abort();
      return [{ event: 'delta', setup: 'setup', text: 'Ja', channel: 'answer' }, result('Ja')];
    });
    const failed = await ask(draftApi, 'Hei', { signal: stop.signal }).catch((e: unknown) => e);
    expect((failed as Error).name).toBe('AbortError');
    expect(await draftApi.loadThreads()).toEqual([]);
  });

  it('keeps a question stopped on its way in its thread, with the text that had come', async () => {
    const stop = new AbortController();
    const { draftApi } = draft({ definition }, () => [
      { event: 'delta', setup: 'setup', text: 'Ja, ', channel: 'answer' },
      new Promise<void>((resolve) => setTimeout(() => (stop.abort(), resolve()), 0)),
      { event: 'delta', setup: 'setup', text: 'men', channel: 'answer' },
      result('Ja, men'),
    ]);
    const failed = await ask(draftApi, 'Hei', { signal: stop.signal }).catch((e: unknown) => e);
    expect((failed as Error).name).toBe('AbortError');
    expect((await draftApi.loadThread('draft-1')).turns).toEqual([
      {
        id: 'draft-1-1',
        question: 'Hei',
        askedAt: now(),
        answer: { text: 'Ja, ', status: 'aborted', created: now() },
      },
    ]);
  });

  it('keeps a question stopped after its answer came as stopped, as the reader saw it', async () => {
    const stop = new AbortController();
    const { draftApi } = draft({ definition }, () => [
      { event: 'delta', setup: 'setup', text: 'Ja', channel: 'answer' },
      result('Ja'),
      new Promise<void>((resolve) => setTimeout(() => (stop.abort(), resolve()), 0)),
      { event: 'done', quota: { usedPercent: 0, monthlyTokens: 0 } },
    ]);
    await ask(draftApi, 'Hei', { signal: stop.signal }).catch(() => undefined);
    const [turn] = (await draftApi.loadThread('draft-1')).turns;
    expect(turn?.answer).toEqual({ text: 'Ja', status: 'aborted', created: now() });
  });

  it('keeps a question whose answer failed on its way, with the answer’s text that stood and why it failed', async () => {
    const { draftApi } = draft({ definition }, () => [
      { event: 'delta', setup: 'setup', text: 'Tenker', channel: 'reasoning' },
      { event: 'delta', setup: 'setup', text: 'Nei', channel: 'answer' },
      { event: 'retract', setup: 'setup', reason: 'guardrail' },
      { event: 'delta', setup: 'setup', text: 'Ja', channel: 'answer' },
      { event: 'failed', setup: 'setup', problem: { status: 429, title: 'Kvoten er brukt opp' } },
    ]);
    await ask(draftApi, 'Hei').catch(() => undefined);
    expect((await draftApi.loadThread('draft-1')).turns).toEqual([
      {
        id: 'draft-1-1',
        question: 'Hei',
        askedAt: now(),
        answer: { text: 'Ja', status: 'failed', created: now(), failure: { kind: 'busy' } },
      },
    ]);
  });

  it('reads a copy of a thread’s turns, so one read before its answer ends stays as it was read', async () => {
    const held = gate();
    const { draftApi } = draft({ definition }, () => [
      { event: 'delta', setup: 'setup', text: 'Ja', channel: 'answer' },
      held.shut,
      result('Ja'),
    ]);
    const asking = ask(draftApi, 'Hei');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const [read] = (await draftApi.loadThread('draft-1')).turns;
    held.open();
    await asking;
    expect(read?.answer).toBeUndefined();
    expect((await draftApi.loadThread('draft-1')).turns[0]?.answer?.status).toBe('complete');
  });

  it('keeps the question of an answer the reader stops reading, as stopped', async () => {
    const { draftApi } = draft({ definition }, answered('Svar'));
    const answering = draftApi.ask({
      question: 'Hei',
      model: 'byggesak__default',
      steps: true,
      signal: new AbortController().signal,
    });
    await answering.next();
    await answering.return(undefined);
    expect((await draftApi.loadThread('draft-1')).turns).toEqual([
      {
        id: 'draft-1-1',
        question: 'Hei',
        askedAt: now(),
        answer: { text: '', status: 'aborted', created: now() },
      },
    ]);
  });

  it('reads a question asked again in its thread as its latest attempt, as genki’s threads read', async () => {
    let fails = true;
    const { draftApi } = draft({ definition }, () =>
      fails
        ? [{ event: 'delta', setup: 'setup', text: 'Ja', channel: 'answer' }, failed]
        : answered('Svar')(),
    );
    await ask(draftApi, 'Hei  du').catch(() => undefined);
    fails = false;
    await ask(draftApi, ' Hei du ', { conversationId: 'draft-1' });
    expect(
      (await draftApi.loadThread('draft-1')).turns.map((t) => [t.question, t.answer?.status]),
    ).toEqual([[' Hei du ', 'complete']]);
  });

  it('sends only answers that came as history, not one stopped or failed on its way', async () => {
    const stop = new AbortController();
    const { draftApi, requests } = draft({ definition }, (request) =>
      'text' in request.input && request.input.text === 'Feiler'
        ? [{ event: 'delta', setup: 'setup', text: 'Halvt', channel: 'answer' }, failed]
        : 'text' in request.input && request.input.text === 'Stoppes'
          ? [
              { event: 'delta', setup: 'setup', text: 'Halvt', channel: 'answer' },
              new Promise<void>((resolve) => setTimeout(() => (stop.abort(), resolve()), 0)),
            ]
          : answered('Svar')(),
    );
    await ask(draftApi, 'Feiler').catch(() => undefined);
    await ask(draftApi, 'Stoppes', { conversationId: 'draft-1', signal: stop.signal }).catch(
      () => undefined,
    );
    await ask(draftApi, 'Hei', { conversationId: 'draft-1' });
    expect(
      (await draftApi.loadThread('draft-1')).turns.map((t) => [t.question, t.answer?.status]),
    ).toEqual([
      ['Feiler', 'failed'],
      ['Stoppes', 'aborted'],
      ['Hei', 'complete'],
    ]);
    expect(requests[2]?.history).toBeUndefined();
  });

  it('asks nothing and keeps no thread for a run the playground refuses', async () => {
    const { draftApi } = draft({ definition }, () => {
      throw new ApiError(422, {
        type: 'about:blank',
        title: 'Invalid setup',
        status: 422,
        errors: [{ path: 'setup.spec.purpose', message: 'Too small' }],
      });
    });
    const events: unknown[] = [];
    const failed = await (async () => {
      for await (const event of draftApi.ask({
        question: 'Hei',
        model: 'byggesak__default',
        steps: true,
        signal: new AbortController().signal,
      }))
        events.push(event);
    })().catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(NotAsked);
    expect(events).toEqual([]);
    expect(await draftApi.loadThreads()).toEqual([]);
  });

  it('asks nothing and keeps no thread for a run that fails before it starts', async () => {
    const { draftApi } = draft({ definition }, () => [failed]);
    expect(await ask(draftApi, 'Hei').catch((error: unknown) => error)).toBeInstanceOf(NotAsked);
    expect(await draftApi.loadThreads()).toEqual([]);
  });

  it('reports a refusal as the draft’s, with no thread, and a failure after the run started as its thread’s', async () => {
    const reported: [RunProblem, string | undefined][] = [];
    let started = false;
    const { draftApi } = draft(
      { definition },
      () =>
        started
          ? [{ event: 'delta', setup: 'setup', text: 'Ja', channel: 'answer' }, failed]
          : [failed],
      {},
      { onProblem: (problem, thread) => problem && reported.push([problem, thread]) },
    );
    await ask(draftApi, 'Hei').catch(() => undefined);
    started = true;
    await ask(draftApi, 'Hei igjen').catch(() => undefined);
    expect(reported).toEqual([
      [{ title: 'Feil', errors: [] }, undefined],
      [{ title: 'Feil', errors: [] }, 'draft-2'],
    ]);
  });

  it('reports no refusal of a question once a later one has been asked', async () => {
    const reported: RunProblem[] = [];
    const held = gate();
    const { draftApi } = draft(
      { definition },
      (request) =>
        'text' in request.input && request.input.text === 'Først'
          ? [held.shut, failed]
          : answered('Ja')(),
      {},
      { onProblem: (problem) => problem && reported.push(problem) },
    );
    const first = ask(draftApi, 'Først').catch((error: unknown) => error);
    await ask(draftApi, 'Så');
    held.open();
    expect(await first).toBeInstanceOf(NotAsked);
    expect(reported).toEqual([]);
  });

  it('fails a run that ends without an answer, and keeps its question as failed', async () => {
    const { draftApi } = draft({ definition }, () => [
      { event: 'delta', setup: 'setup', text: 'Ja', channel: 'answer' },
    ]);
    await expect(ask(draftApi, 'Hei')).rejects.toThrow('without an answer');
    const [turn] = (await draftApi.loadThread('draft-1')).turns;
    expect(turn?.answer?.status).toBe('failed');
  });

  it('asks for the playground’s options again after a failed call', async () => {
    const { draftApi, requests } = draft({ definition }, answered('Svar'), { optionsFail: 1 });
    await expect(ask(draftApi, 'Hei')).rejects.toThrow('options failed');
    await ask(draftApi, 'Hei igjen', { conversationId: 'draft-1' });
    expect(requests).toHaveLength(1);
  });

  it('keeps this visit’s threads only, newest first, and finds no other', async () => {
    const { draftApi } = draft({ definition });
    await ask(draftApi, 'Trenger jeg søknad for en garasje?');
    await ask(draftApi, 'Og for et tilbygg?');
    expect((await draftApi.loadThreads()).map((t) => [t.id, t.title, t.updatedAt])).toEqual([
      ['draft-2', 'Og for et tilbygg', now()],
      ['draft-1', 'Trenger jeg søknad for en garasje', now()],
    ]);
    const thread = await draftApi.loadThread('draft-1');
    expect(thread.turns.map((turn) => [turn.question, turn.answer?.text])).toEqual([
      ['Trenger jeg søknad for en garasje?', 'Svar'],
    ]);
    await expect(draftApi.loadThread('annen')).rejects.toMatchObject({ status: 404 });
  });

  it('searches the datasets the draft names, not none', async () => {
    const { draftApi, requests } = draft({ definition });
    await ask(draftApi, 'Hei');
    expect(requests[0]?.setup.datasets).toEqual(['felles/byggeregler', 'felles/plankart']);
  });

  it('searches only the collection the reader chose, so the run’s datasets do not widen it again', async () => {
    const { draftApi, requests } = draft({ definition });
    await ask(draftApi, 'Hei', { dataset: { tenant: 'felles', key: 'plankart' } });
    expect(requests[0]?.setup.datasets).toEqual(['felles/plankart']);
  });

  it('runs the variant the reader picked', async () => {
    const { draftApi, requests } = draft({ definition });
    await ask(draftApi, 'Hei', { model: 'byggesak__kort' });
    expect(requests[0]?.setup.service?.variant).toBe('kort');
  });

  it('offers the draft’s own collections only, and searches only the one the reader chose', async () => {
    const { draftApi, requests } = draft({ definition });
    expect(await draftApi.loadCorpora()).toEqual([
      { key: 'byggeregler', label: 'Byggeregler' },
      { key: 'plankart', label: 'plankart' },
    ]);
    await ask(draftApi, 'Hei', { dataset: { tenant: 'felles', key: 'plankart' } });
    const sent = requests[0]?.setup.service?.definition as typeof definition;
    expect(sent.spec.knowledge.datasets).toEqual([{ dataset: 'felles/plankart' }]);
  });

  it('narrows a question with the reader’s filter added to the draft’s own, never widening it', async () => {
    const { draftApi, requests } = draft({ definition });
    const filters = {
      fields: [{ field: 'kommune', type: 'multiselect' as const, 'selected-options': ['Oslo'] }],
    };
    await ask(draftApi, 'Hei', { filters, steps: false });
    const sent = requests[0]?.setup.service?.definition as typeof definition;
    expect(sent.spec.variants).toEqual([
      { id: 'default', filters },
      { id: 'kort', filters },
    ]);
    const fixed = { fields: [{ field: 'aar', 'selected-options': ['2026'] }] };
    const own = {
      ...definition,
      spec: { ...definition.spec, variants: [{ id: 'kort', filters: fixed }] },
    };
    expect(narrowedDefinition(own, filters).spec.variants).toEqual([
      { id: 'kort', filters: { fields: [...fixed.fields, ...filters.fields] } },
    ]);
  });

  it('lists the draft as its `/v1/models` rows, with each dataset’s own multiselect fields', async () => {
    const { draftApi } = draft({ definition });
    expect((await draftApi.loadModels()).map((row) => row.id)).toEqual([
      'byggesak__default',
      'byggesak__kort',
    ]);
    expect(await draftApi.loadFields('byggeregler')).toEqual([
      { id: 'kommune', label: 'kommune' },
      { id: 'aar', label: 'aar', integer: true },
    ]);
  });

  it('names the collections, chooses and words the fields, and links a kept answer from the layout’s profile', async () => {
    const profile = profileOf({
      profile: {
        corpora: {
          byggeregler: {
            label: 'Regler for bygg',
            description: 'Lover og forskrifter',
            fields: [{ id: 'aar', label: 'År', heading: 'Årstall', kind: 'year' }],
            documentLinks: { any: 'https://regler.example/dok/{id}' },
          },
        },
      },
    });
    const { draftApi } = draft({ definition }, answered('Svar'), {}, { profile: () => profile });
    expect(await draftApi.loadCorpora()).toEqual([
      { key: 'byggeregler', label: 'Regler for bygg', description: 'Lover og forskrifter' },
      { key: 'plankart', label: 'plankart' },
    ]);
    expect(await draftApi.loadFields('byggeregler')).toEqual([
      { id: 'aar', label: 'År', heading: 'Årstall', kind: 'year', integer: true },
    ]);
    await ask(draftApi, 'Hei', { dataset: { tenant: 'felles', key: 'byggeregler' } });
    const [turn] = (await draftApi.loadThread('draft-1')).turns;
    expect(turn?.answer?.sources?.[0]?.url).toBe('https://regler.example/dok/pbl');
  });

  it('asks for each dataset’s filter fields by the id the draft names, tenant included', async () => {
    const { draftApi, paths } = draft({ definition });
    await draftApi.loadFields('byggeregler');
    expect(paths.filter((path) => path.startsWith('/api/datasets/'))).toEqual([
      '/api/datasets/felles/byggeregler',
      '/api/datasets/felles/plankart',
    ]);
  });

  it('counts each facet narrowed by the other fields only, in the dataset’s tenant', async () => {
    const { draftApi, paths } = draft({ definition });
    const fields = [
      { id: 'kommune', label: 'kommune' },
      { id: 'aar', label: 'aar', integer: true },
    ];
    await draftApi.loadFacets({ kommune: ['Oslo'], aar: ['2026'] }, { key: 'byggeregler' }, fields);
    const queries = paths
      .filter((path) => path.startsWith('/api/facets'))
      .map((path) => new URLSearchParams(path.split('?')[1]));
    expect(queries.map((q) => [q.get('tenant'), q.get('fields')])).toEqual([
      ['felles', 'kommune'],
      ['felles', 'aar'],
    ]);
    expect(JSON.parse(queries[0]?.get('filter') ?? '{}')).toEqual({
      fields: [
        { field: 'aar', type: 'multiselect', 'value-type': 'integer', 'selected-options': [2026] },
      ],
    });
  });

  it('lists a page of what the reader’s filter keeps in the dataset’s tenant, with the search', async () => {
    const { draftApi, paths } = draft({ definition });
    const filters = {
      fields: [{ field: 'kommune', type: 'multiselect' as const, 'selected-options': ['Oslo'] }],
    };
    await draftApi.loadDocuments?.({ key: 'byggeregler' }, filters, {
      query: ' tak ',
      limit: 25,
      offset: 25,
    });
    const [query] = paths
      .filter((path) => path.startsWith('/api/documents?'))
      .map((path) => new URLSearchParams(path.split('?')[1]));
    expect(Object.fromEntries(query ?? [])).toEqual({
      tenant: 'felles',
      'dataset-config-key': 'byggeregler',
      filter: JSON.stringify(filters),
      q: 'tak',
      limit: '25',
      offset: '25',
    });
  });

  it('leaves the documents the reader took out of the selection out of the run', async () => {
    const { draftApi, requests } = draft({ definition });
    await ask(draftApi, 'Hei', { leftOut: ['d1', 'd2'] });
    await ask(draftApi, 'Hei igjen');
    expect(requests.map((request) => request.leftOut)).toEqual([['d1', 'd2'], undefined]);
  });

  it('counts facets of a dataset the draft does not name under the tenant it is handed', async () => {
    const { draftApi, paths } = draft({ definition });
    await draftApi.loadFacets({}, { key: 'delt', tenant: 'andre' }, [
      { id: 'kommune', label: 'kommune' },
    ]);
    const queries = paths
      .filter((path) => path.startsWith('/api/facets'))
      .map((path) => new URLSearchParams(path.split('?')[1]));
    expect(queries.map((q) => [q.get('tenant'), q.get('dataset-config-key')])).toEqual([
      ['andre', 'delt'],
    ]);
  });

  it('asks for the same facet counts once while they are fresh, however often the assistant loads them', async () => {
    const { draftApi, paths } = draft({ definition });
    const fields = [
      { id: 'kommune', label: 'kommune' },
      { id: 'aar', label: 'aar', integer: true },
    ];
    await Promise.all([
      draftApi.loadFacets({}, { key: 'byggeregler' }, fields),
      draftApi.loadFacets({}, { key: 'byggeregler' }, fields),
    ]);
    await draftApi.loadFacets({}, { key: 'byggeregler' }, fields);
    expect(paths.filter((path) => path.startsWith('/api/facets'))).toHaveLength(2);
  });

  it('runs the playground’s first setup when there is no draft, named in the reader’s language', async () => {
    const { draftApi, requests } = draft(undefined);
    await ask(draftApi, 'Hei', { model: 'playground__default' });
    expect(requests[0]?.setup.service).toBeUndefined();
    expect((await draftApi.loadModels()).map((row) => [row._service, row.title])).toEqual([
      ['playground', 'Prøveområde'],
    ]);
  });
});

describe("the draft API's projects, kept for the visit", () => {
  const goal = 'Svar kort, i høyst to setninger.';

  it("the preview keeps this visit's projects with their name and goal", async () => {
    const { draftApi } = draft({ definition });
    const first = await draftApi.projects.create({ name: 'Garasje', goal });
    const second = await draftApi.projects.create({ name: 'Tilbygg', goal: 'Finn reglene.' });
    expect(await draftApi.projects.list()).toEqual([
      { id: second.id, name: 'Tilbygg', goal: 'Finn reglene.', updatedAt: now() },
      { id: first.id, name: 'Garasje', goal, updatedAt: now() },
    ]);
    const changed = await draftApi.projects.update(first.id, { name: 'Carport', goal: 'Nytt mål' });
    expect(changed).toEqual({ id: first.id, name: 'Carport', goal: 'Nytt mål', updatedAt: now() });
    expect((await draftApi.projects.list())[1]).toEqual(changed);
  });

  it('a thread moved into a project lists with its project', async () => {
    const { draftApi } = draft({ definition });
    await ask(draftApi, 'Trenger jeg søknad for en garasje?');
    const project = await draftApi.projects.create({ name: 'Garasje', goal });
    await draftApi.projects.moveThread('draft-1', project.id);
    expect((await draftApi.loadThreads())[0]).toMatchObject({
      id: 'draft-1',
      projectId: project.id,
    });
    await draftApi.projects.moveThread('draft-1', null);
    expect((await draftApi.loadThreads())[0]?.projectId).toBeUndefined();
  });

  it('a thread started in a project is in the project from its first answer', async () => {
    const { draftApi } = draft({ definition });
    const project = await draftApi.projects.create({ name: 'Garasje', goal });
    const events = await ask(draftApi, 'Trenger jeg søknad?', { projectId: project.id });
    expect(events[0]).toEqual({ type: 'conversation', conversationId: 'draft-1' });
    expect(await draftApi.loadThreads()).toEqual([
      expect.objectContaining({ id: 'draft-1', projectId: project.id }),
    ]);
  });

  it('a refused run leaves no thread in the project', async () => {
    const { draftApi } = draft({ definition }, () => [failed]);
    const project = await draftApi.projects.create({ name: 'Garasje', goal });
    const failure = await ask(draftApi, 'Hei', { projectId: project.id }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(NotAsked);
    expect(await draftApi.loadThreads()).toEqual([]);
    expect(await draftApi.projects.remove(project.id)).toEqual({ threads: 0 });
  });

  it('a project deleted while its first answer is on the way leaves the thread outside it', async () => {
    const held = gate();
    const { draftApi } = draft({ definition }, () => [held.shut, ...answered('Svar')()]);
    const project = await draftApi.projects.create({ name: 'Garasje', goal });
    const asking = ask(draftApi, 'Hei', { projectId: project.id });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await draftApi.projects.remove(project.id)).toEqual({ threads: 0 });
    held.open();
    await asking;
    const [thread] = await draftApi.loadThreads();
    expect(thread?.id).toBe('draft-1');
    expect(thread?.projectId).toBeUndefined();
  });

  it("a project's name and goal are checked before the project is looked up, as on the server", async () => {
    const { draftApi } = draft({ definition });
    await expect(draftApi.projects.update('ukjent', { name: ' ', goal })).rejects.toMatchObject({
      status: 400,
      code: 'invalid_length',
    });
  });

  it('deleting a project returns its threads and says how many', async () => {
    const { draftApi } = draft({ definition });
    const project = await draftApi.projects.create({ name: 'Garasje', goal });
    await ask(draftApi, 'Første', { projectId: project.id });
    await ask(draftApi, 'Andre', { projectId: project.id });
    await ask(draftApi, 'Utenfor');
    expect(await draftApi.projects.remove(project.id)).toEqual({ threads: 2 });
    expect(await draftApi.projects.list()).toEqual([]);
    expect((await draftApi.loadThreads()).map((t) => t.projectId)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('an unknown project is refused as on the server', async () => {
    const { draftApi, requests } = draft({ definition });
    const notFound = { status: 404, code: 'project_not_found' };
    await expect(
      draftApi.projects.update('ukjent', { name: 'A', goal: 'B' }),
    ).rejects.toMatchObject(notFound);
    await expect(draftApi.projects.remove('ukjent')).rejects.toMatchObject(notFound);
    await ask(draftApi, 'Hei');
    await expect(draftApi.projects.moveThread('draft-1', 'ukjent')).rejects.toMatchObject(notFound);
    const asked = await ask(draftApi, 'Igjen', { projectId: 'ukjent' }).catch((e: unknown) => e);
    expect(asked).toBeInstanceOf(HttpError);
    expect(asked).toMatchObject(notFound);
    expect(requests).toHaveLength(1);
    expect(await draftApi.loadThreads()).toHaveLength(1);
  });

  it('moving an unknown thread is refused as on the server', async () => {
    const { draftApi } = draft({ definition });
    const project = await draftApi.projects.create({ name: 'Garasje', goal });
    await expect(draftApi.projects.moveThread('draft-9', project.id)).rejects.toMatchObject({
      status: 404,
      code: 'conversation_not_found',
    });
    await expect(draftApi.projects.moveThread('draft-9', null)).rejects.toMatchObject({
      status: 404,
      code: 'conversation_not_found',
    });
  });

  it("a project's name and goal are trimmed and held to the server's limits", async () => {
    const { draftApi } = draft({ definition });
    const made = await draftApi.projects.create({ name: '  Garasje ', goal: `\n${goal} ` });
    expect(made).toMatchObject({ name: 'Garasje', goal });
    const invalid = { status: 400, code: 'invalid_length' };
    await expect(draftApi.projects.create({ name: '   ', goal })).rejects.toMatchObject(invalid);
    await expect(draftApi.projects.create({ name: 'n'.repeat(101), goal })).rejects.toMatchObject(
      invalid,
    );
    await expect(
      draftApi.projects.update(made.id, { name: 'Garasje', goal: 'g'.repeat(4001) }),
    ).rejects.toMatchObject(invalid);
    await expect(
      draftApi.projects.create({ name: 'n'.repeat(100), goal: 'g'.repeat(4000) }),
    ).resolves.toMatchObject({ name: 'n'.repeat(100) });
    expect(await draftApi.projects.list()).toHaveLength(2);
  });

  it("a changed draft source keeps this visit's projects", async () => {
    let current: DraftSource = { definition };
    const made = fake(answered('Svar'));
    const draftApi = createDraftApi({
      api: made.api,
      tenant: 'eksempel',
      source: () => current,
      now,
    });
    const project = await draftApi.projects.create({ name: 'Garasje', goal });
    await ask(draftApi, 'Hei', { projectId: project.id });
    current = {
      definition: { ...definition, spec: { ...definition.spec, model: { primary: 'modell-a' } } },
    };
    await ask(draftApi, 'Hei igjen', { conversationId: 'draft-1' });
    expect(await draftApi.projects.list()).toEqual([expect.objectContaining({ id: project.id })]);
    expect((await draftApi.loadThreads())[0]?.projectId).toBe(project.id);
  });

  it("a preview question sends the project's goal nowhere", async () => {
    const { draftApi, requests, paths, calls } = draft({ definition });
    const project = await draftApi.projects.create({ name: 'Garasje', goal });
    await ask(draftApi, 'Trenger jeg søknad?', { projectId: project.id });
    await ask(draftApi, 'Og for en carport?', { conversationId: 'draft-1' });
    expect(requests).toHaveLength(2);
    expect(calls).toContainEqual(['runStream', 'eksempel']);
    expect(JSON.stringify({ requests, paths, calls })).not.toContain(goal);
  });
});
