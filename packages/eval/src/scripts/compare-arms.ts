import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  chatObservation,
  judgeApiKey,
  readChatStream,
  runArmsCli,
  threadQuestion,
  unresolvedMarkers,
  type Arm,
  type ArmRecord,
  type ArmsDeps,
  type ArmsOptions,
  type ListModels,
} from '../arms.js';
import type { Observation } from '../observe.js';
import type { JudgeMessage } from '../evaluators.js';
import { parseTestSetYaml, type TestCase } from '../schema.js';

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const postText = async (url: string, headers: Record<string, string>, body: unknown) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${url} answered ${response.status}: ${text.slice(0, 300)}`);
  return text;
};

const post = async (url: string, headers: Record<string, string>, body: unknown) => {
  const text = await postText(url, headers, body);
  return text === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
};

const questionOf = (c: TestCase) =>
  typeof c.input === 'string' ? c.input : JSON.stringify(c.input);

const genkiAsk = (options: ArmsOptions) => {
  const auth = { authorization: `Bearer ${env('GENKI_API_KEY')}` };
  const chat = async (body: Record<string, unknown>) =>
    readChatStream(
      await postText(`${options.genkiUrl}/v1/chat/completions`, auth, {
        stream: true,
        genai_stream: 'live',
        ...body,
      }),
    );
  const turn = async (
    arm: Arm,
    question: string,
    conversation: { id?: string; start: boolean },
  ) => {
    const base = {
      model: arm.model,
      messages: [{ role: 'user', content: question }],
      ...(arm.mode ? { genai_mode: arm.mode } : {}),
    };
    const first = await chat({
      ...base,
      ...(conversation.id
        ? { conversation_id: conversation.id }
        : conversation.start
          ? { genai_conversation: true }
          : {}),
    });
    const id =
      typeof first.body.conversation_id === 'string' ? first.body.conversation_id : conversation.id;
    if (!arm.mode || first.body.plan === undefined) return { ...first, conversationId: id };
    const second = await chat({
      ...base,
      genai_plan: first.body.plan,
      ...(id ? { conversation_id: id } : {}),
    });
    return { ...second, retracts: first.retracts + second.retracts, conversationId: id };
  };
  return async (arm: Arm, testCase: TestCase) => {
    const started = Date.now();
    const earlier: Observation[] = [];
    let conversation: string | undefined;
    let retracts = 0;
    for (const question of testCase.thread ?? []) {
      const reply = await turn(arm, question, {
        ...(conversation ? { id: conversation } : {}),
        start: true,
      });
      if (!reply.conversationId)
        throw new Error('the service sent no conversation_id for the thread');
      conversation = reply.conversationId;
      retracts += reply.retracts;
      earlier.push(chatObservation(reply.body));
    }
    const last = await turn(arm, questionOf(testCase), {
      ...(conversation ? { id: conversation } : {}),
      start: false,
    });
    const unresolved = unresolvedMarkers(last.body);
    return {
      observation: chatObservation(last.body),
      seconds: Math.round((Date.now() - started) / 1000),
      retracts: retracts + last.retracts,
      ...(unresolved === undefined ? {} : { unresolvedMarkers: unresolved }),
      ...(earlier.length > 0 ? { earlier } : {}),
    };
  };
};

const listModels =
  (options: ArmsOptions): ListModels =>
  async (url) => {
    const key =
      url === options.genkiUrl
        ? env('GENKI_API_KEY')
        : judgeApiKey(url, options.genkiUrl, {
            genki: process.env.GENKI_API_KEY,
            judge: process.env.JUDGE_API_KEY,
          });
    const response = await fetch(`${url}/v1/models`, {
      headers: { authorization: `Bearer ${key}` },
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
      input: { question: threadQuestion(entry.item.testCase) },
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
            input: { question: threadQuestion(entry.item.testCase) },
            output: entry.answer?.observation.answer ?? null,
            metadata: {
              model: entry.arm.model,
              mode: entry.arm.mode ?? null,
              seconds: entry.answer?.seconds ?? null,
              error: entry.error ?? null,
              retracts: entry.answer?.retracts ?? null,
              turns: 1 + (entry.answer?.earlier?.length ?? 0),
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
