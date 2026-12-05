import { Alert, Button, Heading, Link, Paragraph, Table, Tag } from '@digdir/designsystemet-react';
import { useState } from 'react';
import {
  copyStepDef,
  ownerName,
  roleModels,
  stepDefById,
  stepUsedBy,
  techniqueById,
  useTechniqueState,
  type FieldDef,
  type StepDef,
} from './store';
import type { ScreenProps } from '../../screen';
import { StepDialog } from './StepForm';
import { AdvancedIds } from './AdvancedIds';
import { techniqueHref } from './logic';
import { useTx, type Tx } from './text';
import './techniques.css';

export const stepDefHref = (id: string) => `#/building-blocks/stepdef/${encodeURIComponent(id)}`;

export const stepKindLabel = (d: StepDef, x: Tx) => x.t(`tech.stepKind_${d.kind}`);

const FieldsTable = ({ caption, fields, x }: { caption: string; fields: FieldDef[]; x: Tx }) =>
  fields.length ? (
    <Table data-size="sm" className="tq-fields-table">
      <caption>{caption}</caption>
      <Table.Head>
        <Table.Row>
          <Table.HeaderCell>{x.t('tech.fFieldName')}</Table.HeaderCell>
          <Table.HeaderCell>{x.t('tech.fFieldType')}</Table.HeaderCell>
        </Table.Row>
      </Table.Head>
      <Table.Body>
        {fields.map((f) => (
          <Table.Row key={f.name}>
            <Table.Cell>
              <code>{f.name}</code>
            </Table.Cell>
            <Table.Cell>{x.t(`tech.type_${f.type}`)}</Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table>
  ) : null;

export const StepDefBody = ({ def }: { def: StepDef }) => {
  const x = useTx();
  const { t, d } = x;
  const store = useTechniqueState();
  const fromT = def.composite ? techniqueById(store, def.composite.from) : undefined;
  return (
    <div className="tq-def">
      <div className="tq-io-grid">
        <FieldsTable caption={t('tech.fInputs')} fields={def.inputs} x={x} />
        <FieldsTable caption={t('tech.fOutputs')} fields={def.outputs} x={x} />
      </div>
      {def.model ? (
        <section className="stack-sm">
          <Heading level={2} data-size="2xs">
            {t('tech.fPrompt')}
          </Heading>
          <pre className="tq-yaml">{def.model.prompt}</pre>
          <span className="tq-muted">
            {t('tech.fRole')}: {roleModels[def.model.role]?.('standard')[0] ?? def.model.role},{' '}
            {t('tech.temperature')} {def.model.temperature}
          </span>
        </section>
      ) : null}
      {def.code ? (
        <section className="stack-sm">
          <Heading level={2} data-size="2xs">
            {t('tech.code')}
          </Heading>
          <pre className="tq-yaml">{def.code.source}</pre>
          <dl className="tq-facts">
            <div>
              <dt>{t('tech.language')}</dt>
              <dd>{def.code.language}</dd>
            </div>
            <div>
              <dt>{t('tech.limits')}</dt>
              <dd>
                {def.code.timeoutS} s, {def.code.memoryMiB} MiB, {t('tech.network')}:{' '}
                {def.code.network ? def.code.hosts || '*' : t('tech.none')}
              </dd>
            </div>
            <div>
              <dt>{t('tech.approver')}</dt>
              <dd>{t(`tech.approver_${def.code.approver}` as 'tech.approver_owner')}</dd>
            </div>
          </dl>
        </section>
      ) : null}
      {def.external ? (
        <dl className="tq-facts">
          <div>
            <dt>{t('tech.protocol')}</dt>
            <dd>{def.external.protocol.toUpperCase()}</dd>
          </div>
          <div>
            <dt>{t('tech.endpoint')}</dt>
            <dd>
              <code>{def.external.endpoint}</code>
              {def.external.tool ? (
                <>
                  {' '}
                  <code>{def.external.tool}</code>
                </>
              ) : null}
            </dd>
          </div>
          <div>
            <dt>{t('tech.authRef')}</dt>
            <dd>
              <code>{def.external.authRef}</code>
            </dd>
          </div>
          <div>
            <dt>{t('tech.timeout')}</dt>
            <dd>{def.external.timeoutS}</dd>
          </div>
        </dl>
      ) : null}
      {def.composite && fromT ? (
        <section className="stack-sm">
          <Heading level={2} data-size="2xs">
            {t('tech.inThisStep')}
          </Heading>
          <ol className="tq-ch-steps">
            {fromT.steps
              .filter((s) => def.composite?.steps.includes(s.id))
              .map((s) => (
                <li key={s.uid}>
                  <span>{d(s.name)}</span>
                  {def.composite?.slots.includes(s.id) ? (
                    <Tag data-size="sm" data-color="info">
                      {t('tech.kind_slot')}
                    </Tag>
                  ) : null}
                </li>
              ))}
          </ol>
          <span className="tq-muted">
            {t('tech.fromTechnique')}: <Link href={techniqueHref(fromT.id)}>{d(fromT.name)}</Link>
          </span>
        </section>
      ) : null}
    </div>
  );
};

export const StepDefPage = ({ route, tenantName }: ScreenProps) => {
  const x = useTx();
  const { t, d } = x;
  const [, , id] = route.segments;
  const store = useTechniqueState();
  const def = id ? stepDefById(store, decodeURIComponent(id)) : undefined;
  const [editing, setEditing] = useState(false);
  if (!def)
    return (
      <div className="tq-page">
        <Heading level={1} data-size="md">
          {t('tech.stepNotFound')}
        </Heading>
        <Link href="#/building-blocks?type=step">{t('tech.toSteps')}</Link>
      </div>
    );
  const digdir = def.owner === 'digdir';
  const users = stepUsedBy(store, def);
  return (
    <div className="tq-page stack-md">
      <Paragraph data-size="sm">
        <Link href="#/building-blocks?type=step">{t('tech.catalogue')}</Link> /{' '}
        {t('tech.stepsTitle')}
      </Paragraph>
      <div className="tq-page-head">
        <div className="stack-sm">
          <Heading level={1} data-size="md">
            {d(def.name)}
          </Heading>
          <Paragraph data-size="sm">{d(def.line)}</Paragraph>
          <span className="tq-page-meta">
            <Tag data-size="sm" data-color="neutral">
              {stepKindLabel(def, x)}
            </Tag>
            <span>{ownerName(def.owner, tenantName)}</span>
            <span>{t('tech.version', { version: def.version })}</span>
            {def.tierNote ? <span>{d(def.tierNote)}</span> : null}
            {digdir ? (
              <Tag data-size="sm" data-color="neutral">
                {t('tech.readOnly')}
              </Tag>
            ) : null}
          </span>
          <AdvancedIds
            rows={[
              [t('tech.factId'), def.id],
              [t('tech.factUses'), def.uses],
            ]}
          />
        </div>
        <div className="tq-actions">
          {digdir ? null : (
            <Button variant="secondary" data-size="sm" onClick={() => setEditing(true)}>
              {t('tech.editStep')}
            </Button>
          )}
          <Button
            variant={digdir ? 'secondary' : 'tertiary'}
            data-size="sm"
            onClick={() => {
              const copy = copyStepDef(def.id, t('tech.copyName', { name: d(def.name) }));
              if (copy) window.location.hash = stepDefHref(copy.id);
            }}
          >
            {t('tech.copy')}
          </Button>
        </div>
      </div>
      {digdir ? (
        <Paragraph data-size="sm" className="tq-muted">
          {t('tech.digdirStepNotice')}
        </Paragraph>
      ) : null}
      {def.warn ? (
        <Alert data-color="warning" data-size="sm">
          {d(def.warn)}
        </Alert>
      ) : null}
      <div className="tq-surface" data-framed>
        <StepDefBody def={def} />
      </div>
      <div className="tq-page-foot">
        <section className="stack-sm">
          <Heading level={2} data-size="2xs">
            {t('tech.usedByTitle')}
          </Heading>
          {users.length ? (
            <ul className="tq-list">
              {users.map((u) => (
                <li key={u.id}>
                  <Link href={techniqueHref(u.id)}>{d(u.name)}</Link>
                </li>
              ))}
            </ul>
          ) : (
            <Paragraph data-size="sm">{t('tech.usedByNone')}</Paragraph>
          )}
        </section>
        <section className="stack-sm">
          <Heading level={2} data-size="2xs">
            {t('tech.versions')}
          </Heading>
          <ul className="tq-list">
            {[...def.versions].reverse().map((v) => (
              <li key={v.version}>
                {t('tech.versionLine', {
                  version: v.version,
                  date: x.date(v.at),
                  by: v.by,
                  reason: d(v.reason),
                })}
              </li>
            ))}
          </ul>
        </section>
      </div>
      {editing ? (
        <StepDialog
          editing={def}
          onClose={() => setEditing(false)}
          onSaved={() => setEditing(false)}
        />
      ) : null}
    </div>
  );
};
