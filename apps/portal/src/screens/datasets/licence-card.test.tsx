// @vitest-environment jsdom
import { LocaleProvider } from '@genai/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DatasetView } from '../../api/datasets';
import {
  LicenceCard,
  LicenceFacts,
  licenceChange,
  licenceFormOf,
  licenceProblems,
} from './LicenceCard';

afterEach(cleanup);

const viewWith = (patch: Partial<DatasetView>) => ({ editable: true, ...patch }) as DatasetView;

const nlod = 'https://data.norge.no/nlod/no/2.0';
const stortinget = viewWith({
  licence: {
    status: 'licensed',
    url: nlod,
    credit: {
      text: { nb: 'Kilde: Stortinget', en: 'Source: the Storting' },
      licence: nlod,
      url: 'https://data.stortinget.no/',
    },
  },
  sourceOwner: { name: 'Stortinget', orgNumber: '971524960' },
});

describe('the licence card', () => {
  it("an edit keeps the credit's licence and address, which the card does not show", () => {
    const saved = licenceFormOf(stortinget);
    const change = licenceChange({ ...saved, note: 'Gjelder alle saker' }, saved);

    expect(change.licence).toEqual({
      status: 'licensed',
      url: nlod,
      note: 'Gjelder alle saker',
      credit: {
        text: { nb: 'Kilde: Stortinget', en: 'Source: the Storting' },
        licence: nlod,
        url: 'https://data.stortinget.no/',
      },
    });
  });

  it('a hidden English credit does not stop a save with no licence given', () => {
    const saved = licenceFormOf(viewWith({}));
    const form = { ...saved, status: '' as const, creditEn: 'Source: the Storting' };

    expect(licenceProblems(form)).toEqual({});
    expect(licenceChange(form, saved)).toEqual({});
  });

  it('an organisation number needs the name of the source owner', () => {
    const form = { ...licenceFormOf(viewWith({})), ownerOrg: '974761467' };

    expect(licenceProblems(form).ownerName).toBe('datasets.licenceOwnerProblem');
  });

  it('a licence stored without a source owner does not stop other saves', () => {
    const form = licenceFormOf(
      viewWith({ licence: { status: 'unknown', note: 'Spurt 10. des., ikke svar' } }),
    );

    expect(licenceProblems(form)).toEqual({});
  });
});

describe('the licence card hint', () => {
  it('names a known licence only while the state is a licence, not terms', () => {
    const known = { status: 'licensed' as const, url: nlod, label: 'NLOD 2.0' };
    const view = viewWith({ licence: known });
    const card = (status: 'licensed' | 'terms') =>
      render(
        <LicenceCard
          form={{ ...licenceFormOf(view), status }}
          set={() => undefined}
          tried={false}
          known={known}
        />,
      );

    card('licensed');
    expect(screen.queryByText('Kjent lisens: NLOD 2.0')).not.toBeNull();
    cleanup();
    card('terms');
    expect(screen.queryByText('Kjent lisens: NLOD 2.0')).toBeNull();
  });
});

describe('the read-only licence facts', () => {
  it('show the credit in English to an English reader', () => {
    render(
      <LocaleProvider preference="en">
        <LicenceFacts view={stortinget} />
      </LocaleProvider>,
    );

    const card = screen.getByRole('region', { name: 'Licence and source owner' });
    expect(card.textContent).toContain('Source: the Storting');
    expect(card.textContent).not.toContain('Kilde: Stortinget');
  });

  it('show the bokmål credit to an English reader when there is no English one', () => {
    const view = viewWith({
      licence: { status: 'licensed', url: nlod, credit: { text: { nb: 'Kilde: Stortinget' } } },
    });
    render(
      <LocaleProvider preference="en">
        <LicenceFacts view={view} />
      </LocaleProvider>,
    );

    expect(screen.getByRole('region').textContent).toContain('Kilde: Stortinget');
  });
});
