import { Button, Card, Heading } from '@digdir/designsystemet-react';
import { useState, type ReactNode } from 'react';
import { keepOwnInstructions } from '../../data/service-languages';
import { useFlag } from '../../flags';
import { BindingOverrides } from './BindingOverrides';
import { useServiceV3 } from '../service-v3/context';
import { techniqueHref, totalOf } from './logic';
import {
  assignmentOf,
  bindingOf,
  copyTechnique,
  hasRunNumbers,
  techniqueById,
  useTechniqueState,
  type Output,
  type Technique,
} from './store';
import { TechniqueChooser } from './TechniqueChooser';
import { IoChips, useOutputWord } from '../service-v3/setup-io';
import { TechniqueEditor } from './TechniqueEditor';
import { useTx } from './text';
import './techniques.css';

export const useServiceTechnique = () => {
  const { id, definition, api, tenant } = useServiceV3();
  const { en } = useTx();
  const store = useTechniqueState({ api, tenant, locale: en ? 'en' : 'nb' });
  const spec = definition.spec as {
    strategy?: { id?: string; config?: Record<string, unknown> };
    output?: { kind?: string };
  };
  const a = assignmentOf(store, id, spec.strategy, spec.output?.kind === 'fields');
  const technique = a ? techniqueById(store, a.technique) : undefined;
  const preset = technique?.presets.find((p) => p.id === a?.preset) ?? technique?.presets[0];
  return { store, technique, preset, fills: a?.fills };
};

export const useServiceUsesTechnique = () => {
  const on = useFlag('techniques');
  const { store, technique } = useServiceTechnique();
  return on && (store.prototype || !!technique);
};

/** Binds the service's test edition to a technique; a Digdir technique is copied into the organisation first. */
const useBindTechnique = () => {
  const { patch, definition } = useServiceV3();
  const { t, d } = useTx();
  const service = definition.metadata.name ?? definition.metadata.id;
  return async (picked: Technique, preset: string) => {
    const own =
      picked.owner === 'digdir'
        ? await copyTechnique(
            picked.id,
            t('tech.copyNameFor', { name: d(picked.name), service }),
            t('tech.copyReason', { name: d(picked.name), version: picked.version }),
          )
        : picked;
    if (!own) throw new Error(`no technique ${picked.id}`);
    const binding = bindingOf(own, own.presets.some((p) => p.id === preset) ? preset : '');
    patch((cur) => ({ strategy: keepOwnInstructions(cur.spec, binding) }));
  };
};

/** «Bytt teknikk» opening the chooser on the page, or `fallback` where it cannot bind. */
export const TechniqueBindAction = ({
  fallback = null,
  inline = false,
}: {
  fallback?: ReactNode;
  inline?: boolean;
} = {}) => {
  const on = useFlag('techniques');
  const { t } = useTx();
  const { id, readOnly, tenantName } = useServiceV3();
  const { store, technique } = useServiceTechnique();
  const bind = useBindTechnique();
  const [choosing, setChoosing] = useState(false);
  if (!on || readOnly || store.prototype || technique) return <>{fallback}</>;
  const button = (
    <Button variant="secondary" data-size="sm" onClick={() => setChoosing(true)}>
      {t('tech.switch')}
    </Button>
  );
  return (
    <>
      {inline ? button : <div className="tq-actions">{button}</div>}
      {choosing ? (
        <TechniqueChooser
          mode="switch"
          serviceId={id}
          tenantName={tenantName}
          onAssign={bind}
          onClose={() => setChoosing(false)}
        />
      ) : null}
    </>
  );
};

const sayKey: Record<Output, 'tech.sayAnswer'> = {
  answer: 'tech.sayAnswer',
  fields: 'tech.sayFields' as 'tech.sayAnswer',
  table: 'tech.sayTable' as 'tech.sayAnswer',
  file: 'tech.sayFile' as 'tech.sayAnswer',
  system: 'tech.saySystem' as 'tech.sayAnswer',
};

export const TechniqueHowCard = () => {
  const x = useTx();
  const { t, d } = x;
  const { id, readOnly, tenantName, definition } = useServiceV3();
  const { store, technique, preset } = useServiceTechnique();
  const bind = useBindTechnique();
  const outputWord = useOutputWord();
  const [switching, setSwitching] = useState(false);
  if (!technique) return null;
  const total = totalOf(technique.steps, preset?.id ?? '', (y) => techniqueById(store, y));
  return (
    <Card data-color="neutral" className="v3-setup-card">
      <div className="stack-sm">
        <p className="tq-service-sentence">
          {t(sayKey[technique.output])} <strong>{d(technique.name)}</strong>
          {preset && technique.presets.length > 1 ? `, ${d(preset.name).toLowerCase()}` : ''}.
        </p>
        <IoChips
          input={t(`tech.trigger_${technique.trigger}`)}
          output={outputWord(definition.spec)}
        />
        <span className="tq-muted">
          {t(technique.owner === 'digdir' ? 'tech.serviceDigdir' : 'tech.serviceOwn', {
            version: technique.version,
          })}
          {hasRunNumbers(technique)
            ? ` ${t('tech.serviceCost', { time: x.sec(total.s), kr: x.nok(total.kr) })}`
            : ''}
        </span>
        <BindingOverrides technique={technique} />
        {readOnly ? null : (
          <div className="tq-actions">
            <Button variant="secondary" data-size="sm" onClick={() => setSwitching(true)}>
              {t('tech.switch')}
            </Button>
            <Button asChild variant="tertiary" data-size="sm">
              <a href={techniqueHref(technique.id, id)}>{t('tech.edit')}</a>
            </Button>
          </div>
        )}
      </div>
      {switching ? (
        <TechniqueChooser
          mode="switch"
          serviceId={id}
          tenantName={tenantName}
          current={{ technique: technique.id, preset: preset?.id ?? '' }}
          {...(store.prototype ? {} : { onAssign: bind })}
          onClose={() => setSwitching(false)}
        />
      ) : null}
    </Card>
  );
};

export const TechniqueAdvanced = () => {
  const x = useTx();
  const { t, d } = x;
  const { id, readOnly } = useServiceV3();
  const { technique, preset } = useServiceTechnique();
  const [presetShown, setPresetShown] = useState<string>();
  if (!technique) return null;
  const digdir = technique.owner === 'digdir';
  const shownPreset = presetShown ?? preset?.id;
  return (
    <TechniqueEditor
      key={technique.id}
      technique={technique}
      mode={digdir || readOnly ? 'view' : 'edit'}
      {...(shownPreset ? { preset: shownPreset } : {})}
      onPreset={setPresetShown}
      framed
      header={
        <div className="tq-page-head">
          <div className="stack-sm">
            <Heading level={2} data-size="xs">
              {d(technique.name)}
            </Heading>
            <span className="tq-muted">
              {t(digdir ? 'tech.digdirReadOnlyLine' : 'tech.ownLine', {
                version: technique.version,
              })}
            </span>
          </div>
          <Button asChild variant="tertiary" data-size="sm">
            <a href={techniqueHref(technique.id, id)}>
              {t(digdir && !readOnly ? 'tech.copyForService' : 'tech.openInCatalogue')}
            </a>
          </Button>
        </div>
      }
    />
  );
};

export const TechniqueRun = () => {
  const { technique, preset } = useServiceTechnique();
  if (!technique) return null;
  return <TechniqueEditor technique={technique} mode="run" preset={preset?.id ?? ''} />;
};
