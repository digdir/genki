import { Fieldset, Link, Radio, Textfield } from '@digdir/designsystemet-react';
import { orgNumberValid } from '@genai/contracts';
import type {
  DatasetChange,
  DatasetLicence,
  DatasetSourceOwner,
  DatasetView,
  LicenceStatus,
} from '../../api/datasets';
import { useLocale } from '@genai/i18n/react';
import { useT, type PlainKey } from '../../i18n';

/** The licence card's fields as typed; status '' is no licence written yet (#1440). */
export interface LicenceForm {
  status: LicenceStatus | '';
  url: string;
  note: string;
  creditNb: string;
  creditEn: string;
  /** The credit's licence and address, kept as stored: the card does not show them. */
  creditLicence: string;
  creditUrl: string;
  ownerName: string;
  ownerOrg: string;
}

export const licenceFormOf = (view: DatasetView): LicenceForm => ({
  status: view.licence?.status ?? '',
  url: view.licence?.url ?? '',
  note: view.licence?.note ?? '',
  creditNb: view.licence?.credit?.text.nb ?? '',
  creditEn: view.licence?.credit?.text.en ?? '',
  creditLicence: view.licence?.credit?.licence ?? '',
  creditUrl: view.licence?.credit?.url ?? '',
  ownerName: view.sourceOwner?.name ?? '',
  ownerOrg: view.sourceOwner?.orgNumber ?? '',
});

const statuses: [LicenceForm['status'], PlainKey, PlainKey][] = [
  ['', 'datasets.licenceNotGiven', 'datasets.licenceNotGivenHelp'],
  ['licensed', 'datasets.licenceLicensed', 'datasets.licenceLicensedHelp'],
  ['terms', 'datasets.licenceTerms', 'datasets.licenceTermsHelp'],
  ['unknown', 'datasets.licenceUnknown', 'datasets.licenceUnknownHelp'],
];

const statusText: Record<LicenceStatus, PlainKey> = {
  licensed: 'datasets.licenceLicensed',
  terms: 'datasets.licenceTerms',
  unknown: 'datasets.licenceUnknown',
};

const isAddress = (typed: string) => {
  try {
    return ['https:', 'http:'].includes(new URL(typed.trim()).protocol);
  } catch {
    return false;
  }
};

type Problems = Partial<Record<'url' | 'note' | 'creditNb' | 'ownerName' | 'ownerOrg', PlainKey>>;

/** What the card's state still needs: licensed an address, terms an address and a note, unknown a note. */
export const licenceProblems = (form: LicenceForm): Problems => {
  const problems: Problems = {};
  if ((form.status === 'licensed' || form.status === 'terms') && !isAddress(form.url))
    problems.url = 'datasets.licenceUrlProblem';
  if ((form.status === 'terms' || form.status === 'unknown') && !form.note.trim())
    problems.note = 'datasets.licenceNoteProblem';
  if (form.status && form.creditEn.trim() && !form.creditNb.trim())
    problems.creditNb = 'datasets.licenceCreditEnProblem';
  if (form.ownerOrg.trim() && !form.ownerName.trim())
    problems.ownerName = 'datasets.licenceOwnerProblem';
  if (form.ownerOrg.trim() && !orgNumberValid(form.ownerOrg.trim()))
    problems.ownerOrg = 'datasets.licenceOrgNumberProblem';
  return problems;
};

const licenceOf = (form: LicenceForm): Omit<DatasetLicence, 'label'> | null => {
  if (!form.status) return null;
  const note = form.note.trim();
  const credit = form.creditNb.trim()
    ? {
        credit: {
          text: {
            nb: form.creditNb.trim(),
            ...(form.creditEn.trim() ? { en: form.creditEn.trim() } : {}),
          },
          ...(form.creditLicence ? { licence: form.creditLicence } : {}),
          ...(form.creditUrl ? { url: form.creditUrl } : {}),
        },
      }
    : {};
  return {
    status: form.status,
    ...(form.status !== 'unknown' ? { url: form.url.trim() } : {}),
    ...(note ? { note } : {}),
    ...credit,
  };
};

const ownerOf = (form: LicenceForm): DatasetSourceOwner | null =>
  form.ownerName.trim()
    ? {
        name: form.ownerName.trim(),
        ...(form.ownerOrg.trim() ? { orgNumber: form.ownerOrg.trim() } : {}),
      }
    : null;

const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

/** Only the parts of the card whose saved value changed; null clears what was stored. */
export const licenceChange = (
  form: LicenceForm,
  saved: LicenceForm,
): Pick<DatasetChange, 'licence' | 'sourceOwner'> => {
  const licence = licenceOf(form);
  const sourceOwner = ownerOf(form);
  return {
    ...(differs(licence, licenceOf(saved)) ? { licence } : {}),
    ...(differs(sourceOwner, ownerOf(saved)) ? { sourceOwner } : {}),
  };
};

