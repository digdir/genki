import { describe, expect, it } from 'vitest';
import { separateAtlasScript } from './atlas-page';

// The real page is built from the module data, so scripts/build-atlas.test.ts checks it moves its script out.

describe('the System Atlas page in the console build', () => {
  it('refuses a page with more than one inline script', () => {
    expect(() => separateAtlasScript('<script>a</script><script>b</script>')).toThrow();
    expect(() => separateAtlasScript('<SCRIPT>a</SCRIPT><script>b</script>')).toThrow();
  });
});
