import { Button, Card, Heading } from '@digdir/designsystemet-react';
import { useState } from 'react';
import { assignmentOf, techniqueById, useTechniqueState, type Output } from '../../mock/techniques';
import { useServiceV3 } from '../service-v3/context';
import { totalOf } from './logic';
import { TechniqueChooser, TriggerOutput } from './TechniqueChooser';
import { TechniqueEditor } from './TechniqueEditor';
import { techniqueHref } from './logic';
import { useTx } from './text';
import './techniques.css';

export const useServiceTechnique = () => {
  const { id, definition } = useServiceV3();
  const store = useTechniqueState();
  const spec = definition.spec as { strategy?: { id?: string }; output?: { kind?: string } };
  const a = assignmentOf(store, id, spec.strategy?.id, spec.output?.kind === 'fields');
  const technique = techniqueById(store, a.technique);
  const preset = technique?.presets.find((p) => p.id === a.preset) ?? technique?.presets[0];
  return { store, technique, preset };
};

const sayKey: Record<Output, 'tech.sayAnswer'> = {
  answer: 'tech.sayAnswer',
  fields: 'tech.sayFields' as 'tech.sayAnswer',
  table: 'tech.sayTable' as 'tech.sayAnswer',
  file: 'tech.sayFile' as 'tech.sayAnswer',
  system: 'tech.saySystem' as 'tech.sayAnswer',
};

export const useHowTitle = () => {
  const { t } = useTx();
  const { technique } = useServiceTechnique();
  return technique?.trigger === 'question' ? t('tech.howAnswers') : t('tech.howWorks');
};

export const TechniqueHowCard = () => {
  const x = useTx();
  const { t, d } = x;
  const { id, readOnly, tenantName } = useServiceV3();
  const { store, technique, preset } = useServiceTechnique();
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
        <TriggerOutput t={technique} x={x} />
        <span className="tq-muted">
          {t(technique.owner === 'digdir' ? 'tech.serviceDigdir' : 'tech.serviceOwn', {
            version: technique.version,
          })}{' '}
          {t('tech.serviceCost', { time: x.sec(total.s), kr: x.nok(total.kr) })}
        </span>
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
