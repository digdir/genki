import { Paragraph } from '@digdir/designsystemet-react';
import { usePortalFormat } from '../../format';
import type { Format, T } from '../../i18n';
import { changeLabel } from '../services/setup-change-text';
import type { DraftChange } from '../services/setup-diff';
import {
  changeOf,
  formatValue,
  measuredAt,
  metricLabels,
  metricRows,
  type Change,
  type EditionComparison,
  type MetricId,
} from './compare';
import './quality.css';

export const whenOf = (t: T, f: Format, iso: string) =>
  t('v3Quality.when', {
    date: new Intl.DateTimeFormat(f.locale === 'en' ? 'en-GB' : 'nb-NO', {
      day: 'numeric',
      month: 'short',
      timeZone: 'Europe/Oslo',
    })
      .format(new Date(iso))
      .replace(/\.$/, ''),
    time: f.time(iso),
  });

export const changedAreas = (t: T, changes: DraftChange[]) =>
  [...new Set(changes.map((c) => changeLabel(t, c)))].join(', ');

export const basisText = (
  t: T,
  f: Format,
  c: EditionComparison,
  changes: DraftChange[],
): string => {
  const at = measuredAt(c);
  if (!at) return t('v3Quality.notMeasured');
  const when = whenOf(t, f, at);
  if (!c.draft) return t('v3Quality.basisInUse', { when });
  if (c.stale) return t('v3Quality.basisStale', { when });
  return changes.length
    ? t('v3Quality.basisChanges', {
        when,
        count: changes.length,
        areas: changedAreas(t, changes),
      })
    : t('v3Quality.basis', { when });
};

const ChangeText = ({ change }: { change: Change | undefined }) =>
  change ? (
    <span className="v3-quality-change" data-tone={change.tone}>
      {change.arrow ? <span aria-hidden="true">{change.arrow} </span> : null}
      {change.text}
    </span>
  ) : null;

const values = (c: EditionComparison, id: MetricId) =>
  [c.inUse?.values[id], c.draft?.values[id]] as const;

export const CompareTable = ({ comparison }: { comparison: EditionComparison }) => {
  const { t, f } = usePortalFormat();
  return (
    <table className="v3-quality-table" aria-label={t('v3Quality.tableLabel')}>
      <thead>
        <tr>
          <td />
          <th scope="col">{t('v3Quality.colInUse')}</th>
          <th scope="col">{t('v3Quality.colDraft')}</th>
          <th scope="col">{t('v3Quality.colChange')}</th>
        </tr>
      </thead>
      <tbody>
        {metricRows(comparison).map((id) => {
          const [before, after] = values(comparison, id);
          return (
            <tr key={id} data-metric={id}>
              <th scope="row">{t(metricLabels[id])}</th>
              <td data-measured={before !== undefined}>{formatValue(t, f, id, before)}</td>
              <td data-measured={after !== undefined}>{formatValue(t, f, id, after)}</td>
              <td>
                <ChangeText change={changeOf(t, f, id, before, after)} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};

export const CompareCells = ({ comparison }: { comparison: EditionComparison }) => {
  const { t, f } = usePortalFormat();
  return (
    <dl className="v3-quality-cells" aria-label={t('v3Quality.tableLabel')}>
      {metricRows(comparison)
        .filter((id) => id !== 'notCovered')
        .map((id) => {
          const [before, after] = values(comparison, id);
          const shown = after ?? before;
          return (
            <div key={id} data-metric={id}>
              <dt>{t(metricLabels[id])}</dt>
              <dd>
                <span className="v3-quality-cell-value" data-measured={shown !== undefined}>
                  {formatValue(t, f, id, shown)}
                </span>
                {before !== undefined && after !== undefined ? (
                  <span className="v3-quality-cell-from">
                    {t('v3Quality.from', { value: formatValue(t, f, id, before) })}
                  </span>
                ) : null}
              </dd>
              <dd>
                <ChangeText change={changeOf(t, f, id, before, after)} />
              </dd>
            </div>
          );
        })}
    </dl>
  );
};

export const BasisLine = ({ text }: { text: string }) => (
  <Paragraph data-size="sm" className="v3-quality-basis">
    {text}
  </Paragraph>
);
