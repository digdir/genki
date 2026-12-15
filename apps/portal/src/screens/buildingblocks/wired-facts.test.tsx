// @vitest-environment jsdom
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { renderAt } from '../../test-utils';
import { parseRoute } from '../../hooks';
import { skillsRedirect } from '../Skills';
import { blocksBackHref } from '../skills/SkillBlockPage';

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
afterEach(() => cleanup());

describe('the step flow table', () => {
  it('dates the current version of every flow, also when no update is waiting', async () => {
    await renderAt('#/developer/step-flows');
    const row = (await screen.findByRole('link', { name: 'Postruting' })).closest(
      'tr',
    ) as HTMLElement;
    expect(within(row).getByText('v2 · 11. november')).toBeTruthy();
    const other = screen.getByRole('link', { name: 'Høringsoppsummering' }).closest('tr');
    expect(within(other as HTMLElement).getByText('v1 · 2. oktober')).toBeTruthy();
  });

  it('counts the steps of a flow in words', async () => {
    await renderAt('#/developer/step-flows');
    const row = (await screen.findByRole('link', { name: 'Postruting' })).closest(
      'tr',
    ) as HTMLElement;
    expect(within(row).getByText('Testetaten · fire steg')).toBeTruthy();
  });

  it('shows the version each service pins', async () => {
    await renderAt('#/developer/step-flows');
    const row = (await screen.findByRole('link', { name: 'Postruting' })).closest(
      'tr',
    ) as HTMLElement;
    const user = within(row).getByRole('link', { name: 'Vedtaksutkast' }).closest('li');
    expect(within(user as HTMLElement).getByText('v2')).toBeTruthy();
  });
});

describe('links to the moved building block pages', () => {
  it('sends the old skills page to the skills type page', () => {
    expect(skillsRedirect(parseRoute('#/skills'))).toBe('#/building-blocks/skill');
  });

  it('takes a skill back to the building blocks overview', () => {
    expect(blocksBackHref).toBe('#/building-blocks');
  });
});
