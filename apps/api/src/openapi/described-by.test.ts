import { describe, expect, it } from 'vitest';
import {
  answerGaps,
  describeGaps,
  gapsIn,
  type OpenApiDocument,
} from './described-by.test-utils.js';

const doc: OpenApiDocument = {
  components: {
    schemas: {
      Run: {
        type: 'object',
        properties: { failed: { type: 'integer' } },
        required: ['failed'],
      },
      Named: { type: 'object', properties: { name: { type: 'string' } } },
      Engined: { type: 'object', properties: { engine: { type: 'string' } } },
    },
  },
};

const dataset = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    lastExecution: { anyOf: [{ $ref: '#/components/schemas/Run' }, { type: 'null' }] },
  },
  required: ['id'],
};

const fields = (gaps: { at: string }[]) => gaps.map((gap) => gap.at);

describe('the described-by checker', () => {
  it('refuses a field the schema does not list', () => {
    const gaps = gapsIn(doc, dataset, { id: 'sider', engine: 'azure-ai-search' });
    expect(fields(gaps)).toEqual(['$.engine']);
    expect(gaps[0]?.problem).toBe('is answered but not in the description');
  });

  it('follows $ref, allOf and anyOf before refusing a field', () => {
    const both = {
      allOf: [{ $ref: '#/components/schemas/Named' }, { $ref: '#/components/schemas/Engined' }],
    };
    expect(gapsIn(doc, both, { name: 'Sider', engine: 'http-search' })).toEqual([]);
    expect(fields(gapsIn(doc, both, { name: 'Sider', engineTitle: 'Søk' }))).toEqual([
      '$.engineTitle',
    ]);
    const nested = {
      allOf: [both, { type: 'object', properties: { count: { type: 'integer' } } }],
    };
    expect(gapsIn(doc, nested, { name: 'Sider', engine: 'http-search', count: 1 })).toEqual([]);
    expect(fields(gapsIn(doc, nested, { name: 'Sider', size: 1 }))).toEqual(['$.size']);
    expect(gapsIn(doc, dataset, { id: 'sider', lastExecution: null })).toEqual([]);
    expect(
      fields(gapsIn(doc, dataset, { id: 'sider', lastExecution: { failed: 2, skipped: 1 } })),
    ).toEqual(['$.lastExecution.skipped']);
    expect(
      fields(gapsIn(doc, { type: 'array', items: dataset }, [{ id: 'a' }, { id: 'b', x: 1 }])),
    ).toEqual(['$[1].x']);
  });

  it('keeps an object with additionalProperties open', () => {
    const loose = {
      type: 'object',
      properties: { id: { type: 'string' } },
      additionalProperties: {},
    };
    expect(gapsIn(doc, loose, { id: 'a', anything: { deep: true } })).toEqual([]);
    const map = { type: 'object', additionalProperties: { type: 'string' } };
    expect(gapsIn(doc, map, { a: 'x', b: 'y' })).toEqual([]);
    expect(fields(gapsIn(doc, map, { a: 'x', b: 2 }))).toEqual(['$.b']);
    expect(gapsIn(doc, { type: 'object' }, { whatever: 1 })).toEqual([]);
  });

  it('refuses a wrong type, a missing required field and a value outside the enum', () => {
    const schema = {
      type: 'object',
      properties: {
        id: { type: 'string' },
        count: { type: ['integer', 'null'] },
        engine: { type: 'string', enum: ['http-search', 'azure-ai-search'] },
      },
      required: ['id'],
    };
    expect(gapsIn(doc, schema, { id: 'a', count: null, engine: 'http-search' })).toEqual([]);
    expect(fields(gapsIn(doc, schema, { id: 7 }))).toEqual(['$.id']);
    expect(fields(gapsIn(doc, schema, { count: 2 }))).toEqual(['$.id']);
    expect(fields(gapsIn(doc, schema, { id: 'a', engine: 'docling' }))).toEqual(['$.engine']);
    expect(fields(gapsIn(doc, schema, { id: 'a', count: 1.5 }))).toEqual(['$.count']);
  });

  it('names the route, the field path and the fix in its failure message', () => {
    const lines = describeGaps(
      'GET /tenants/{tenant}/datasets',
      200,
      gapsIn(doc, { type: 'array', items: dataset }, [{ id: 'sider', engine: 'http-search' }]),
    );
    expect(lines).toEqual([
      "GET /tenants/{tenant}/datasets 200 $[0].engine is answered but not in the description: add it to the route's response schema",
    ]);
  });

  it('fails an answer whose status documents no schema for the type it answers', () => {
    const operation = {
      responses: {
        '200': {},
        '404': { content: { 'application/problem+json': { schema: { type: 'object' } } } },
      },
    };
    const answer = (status: number, type: string, body: unknown) =>
      answerGaps(doc, { route: 'GET /tenants/{tenant}/x', operation, status, type, body });
    expect(answer(404, 'application/json', { error: 'x' })).toEqual([
      'GET /tenants/{tenant}/x 404 answers application/json, the description has no schema for it: describe its content',
    ]);
    expect(answer(200, 'application/json', { id: 'a' })).toEqual([
      'GET /tenants/{tenant}/x 200 answers application/json, the description has no schema for it: describe its content',
    ]);
    expect(answer(404, 'application/problem+json', { title: 'Not found' })).toEqual([]);
    expect(answer(200, '', undefined)).toEqual([]);
  });

  it('follows oneOf branches and prefixItems positions', () => {
    const either = {
      oneOf: [
        { type: 'object', properties: { kind: { enum: ['a'] }, a: { type: 'string' } } },
        { type: 'object', properties: { kind: { enum: ['b'] }, b: { type: 'integer' } } },
      ],
    };
    expect(gapsIn(doc, either, { kind: 'b', b: 1 })).toEqual([]);
    expect(fields(gapsIn(doc, either, { kind: 'b', b: 1, c: true }))).toEqual(['$.c']);
    const pair = { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }] };
    expect(gapsIn(doc, pair, ['sider', 2])).toEqual([]);
    expect(fields(gapsIn(doc, pair, ['sider', 'to']))).toEqual(['$[1]']);
  });
});
