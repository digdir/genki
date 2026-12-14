// @vitest-environment jsdom
import { cleanup } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { describeProblem } from './publish';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
beforeEach(() => {
  window.location.hash = '';
});
afterEach(cleanup);

describe('a quality requirement refusing the publish', () => {
  it('names the requirements in plain words when the API refuses in bokmål', () => {
    const { message } = describeProblem({
      path: 'spec.evaluation',
      message: 'avvist av evalueringsportene (andel-bestatt); kjør testsettene først',
    });
    expect(message).toBe(
      'Kravene «andel-bestatt» er ikke oppfylt. Kjør testsettene på testutgaven først.',
    );
  });
});
