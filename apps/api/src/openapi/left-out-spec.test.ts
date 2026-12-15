import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { maxLeftOut, maxLeftOutId } from '@genai/contracts';

const spec = JSON.parse(
  readFileSync(`${import.meta.dirname}/../../../../docs/api/openapi-v1.json`, 'utf8'),
) as { components: { schemas: Record<string, { properties: Record<string, unknown> }> } };

describe('genai_left_out in the /v1 spec', () => {
  it('documents genai_left_out with the limits the adapter keeps, counted on trimmed ids once each, and no stricter one', () => {
    const field = spec.components.schemas.ChatRequest?.properties.genai_left_out as {
      maxItems?: number;
      items: { minLength?: number; maxLength?: number };
      description: string;
    };

    expect(field).toMatchObject({ type: 'array', items: { type: 'string', pattern: '\\S' } });
    expect(field.maxItems).toBeUndefined();
    expect(field.items.maxLength).toBeUndefined();
    expect(field.description).toContain(
      `at most ${maxLeftOut} different ids, each 1 to ${maxLeftOutId} characters once trimmed`,
    );
  });
});
