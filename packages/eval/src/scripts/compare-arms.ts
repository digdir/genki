import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  chatObservation,
  judgeApiKey,
  runArmsCli,
  type Arm,
  type ArmRecord,
  type ArmsDeps,
  type ArmsOptions,
} from '../arms.js';
import type { JudgeMessage } from '../evaluators.js';
import { parseTestSetYaml, type TestCase } from '../schema.js';

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const post = async (url: string, headers: Record<string, string>, body: unknown) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${url} answered ${response.status}: ${text.slice(0, 300)}`);
  return text === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
};

const questionOf = (c: TestCase) =>
  typeof c.input === 'string' ? c.input : JSON.stringify(c.input);

const genkiAsk = (options: ArmsOptions) => {
  const auth = { authorization: `Bearer ${env('GENKI_API_KEY')}` };
  const chat = (body: Record<string, unknown>) =>
    post(`${options.genkiUrl}/v1/chat/completions`, auth, { stream: false, ...body });
  return async (arm: Arm, testCase: TestCase) => {
    const started = Date.now();
    const request = {
      model: arm.model,
      messages: [{ role: 'user', content: questionOf(testCase) }],
      ...(arm.mode ? { genai_mode: arm.mode } : {}),
    };
    let body = await chat(request);
    if (arm.mode && body.plan !== undefined)
      body = await chat({
        ...request,
        genai_plan: body.plan,
        ...(typeof body.conversation_id === 'string'
          ? { conversation_id: body.conversation_id }
          : {}),
      });
    return {
      observation: chatObservation(body),
      seconds: Math.round((Date.now() - started) / 1000),
    };
  };
};

const listModels = async (options: ArmsOptions) => {
  const response = await fetch(`${options.genkiUrl}/v1/models`, {
    headers: { authorization: `Bearer ${env('GENKI_API_KEY')}` },
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(`/v1/models answered ${response.status}: ${text.slice(0, 300)}`);
  const data = (JSON.parse(text) as { data?: { id?: unknown }[] }).data ?? [];
  return data.flatMap((m) => (typeof m.id === 'string' ? [m.id] : []));
};

const openAiJudge = (options: ArmsOptions): ArmsDeps['judge'] => {
  const judge = options.judge;
  if (!judge) return undefined;
  const key = judgeApiKey(judge.url, options.genkiUrl, {
    genki: process.env.GENKI_API_KEY,
    judge: process.env.JUDGE_API_KEY,
  });
  return {
    id: judge.model,
    family: judge.family,
    complete: async (messages: JudgeMessage[]) => {
      const body = await post(
        `${judge.url}/v1/chat/completions`,
        { authorization: `Bearer ${key}` },
        { model: judge.model, stream: false, messages },
      );
      const content = (body.choices as { message?: { content?: unknown } }[] | undefined)?.[0]
        ?.message?.content;
      if (typeof content !== 'string') throw new Error(`judge ${judge.model} sent no answer`);
      return content;
    },
  };
};

const langfuseRecorder = (options: ArmsOptions) => {
  const base = process.env.LANGFUSE_BASE_URL ?? env('LANGFUSE_HOST');
  const auth = {
    authorization: `Basic ${Buffer.from(`${env('LANGFUSE_PUBLIC_KEY')}:${env('LANGFUSE_SECRET_KEY')}`).toString('base64')}`,
  };
  const ensured = new Set<string>();
  return async (entry: ArmRecord) => {
    const set = entry.item.set;
    const dataset = `genki/${set.spec.service ?? options.service}/${set.metadata.id}/arms`;
    if (!ensured.has(dataset)) {
      await post(`${base}/api/public/v2/datasets`, auth, { name: dataset }).catch(() => undefined);
      ensured.add(dataset);
    }
    const itemId = `${set.metadata.id}:${entry.item.testCase.id}`;
    await post(`${base}/api/public/dataset-items`, auth, {
      datasetName: dataset,
      id: itemId,
      input: { question: questionOf(entry.item.testCase) },
      expectedOutput: entry.item.testCase.expected,
      metadata: { testSet: set.metadata.id, version: set.metadata.version },
    });
    const traceId = randomUUID();
    const runName = `${options.runName}-${entry.arm.id}-r${entry.repeat + 1}`;
    await post(`${base}/api/public/ingestion`, auth, {
      batch: [
        {
          id: randomUUID(),
          type: 'trace-create',
          timestamp: new Date().toISOString(),
          body: {
            id: traceId,
            name: `arms ${entry.arm.id} ${entry.item.testCase.id}`,
            input: { question: questionOf(entry.item.testCase) },
            output: entry.answer?.observation.answer ?? null,
            metadata: {
              model: entry.arm.model,
              mode: entry.arm.mode ?? null,
              seconds: entry.answer?.seconds ?? null,
              error: entry.error ?? null,
            },
            tags: ['arms', entry.arm.id],
          },
        },
      ],
    });
    await post(`${base}/api/public/dataset-run-items`, auth, {
      runName,
      datasetItemId: itemId,
      traceId,
      metadata: { model: entry.arm.model, mode: entry.arm.mode ?? null, repeat: entry.repeat + 1 },
    });
    const scores = [
      ...entry.scores.flatMap((s) =>
        typeof s.value === 'number' ? [{ name: s.metric, value: s.value, comment: s.reason }] : [],
      ),
      ...(entry.pairwise
        ? [
            {
              name: 'pairwise.vs-baseline',
              value: entry.pairwise.value,
              comment: entry.pairwise.winner,
            },
          ]
        : []),
    ];
    for (const score of scores)
      await post(`${base}/api/public/scores`, auth, { traceId, dataType: 'NUMERIC', ...score });
  };
};

const connect = (options: ArmsOptions): ArmsDeps => {
  const judge = openAiJudge(options);
  return {
    ask: genkiAsk(options),
    ...(judge ? { judge } : {}),
    record: langfuseRecorder(options),
    log: (line) => console.log(line),
  };
};

process.exitCode = await runArmsCli(
  process.argv.slice(2),
  { out: (l) => console.log(l), err: (l) => console.error(l) },
  (file) => parseTestSetYaml(readFileSync(file, 'utf8')),
  connect,
  listModels,
  new Date().toISOString().slice(0, 10),
);