export const LicenceCard = ({
  form,
  set,
  tried,
  known,
}: {
  form: LicenceForm;
  set: (patch: Partial<LicenceForm>) => void;
  tried: boolean;
  /** The stored licence, whose label the API gives when it knows the address. */
  known?: DatasetLicence;
}) => {
  const t = useT();
  const problems = tried ? licenceProblems(form) : {};
  const error = (key: keyof Problems) => (problems[key] ? t(problems[key]) : undefined);
  return (
    <section aria-labelledby="lisens-h" className="source-card">
      <h2 id="lisens-h" className="card-title">
        {t('datasets.licenceHeading')}
      </h2>
      <p className="meta">{t('datasets.licenceIntro')}</p>
      <Fieldset>
        <Fieldset.Legend>{t('datasets.licenceQuestion')}</Fieldset.Legend>
        {statuses.map(([value, label, help]) => (
          <Radio
            key={value || 'none'}
            name="licence-status"
            value={value}
            label={t(label)}
            description={t(help)}
            checked={form.status === value}
            onChange={() => set({ status: value })}
          />
        ))}
      </Fieldset>
      {form.status === 'licensed' || form.status === 'terms' ? (
        <Textfield
          type="url"
          label={t(form.status === 'terms' ? 'datasets.licenceTermsUrl' : 'datasets.licenceUrl')}
          value={form.url}
          description={
            form.status === 'licensed' && known?.label && known.url === form.url.trim()
              ? t('datasets.licenceKnownAs', { label: known.label })
              : undefined
          }
          error={error('url')}
          onChange={(e) => set({ url: e.target.value })}
        />
      ) : null}
      {form.status ? (
        <>
          <Textfield
            label={t(
              form.status === 'licensed' ? 'datasets.licenceNoteOptional' : 'datasets.licenceNote',
            )}
            description={t('datasets.licenceNoteHelp')}
            multiline
            rows={2}
            value={form.note}
            error={error('note')}
            onChange={(e) => set({ note: e.target.value })}
          />
          <Textfield
            label={t('datasets.licenceCreditNb')}
            description={t('datasets.licenceCreditHelp')}
            multiline
            rows={2}
            value={form.creditNb}
            error={error('creditNb')}
            onChange={(e) => set({ creditNb: e.target.value })}
          />
          <Textfield
            label={t('datasets.licenceCreditEn')}
            multiline
            rows={2}
            value={form.creditEn}
            onChange={(e) => set({ creditEn: e.target.value })}
          />
        </>
      ) : null}
      <Textfield
        label={t('datasets.licenceOwner')}
        description={t('datasets.licenceOwnerHelp')}
        value={form.ownerName}
        error={error('ownerName')}
        onChange={(e) => set({ ownerName: e.target.value })}
      />
      <Textfield
        label={t('datasets.licenceOrgNumber')}
        description={t('datasets.licenceOrgNumberHelp')}
        inputMode="numeric"
        value={form.ownerOrg}
        error={error('ownerOrg')}
        onChange={(e) => set({ ownerOrg: e.target.value })}
      />
    </section>
  );
};

/** The same facts, read only: for a member who cannot edit the dataset, and on its Katalog page. */
export const LicenceFacts = ({
  view,
  catalogue = false,
}: {
  view: DatasetView;
  /** On a Katalog page, in its card style, and shown to the owner even when nothing is set. */
  catalogue?: boolean;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const { licence, sourceOwner } = view;
  if (!licence && !sourceOwner && !(catalogue && view.editable)) return null;
  const owner = sourceOwner
    ? [sourceOwner.name, sourceOwner.orgNumber].filter(Boolean).join(' · ')
    : undefined;
  const facts = (
    <dl className={catalogue ? 'c4-facts' : 'source-dl'}>
      <div>
        <dt>{t('datasets.licenceFactStatus')}</dt>
        <dd>
          {licence
            ? [t(statusText[licence.status]), licence.label].filter(Boolean).join(': ')
            : t('datasets.licenceNotGiven')}
        </dd>
      </div>
      {licence?.url ? (
        <div>
          <dt>{t('datasets.licenceFactAddress')}</dt>
          <dd className="fact-text">
            <Link href={licence.url}>{licence.url}</Link>
          </dd>
        </div>
      ) : null}
      {licence?.note ? (
        <div>
          <dt>{t('datasets.licenceFactNote')}</dt>
          <dd>{licence.note}</dd>
        </div>
      ) : null}
      {licence?.credit ? (
        <div>
          <dt>{t('datasets.licenceFactCredit')}</dt>
          <dd>
            {locale === 'en'
              ? (licence.credit.text.en ?? licence.credit.text.nb)
              : licence.credit.text.nb}
          </dd>
        </div>
      ) : null}
      {owner ? (
        <div>
          <dt>{t('datasets.licenceFactOwner')}</dt>
          <dd>{owner}</dd>
        </div>
      ) : null}
    </dl>
  );
  return catalogue ? (
    <section aria-labelledby="lisens-fakta-h" className="c4-card2">
      <div className="c4-card2-head">
        <h2 id="lisens-fakta-h">{t('datasets.licenceHeading')}</h2>
      </div>
      <div className="c4-card2-body">{facts}</div>
    </section>
  ) : (
    <section aria-labelledby="lisens-fakta-h" className="source-card">
      <h2 id="lisens-fakta-h" className="card-title">
        {t('datasets.licenceHeading')}
      </h2>
      {facts}
    </section>
  );
};
