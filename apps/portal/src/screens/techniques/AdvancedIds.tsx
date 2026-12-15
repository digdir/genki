import { Details } from '@digdir/designsystemet-react';
import { useTx } from './text';

export const AdvancedIds = ({ rows }: { rows: [label: string, value: string | undefined][] }) => {
  const { t } = useTx();
  const shown = rows.filter((r): r is [string, string] => !!r[1]);
  if (!shown.length) return null;
  return (
    <Details data-size="sm">
      <Details.Summary>{t('tech.advanced')}</Details.Summary>
      <Details.Content>
        <dl className="tq-facts">
          {shown.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                <code>{value}</code>
              </dd>
            </div>
          ))}
        </dl>
      </Details.Content>
    </Details>
  );
};
