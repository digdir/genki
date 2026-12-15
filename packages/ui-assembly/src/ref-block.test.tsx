// @vitest-environment jsdom
import type { RefBlockPayload } from '@genai/contracts/blocks';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RefBlock } from './ref-block.js';

vi.mock('./declarative-block.js', () => {
  throw new Error('chunk gone after a deploy');
});

afterEach(cleanup);

const payload: RefBlockPayload = {
  ref: '889640782/kort@1',
  tier: 'declarative',
  publisher: '889640782',
  publisherName: 'Nav',
  title: { nb: 'Kort', en: 'Card' },
  zones: ['main'],
  events: [],
  states: ['filled'],
  reads: [],
} as unknown as RefBlockPayload;

describe('a ref block', () => {
  it('shows the placeholder when the declarative block cannot load', async () => {
    render(<RefBlock payload={payload} data={{}} state="filled" />);
    expect(await screen.findByText(/889640782\/kort@1/)).toBeTruthy();
  });
});
