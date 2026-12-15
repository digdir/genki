import { Heading, Link, Paragraph } from '@digdir/designsystemet-react';
import {
  BooksIcon,
  CogIcon,
  CpuIcon,
  FileTextIcon,
  PaletteIcon,
  ShieldIcon,
  WrenchIcon,
} from '@navikt/aksel-icons';
import { Fragment, useState } from 'react';
import { Icon, type IconComponent } from '../../components/Icon';
import type { ServiceDefinition } from '../../data/service-definition';
import { useT, type T } from '../../i18n';
import { DiffLines } from '../quality/DiffLines';
import { lineDiff } from '../quality/diff';
import { withPromptFiles } from '../services/SetupTab';
import { changeLabel, changeText, type ChangeNames } from '../services/setup-change-text';
import type { DraftChange } from '../services/setup-diff';
import { useServiceV3 } from './context';
import { ownInstructionsOf, sourceRuleValue } from './design-changes';
import { v3Href, type V3Tab } from './tabs';

const instructionTopics = new Set(['instructions', 'examples', 'languages']);

const isInstructions = (c: DraftChange) => instructionTopics.has(c.topic);

const labelOf = (t: T, c: DraftChange) =>
  c.topic === 'strategy' ? t('v3Publish.technique') : changeLabel(t, c);

export const publishRows = (t: T, changes: DraftChange[], names: ChangeNames) => {
  const seen = new Set<string>();
  return changes.flatMap((c) => {
    const text = changeText(t, c, names);
    if (seen.has(text)) return [];
    seen.add(text);
    const [before, after] = sides(t, c, names);
    return [{ key: text, c, label: labelOf(t, c), before, after }];
  });
};

const iconOf = (c: DraftChange): IconComponent =>
  isInstructions(c)
    ? FileTextIcon
    : c.topic === 'design'
      ? PaletteIcon
      : c.area === 'model'
        ? CpuIcon
        : c.area === 'sources'
          ? BooksIcon
          : c.area === 'tools'
            ? WrenchIcon
            : c.area === 'guards' || c.area === 'risk'
              ? ShieldIcon
              : CogIcon;

export const whereOf = ({ area, topic, subject }: DraftChange): [V3Tab, string] =>
  topic === 'design'
    ? ['interface', '']
    : topic === 'purpose'
      ? ['setup', '/publish']
      : topic === 'guard' && subject === 'language'
        ? ['setup', '/language']
        : topic === 'sourceRule'
          ? ['advanced', '/config']
          : area === 'how' || area === 'tools' || area === 'variants' || area === 'limits'
            ? ['advanced', `/${area}`]
            : area === 'channels'
              ? ['advanced', '/channels']
              : area === 'guards' || area === 'risk'
                ? ['advanced', '/access']
                : area === 'quality'
                  ? ['quality', '']
                  : ['setup', ''];

const tabLabel: Record<
  V3Tab,
  'v3Frame.tabSetup' | 'v3Frame.tabInterface' | 'v3Frame.tabAdvanced' | 'v3Frame.tabQuality'
> = {
  overview: 'v3Frame.tabSetup',
  setup: 'v3Frame.tabSetup',
  interface: 'v3Frame.tabInterface',
  quality: 'v3Frame.tabQuality',
  log: 'v3Frame.tabSetup',
  advanced: 'v3Frame.tabAdvanced',
};

const instructionsOf = (d: ServiceDefinition | undefined, files: Record<string, string>) =>
  d ? ownInstructionsOf(withPromptFiles(d, files).spec) : '';

const sides = (t: T, c: DraftChange, names: ChangeNames): [string, string] => {
  if (c.topic === 'model' || c.topic === 'fallback')
    return [c.before ? names.model(c.before) : '', c.after ? names.model(c.after) : ''];
  if (c.topic === 'name') return [c.before ?? '', c.after ?? ''];
  if (c.topic === 'sourceRule') return [sourceRuleValue(t, c.before), sourceRuleValue(t, c.after)];
  return ['', changeText(t, c, names)];
};

export const PublishChanges = () => {
  const t = useT();
  const { changes, changeNames, routeId, definition, files, inUse, inUseFiles, inUseVersion } =
    useServiceV3();
  const [diffOpen, setDiffOpen] = useState(false);
  const before = instructionsOf(inUse, inUseFiles);
  const after = instructionsOf(definition, files);
  const lines = lineDiff(before, after);
  const added = lines.filter(([op]) => op === 'add').length;
  const removed = lines.filter(([op]) => op === 'remove').length;
  const rows = publishRows(t, changes, changeNames).map((row) =>
    row.c.topic === 'instructions'
      ? {
          ...row,
          after:
            added || removed
              ? [
                  ...(added ? [t('v3Publish.added', { count: added })] : []),
                  ...(removed ? [t('v3Publish.removed', { count: removed })] : []),
                ].join(', ')
              : row.after,
          diff: before !== after,
        }
      : { ...row, diff: false },
  );
  return (
    <section aria-labelledby="v3-publish-changes" className="v3-publish-section">
      <Heading level={2} data-size="xs" id="v3-publish-changes">
        {t('v3Publish.changesTitle')}
      </Heading>
      {inUseVersion === undefined ? (
        <Paragraph data-size="sm">{t('v3Publish.firstPublish')}</Paragraph>
      ) : rows.length === 0 ? (
        <Paragraph data-size="sm">{t('v3Publish.noChanges')}</Paragraph>
      ) : (
        <>
          {rows.length > 1 ? (
            <Paragraph data-size="sm" className="v3-publish-meta">
              {t('v3Publish.allTogether')}
            </Paragraph>
          ) : null}
          <ul className="v3-publish-changes">
            {rows.map((row) => {
              const [tab, rest] = whereOf(row.c);
              return (
                <Fragment key={row.key}>
                  <li>
                    <span className="v3-tile" aria-hidden="true">
                      <Icon icon={iconOf(row.c)} size={18} />
                    </span>
                    <span className="v3-publish-change-label">{row.label}</span>
                    <span className="v3-publish-change-value">
                      {row.before ? (
                        <>
                          {row.before} <span aria-label={t('v3Publish.becomes')}>→</span>{' '}
                          <strong>{row.after}</strong>
                        </>
                      ) : (
                        row.after
                      )}
                    </span>
                    {row.diff ? (
                      <Link asChild>
                        <button
                          type="button"
                          className="link-button v3-publish-change-link"
                          aria-expanded={diffOpen}
                          onClick={() => setDiffOpen((open) => !open)}
                        >
                          {t('v3Publish.showChange')}
                        </button>
                      </Link>
                    ) : (
                      <Link
                        className="v3-publish-change-link"
                        href={v3Href(routeId, tab, 'test', rest)}
                      >
                        {t('v3Publish.goTo', { place: t(tabLabel[tab]) })}
                      </Link>
                    )}
                  </li>
                  {row.diff && diffOpen ? (
                    <li className="v3-publish-change-diff">
                      <DiffLines
                        title={t('setupList.areaInstructions')}
                        before={before}
                        after={after}
                      />
                    </li>
                  ) : null}
                </Fragment>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
};
