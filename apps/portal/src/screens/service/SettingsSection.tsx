import { Switch } from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { useState } from 'react';
import type { SettingRow } from '../../data/settings';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import type { ScreenProps } from '../../screen';
import { Settings } from '../Settings';
import { RowsArea } from '../services/setup-area-views';
import { settingLabels } from '../settings/labels';
import { settingLabel } from '../settings/text';
import type { CostCapView } from '../../api/cost-cap';
import { CostCapEditor, costCapText } from './CostCap';

export interface LimitsSummary {
  logMasked: boolean;
  own: Record<string, unknown>;
  onLogging: (masked: boolean) => void;
}

const usageDays = 30;

const shown = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : JSON.stringify(value);

export const SettingsSection = (
  props: ScreenProps & { id: string; limits?: LimitsSummary | undefined; readOnly?: boolean },
) => {
  const t = useT();
  const f = useFormat();
  const [editing, setEditing] = useState(false);
  const [capEditing, setCapEditing] = useState(false);
  const { api, tenant, id } = props;
  const [savedCap, setSavedCap] = useState<{ id: string; view: CostCapView }>();
  const [capLoad] = useAsync(
    async () =>
      props.limits ? await api.costCap.get(tenant, id).catch(() => undefined) : undefined,
    [api, tenant, id, !!props.limits],
  );
  const cap =
    (savedCap?.id === id ? savedCap.view : undefined) ??
    (capLoad.status === 'ready' ? capLoad.data : undefined);
  const [usage] = useAsync(
    async (signal) =>
      props.limits ? await api.usage(tenant, usageDays, signal).catch(() => undefined) : undefined,
    [api, tenant, !!props.limits],
  );
  const report = usage.status === 'ready' ? usage.data : undefined;
  const mine =
    report && Array.isArray(report.byService)
      ? report.byService.find((s) => s.service === id)?.usage
      : undefined;
  const runs = mine ? (mine.runs ?? mine.requests) : 0;
  const cost = f.currency((mine?.costMicroNok ?? 0) / 1_000_000);
  const settings = <Settings {...props} context={{ kind: 'service', id: props.id }} />;
  const { limits } = props;
  if (!limits) return settings;
  const open = () => setEditing(true);
  return (
    <div className="stack-sm">
      <Switch
        label={t('v3Advanced.loggingMasked')}
        checked={limits.logMasked}
        disabled={props.readOnly ?? false}
        onChange={(e) => limits.onLogging(e.target.checked)}
      />
      <RowsArea
        rows={[
          ...(report
            ? [
                {
                  key: 'usage',
                  title: t('v3Advanced.usageTitle'),
                  text: runs
                    ? t('v3Advanced.usageLine', { count: runs, cost })
                    : t('v3Advanced.usageNone'),
                },
              ]
            : []),
          ...(cap
            ? [
                {
                  key: 'cost-cap',
                  title: t('v3Advanced.costCapTitle'),
                  text: costCapText(cap, t, f),
                  action: {
                    label: t('setupList.edit'),
                    aria: t('setupList.editNamed', { name: t('v3Advanced.costCapTitle') }),
                    onClick: () => setCapEditing(true),
                  },
                },
              ]
            : []),
          ...(report?.quota
            ? [
                {
                  key: 'quota',
                  title: t('v3Advanced.quotaTitle'),
                  text: t('v3Advanced.quotaLine', {
                    used: f.number(report.quota.usedTokens),
                    limit: f.number(report.quota.monthlyTokens),
                  }),
                },
              ]
            : []),
          ...Object.entries(limits.own).map(([key, value]) => {
            const title = settingLabel(t, {
              id: key,
              label: settingLabels[key]?.label ?? key,
            } as SettingRow);
            return {
              key,
              title,
              text: shown(value),
              action: {
                label: t('setupList.edit'),
                aria: t('setupList.editNamed', { name: title }),
                onClick: open,
              },
            };
          }),
        ]}
        addLabel={t('setupList.limitsEdit')}
        editor={settings}
        readOnly={props.readOnly ?? false}
        editing={editing}
        onEditing={setEditing}
      />
      {cap && capEditing && !props.readOnly ? (
        <CostCapEditor
          api={api}
          tenant={tenant}
          service={id}
          view={cap}
          onSaved={(view) => setSavedCap({ id, view })}
          onClose={() => setCapEditing(false)}
        />
      ) : null}
    </div>
  );
};
