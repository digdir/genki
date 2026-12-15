import { Button, Switch } from '@digdir/designsystemet-react';
import { useMemo, useState, type ReactNode } from 'react';
import { forTenant } from '../../data/service-definition';
import { useT } from '../../i18n';
import { parseYaml, toYaml } from '../../yaml';
import { diffRows, type DiffRow } from '../quality/diff';
import { useServiceV3 } from './context';

const versionIn = (yaml: string): number | undefined => {
  try {
    const parsed = parseYaml(yaml) as { metadata?: { version?: unknown } } | undefined;
    return typeof parsed?.metadata?.version === 'number' ? parsed.metadata.version : undefined;
  } catch {
    return undefined;
  }
};

export const useInUseYaml = () => {
  const { inUse, inUseVersion, tenant, routeId, yaml } = useServiceV3();
  return useMemo(() => {
    if (!inUse) return undefined;
    const version = versionIn(yaml) ?? inUseVersion ?? 1;
    return toYaml(forTenant(inUse, { tenant, id: inUse.metadata.id || routeId, version }));
  }, [inUse, inUseVersion, tenant, routeId, yaml]);
};

const DiffLines = ({ rows }: { rows: DiffRow[] }) => (
  <pre className="v3-adv-yaml" tabIndex={0}>
    {rows.map((row, i) =>
      row.op === 'change' ? (
        <span key={i} className="v3-adv-line" data-op="change">
          {row.parts.map(([op, text], j) =>
            op === 'same' ? (
              text
            ) : op === 'add' ? (
              <ins key={j}>{text}</ins>
            ) : (
              <del key={j}>{text}</del>
            ),
          )}
          {'\n'}
        </span>
      ) : (
        <span key={i} className="v3-adv-line" data-op={row.op}>
          {row.op === 'add' ? (
            <ins>{row.text}</ins>
          ) : row.op === 'remove' ? (
            <del>{row.text}</del>
          ) : (
            row.text
          )}
          {'\n'}
        </span>
      ),
    )}
  </pre>
);

export const ConfigView = ({
  title,
  lead,
  editor,
}: {
  title: ReactNode;
  lead: ReactNode;
  editor: ReactNode;
}) => {
  const t = useT();
  const { yaml, readOnly } = useServiceV3();
  const inUseYaml = useInUseYaml();
  const [diff, setDiff] = useState(false);
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);
  const rows = useMemo(
    () => (diff && inUseYaml !== undefined ? diffRows(inUseYaml, yaml) : undefined),
    [diff, inUseYaml, yaml],
  );
  const changed = rows?.some((r) => r.op !== 'same') ?? false;
  const copy = () => {
    void navigator.clipboard?.writeText(yaml).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  return (
    <>
      <div className="v3-adv-head">
        {title}
        <div className="v3-adv-config-tools">
          <Switch
            data-size="sm"
            label={t('v3Advanced.diffToggle')}
            checked={diff}
            onChange={(e) => setDiff(e.target.checked)}
          />
          {editing ? null : (
            <Button variant="tertiary" data-size="sm" onClick={copy}>
              {copied ? t('v3Advanced.copied') : t('v3Advanced.copy')}
            </Button>
          )}
          {readOnly ? null : (
            <Button
              variant="tertiary"
              data-size="sm"
              aria-expanded={editing}
              onClick={() => setEditing((e) => !e)}
            >
              {editing ? t('v3Advanced.closeEditor') : t('v3Advanced.editYaml')}
            </Button>
          )}
        </div>
      </div>
      {lead}
      {editing ? (
        editor
      ) : rows ? (
        <>
          {changed ? null : <p className="v3-adv-meta">{t('v3Advanced.noDiff')}</p>}
          <DiffLines rows={rows} />
        </>
      ) : (
        <>
          {diff && inUseYaml === undefined ? (
            <p className="v3-adv-meta">{t('v3Advanced.noInUse')}</p>
          ) : null}
          <pre className="v3-adv-yaml" tabIndex={0} aria-label={t('v3Advanced.yamlLabel')}>
            {yaml}
          </pre>
        </>
      )}
    </>
  );
};
