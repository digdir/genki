import { describe, expect, it } from 'vitest';
import { imagesIn, ryukIn, testImages } from './ci-runner-test-images.js';

describe('the test container images baked into the runner image', () => {
  it('finds every image a test starts with Testcontainers, once each', () => {
    const sources = [
      "await new PostgreSqlContainer('postgres:16-alpine').start();",
      "const c = await new PostgreSqlContainer(\n  'pgvector/pgvector:0.8.2-pg17',\n).start();",
      "await new GenericContainer('redis:7').start(); new PostgreSqlContainer('postgres:16-alpine')",
    ];
    expect(imagesIn(sources)).toEqual([
      'pgvector/pgvector:0.8.2-pg17',
      'postgres:16-alpine',
      'redis:7',
    ]);
  });

  it('adds the Ryuk image the installed testcontainers starts', () => {
    expect(ryukIn(['const RYUK_IMAGE = "testcontainers/ryuk:0.14.0";'])).toBe(
      'testcontainers/ryuk:0.14.0',
    );
    expect(ryukIn(['nothing here'])).toBeUndefined();
  });

  it('bakes in the Postgres images genki’s tests start today', () => {
    const images = testImages();
    expect(images).toEqual(
      expect.arrayContaining(['postgres:16-alpine', 'pgvector/pgvector:0.8.2-pg17']),
    );
    expect(images.some((image) => image.startsWith('testcontainers/ryuk:'))).toBe(true);
  });
});
