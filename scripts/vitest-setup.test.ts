// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';

it('scrolls the window in a browser test without a not-implemented warning in the log', () => {
  const lines: string[] = [];
  const keep = (chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  };
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(keep);
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(keep);
  const printed = vi.spyOn(console, 'error').mockImplementation(keep);
  try {
    window.scrollTo(0, 0);
    window.scrollTo({ top: 0 });
  } finally {
    stderr.mockRestore();
    stdout.mockRestore();
    printed.mockRestore();
  }
  expect(lines).toEqual([]);
});
