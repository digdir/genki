import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { maxKept } from '@genai/adapter-openai';

const spec = JSON.parse(
  readFileSync(`${import.meta.dirname}/../../../../docs/api/openapi-v1.json`, 'utf8'),
) as { components: { schemas: Record<string, { properties: Record<string, unknown> }> } };

describe('genai_keep in the /v1 spec', () => {
  it('documents genai_keep as at most as many document ids as the adapter accepts', () => {
    expect(spec.components.schemas.ChatRequest?.properties.genai_keep).toMatchObject({
      type: 'array',
      maxItems: maxKept,
      items: { type: 'string', minLength: 1, maxLength: 200 },
    });
  });
});
