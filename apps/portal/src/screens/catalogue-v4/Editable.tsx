import {
  Alert,
  Button,
  Checkbox,
  Field as DsField,
  Label,
  Link,
  Paragraph,
  Select,
  Table,
  Tag,
  Textarea,
  Textfield,
} from '@digdir/designsystemet-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { saveEdit, type CatItem, type Snapshot, type Source } from '../../mock/catalogue-v4';
import type { Tx } from '../techniques/text';
import {
  applyFields,
  opsOf,
  snapshotOf,
  variablesIn,
  type Field,
  type SectionSpec,
} from './fields';

const sourceTypes: Source['type'][] = ['upload', 'folder', 'url', 'sync'];

interface Draft {
  snap: Snapshot;
  fields: Field[];
}

const fieldValue = (fl: Field, x: Tx) =>
  fl.unit ? `${x.d(fl.value)} ${x.d(fl.unit)}` : x.d(fl.value);

const Facts = ({ fields, x }: { fields: Field[]; x: Tx }) =>
  fields.length ? (
    <dl className="c4-facts">
      {fields.map((fl) => (
        <div key={fl.key}>
          <dt>{x.d(fl.label)}</dt>
          <dd>{fl.type === 'url' ? <code>{fl.value}</code> : fieldValue(fl, x) || '–'}</dd>
        </div>
      ))}
    </dl>
  ) : null;

const FieldInput = ({ fl, x, onChange }: { fl: Field; x: Tx; onChange: (v: string) => void }) => {
  const label = fl.unit ? `${x.d(fl.label)} (${x.d(fl.unit)})` : x.d(fl.label);
  if (fl.type === 'select')
    return (
      <DsField data-size="sm">
        <Label>{label}</Label>
        <Select value={fl.value} onChange={(e) => onChange(e.target.value)}>
          {(fl.options ?? []).map((o) => (
            <Select.Option key={o} value={o}>
              {x.d(o)}
            </Select.Option>
          ))}
        </Select>
      </DsField>
    );
  if (fl.type === 'long')
    return (
      <DsField data-size="sm">
        <Label>{label}</Label>
        <Textarea rows={4} value={fl.value} onChange={(e) => onChange(e.target.value)} />
      </DsField>
    );
  return (
    <Textfield
      data-size="sm"
      label={label}
      type={fl.type === 'number' ? 'number' : fl.type === 'url' ? 'url' : 'text'}
      value={fl.value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
};

const Preview = ({ text, x }: { text: string; x: Tx }) => (
  <div className="c4-preview" aria-label={x.t('cat4.preview')}>
    {text.split(/\n{2,}/).map((p, i) => (
      <p key={i}>
        {p.split(/(\{\{\s*[\wæøå]+\s*\}\})/gi).map((part, j) =>
          /^\{\{/.test(part) ? (
            <Tag key={j} data-size="sm" data-color="info">
              {part.replace(/[{}\s]/g, '')}
            </Tag>
          ) : (
            part
          ),
        )}
      </p>
    ))}
  </div>
);

const SpecialView = ({ spec, item, x }: { spec: SectionSpec; item: CatItem; x: Tx }) => {
  const { t, d } = x;
  if (spec.special === 'sources')
    return (
      <ul className="c4-list">
        {(item.sources ?? []).map((s, i) => (
          <li key={i}>
            {t(`cat4.sourceType_${s.type}`)}
            {s.value ? (
              <>
                : <code>{s.value}</code>
              </>
            ) : null}
          </li>
        ))}
      </ul>
    );
  if (spec.special === 'docs') {
    const docs = item.docs ?? [];
    const total = Math.max(item.dataset?.documents ?? docs.length, docs.length);
    return (
      <>
        <Paragraph data-size="sm">{t('cat4.documentsCount', { count: total })}</Paragraph>
        <ul className="c4-list">
          {docs.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
        {total > docs.length ? (
          <span className="c4-muted">{t('cat4.docsMore', { count: total - docs.length })}</span>
        ) : null}
      </>
    );
  }
  if (spec.special === 'ops') {
    const off = new Set(
      (spec.fields[0]?.value ?? '')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    );
    return (
      <ul className="c4-list">
        {opsOf(item).map((o) => (
          <li key={o}>
            <code>{o}</code> {off.has(o) ? <span className="c4-muted">{t('cat4.off')}</span> : null}
          </li>
        ))}
      </ul>
    );
  }
  if (spec.special === 'text') {
    const text = spec.fields[0]?.value ?? '';
    const vars = variablesIn(text);
    return (
      <>
        <Preview text={d(text)} x={x} />
        {vars.length ? (
          <span className="c4-muted">
            {t('cat4.variables')}: {vars.join(', ')}
          </span>
        ) : null}
      </>
    );
  }
  if (spec.special === 'cases') {
    const cases = item.cases ?? [];
    return (
      <Table data-size="sm" className="c4-table">
        <Table.Head>
          <Table.Row>
            <Table.HeaderCell>{t('cat4.question')}</Table.HeaderCell>
            <Table.HeaderCell>{t('cat4.expected')}</Table.HeaderCell>
          </Table.Row>
        </Table.Head>
        <Table.Body>
          {cases.map((c, i) => (
            <Table.Row key={i}>
              <Table.Cell>{d(c.question)}</Table.Cell>
              <Table.Cell>{d(c.expected)}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
    );
  }
  return null;
};

const SpecialEdit = ({
  spec,
  draft,
  set,
  x,
  item,
}: {
  spec: SectionSpec;
  draft: Draft;
  set: (d: Draft) => void;
  x: Tx;
  item: CatItem;
}) => {
  const { t, d } = x;
  const file = useRef<HTMLInputElement>(null);
  const snap = draft.snap;
  const setSnap = (p: Partial<Snapshot>) => set({ ...draft, snap: { ...snap, ...p } });
  if (spec.special === 'sources') {
    const list = snap.sources ?? [];
    const put = (i: number, s: Source | undefined) =>
      setSnap({
        sources: s ? list.map((v, n) => (n === i ? s : v)) : list.filter((_, n) => n !== i),
      });
    return (
      <>
        {list.map((s, i) => (
          <div key={i} className="c4-row">
            <DsField data-size="sm">
              <Label>{t('cat4.sourceType')}</Label>
              <Select
                value={s.type}
                onChange={(e) => put(i, { ...s, type: e.target.value as Source['type'] })}
              >
                {sourceTypes.map((ty) => (
                  <Select.Option key={ty} value={ty}>
                    {t(`cat4.sourceType_${ty}`)}
                  </Select.Option>
                ))}
              </Select>
            </DsField>
            {s.type === 'upload' ? null : (
              <Textfield
                data-size="sm"
                label={t(`cat4.sourceValue_${s.type}`)}
                value={s.value}
                onChange={(e) => put(i, { ...s, value: e.target.value })}
              />
            )}
            <Button variant="tertiary" data-size="sm" onClick={() => put(i, undefined)}>
              {t('cat4.remove')}
            </Button>
          </div>
        ))}
        <div>
          <Button
            variant="secondary"
            data-size="sm"
            onClick={() => setSnap({ sources: [...list, { type: 'url', value: '' }] })}
          >
            {t('cat4.addSource')}
          </Button>
        </div>
      </>
    );
  }
  if (spec.special === 'docs') {
    const docs = snap.docs ?? [];
    return (
      <>
        <ul className="c4-doclist">
          {docs.map((n) => (
            <li key={n}>
              <span>{n}</span>
              <Button
                variant="tertiary"
                data-size="sm"
                data-color="danger"
                onClick={() => setSnap({ docs: docs.filter((v) => v !== n) })}
              >
                {t('cat4.delete')}
              </Button>
            </li>
          ))}
        </ul>
        <input
          ref={file}
          type="file"
          multiple
          hidden
          onChange={(e) =>
            setSnap({ docs: [...docs, ...[...(e.target.files ?? [])].map((f) => f.name)] })
          }
        />
        <div>
          <Button variant="secondary" data-size="sm" onClick={() => file.current?.click()}>
            {t('cat4.upload')}
          </Button>
        </div>
      </>
    );
  }
  if (spec.special === 'ops') {
    const fl = draft.fields[0];
    const off = new Set(
      (fl?.value ?? '')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    );
    return (
      <fieldset className="c4-radios">
        <legend className="visually-hidden">{d(spec.title)}</legend>
        {opsOf(item).map((o) => (
          <Checkbox
            key={o}
            data-size="sm"
            label={o}
            checked={!off.has(o)}
            onChange={() => {
              if (off.has(o)) off.delete(o);
              else off.add(o);
              set({
                ...draft,
                fields: draft.fields.map((v, n) =>
                  n === 0 ? { ...v, value: [...off].join(', ') } : v,
                ),
              });
            }}
          />
        ))}
      </fieldset>
    );
  }
  if (spec.special === 'text') {
    const fl = draft.fields[0];
    const text = fl?.value ?? '';
    return (
      <div className="c4-split">
        <DsField data-size="sm">
          <Label>{d(spec.title)}</Label>
          <Textarea
            rows={10}
            className="c4-mono"
            value={text}
            onChange={(e) =>
              set({
                ...draft,
                fields: draft.fields.map((v, n) => (n === 0 ? { ...v, value: e.target.value } : v)),
              })
            }
          />
        </DsField>
        <div>
          <span className="c4-label">{t('cat4.preview')}</span>
          <Preview text={text} x={x} />
        </div>
      </div>
    );
  }
  if (spec.special === 'cases') {
    const cases = snap.cases ?? [];
    const put = (i: number, c: { question: string; expected: string } | undefined) =>
      setSnap({
        cases: c ? cases.map((v, n) => (n === i ? c : v)) : cases.filter((_, n) => n !== i),
      });
    return (
      <>
        {cases.map((c, i) => (
          <div key={i} className="c4-row">
            <Textfield
              data-size="sm"
              label={`${t('cat4.question')} ${i + 1}`}
              value={c.question}
              onChange={(e) => put(i, { ...c, question: e.target.value })}
            />
            <Textfield
              data-size="sm"
              label={t('cat4.expected')}
              value={c.expected}
              onChange={(e) => put(i, { ...c, expected: e.target.value })}
            />
            <Button variant="tertiary" data-size="sm" onClick={() => put(i, undefined)}>
              {t('cat4.remove')}
            </Button>
          </div>
        ))}
        <input
          ref={file}
          type="file"
          accept=".csv,.xlsx,.json"
          hidden
          onChange={() =>
            setSnap({
              cases: [
                ...cases,
                { question: 'Hva koster en byggesøknad?', expected: 'Se gebyrregulativet.' },
                {
                  question: 'Hvor sender jeg klagen?',
                  expected: 'Til organet som fattet vedtaket.',
                },
              ],
            })
          }
        />
        <div className="c4-actions">
          <Button
            variant="secondary"
            data-size="sm"
            onClick={() => setSnap({ cases: [...cases, { question: '', expected: '' }] })}
          >
            {t('cat4.addCase')}
          </Button>
          <Button variant="tertiary" data-size="sm" onClick={() => file.current?.click()}>
            {t('cat4.importCases')}
          </Button>
        </div>
      </>
    );
  }
  return null;
};

export type SaveSection = (next: Snapshot, fields: Field[], reason: string) => Promise<void> | void;

export const protoSave =
  (item: CatItem): SaveSection =>
  (next, fields, reason) =>
    saveEdit(
      item,
      { ...next, settings: applyFields({ ...item, settings: next.settings }, fields) },
      reason,
    );

export const EditSection = ({
  spec,
  item,
  x,
  onDirty,
  onSave,
  extra,
  editor,
  startOpen = false,
}: {
  spec: SectionSpec;
  item: CatItem;
  x: Tx;
  onDirty: (id: string, dirty: boolean) => void;
  onSave?: SaveSection | undefined;
  extra?: ReactNode;
  editor?: ((close: () => void) => ReactNode) | undefined;
  startOpen?: boolean;
}) => {
  const { t, d } = x;
  const fresh = (): Draft => ({ snap: snapshotOf(item), fields: spec.fields });
  const [draft, setDraft] = useState<Draft | undefined>(() => (startOpen ? fresh() : undefined));
  const [reason, setReason] = useState('');
  const dirty =
    !!draft &&
    (JSON.stringify(draft.snap) !== JSON.stringify(snapshotOf(item)) ||
      JSON.stringify(draft.fields) !== JSON.stringify(spec.fields));
  useEffect(() => onDirty(spec.id, dirty), [dirty]);
  const plain = spec.fields.filter(
    (fl) => !fl.advanced && spec.special !== 'ops' && spec.special !== 'text',
  );
  const adv = spec.fields.filter((fl) => fl.advanced);
  const setField = (key: string, value: string) =>
    draft &&
    setDraft({
      ...draft,
      fields: draft.fields.map((fl) => (fl.key === key ? { ...fl, value } : fl)),
    });
  const close = () => {
    setDraft(undefined);
    setReason('');
  };
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const canEdit =
    !!editor || (!!onSave && (!!spec.special || spec.fields.some((fl) => !fl.readOnly)));
  const save = async () => {
    if (!draft || !onSave) return;
    setSaving(true);
    setFailed(false);
    try {
      await onSave(
        draft.snap,
        draft.fields,
        reason.trim() || t('cat4.changedSection', { section: d(spec.title) }),
      );
      close();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  const used = item.usedIn.length;
  const [showAdv, setShowAdv] = useState(false);
  const advToggle = adv.length ? (
    <Button
      variant="tertiary"
      data-size="sm"
      className="c4-adv-toggle"
      aria-expanded={showAdv}
      onClick={() => setShowAdv(!showAdv)}
    >
      {t(showAdv ? 'cat4.hideAdvanced' : 'cat4.showAdvanced')}
    </Button>
  ) : null;
  return (
    <section
      className="c4-card2 c4-editable"
      aria-labelledby={`c4-s-${spec.id}`}
      data-editing={!!draft || editing || undefined}
    >
      <div className="c4-card2-head">
        <h2 id={`c4-s-${spec.id}`}>{d(spec.title)}</h2>
        {canEdit && !draft && !editing ? (
          <Button
            variant="tertiary"
            data-size="sm"
            aria-label={t('cat4.editSection', { section: d(spec.title) })}
            onClick={() => (editor ? setEditing(true) : setDraft(fresh()))}
          >
            {t('cat4.edit')}
          </Button>
        ) : null}
        {editing ? (
          <Button variant="tertiary" data-size="sm" onClick={() => setEditing(false)}>
            {t('cat4.close')}
          </Button>
        ) : null}
      </div>
      {editor && editing ? (
        <div className="c4-col c4-edit c4-card2-body">{editor(() => setEditing(false))}</div>
      ) : draft ? (
        <div className="c4-col c4-edit c4-card2-body">
          <SpecialEdit spec={spec} draft={draft} set={setDraft} x={x} item={item} />
          <Facts fields={draft.fields.filter((fl) => !fl.advanced && fl.readOnly)} x={x} />
          {draft.fields
            .filter(
              (fl) =>
                !fl.advanced && !fl.readOnly && spec.special !== 'ops' && spec.special !== 'text',
            )
            .map((fl) => (
              <FieldInput key={fl.key} fl={fl} x={x} onChange={(v) => setField(fl.key, v)} />
            ))}
          {advToggle}
          {showAdv ? (
            <div className="c4-col">
              <Facts fields={draft.fields.filter((fl) => fl.advanced && fl.readOnly)} x={x} />
              {draft.fields
                .filter((fl) => fl.advanced && !fl.readOnly)
                .map((fl) => (
                  <FieldInput key={fl.key} fl={fl} x={x} onChange={(v) => setField(fl.key, v)} />
                ))}
            </div>
          ) : null}
          <div className="c4-reach">
            {used ? <span>{t('cat4.reach', { count: used })}</span> : null}
            {spec.risky ? (
              <Link href={`#/playground?item=${encodeURIComponent(item.key)}`}>
                {t('cat4.tryFirst')}
              </Link>
            ) : null}
          </div>
          {failed ? (
            <Alert data-color="danger" data-size="sm">
              {t('cat4.actionFailed')}
            </Alert>
          ) : null}
          <Textfield
            data-size="sm"
            label={t('cat4.editReason')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="c4-actions">
            <Button data-size="sm" disabled={!dirty || saving} onClick={() => void save()}>
              {t('cat4.saveVersion')}
            </Button>
            <Button variant="tertiary" data-size="sm" onClick={close}>
              {t('cat4.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="c4-card2-body">
          <SpecialView spec={spec} item={item} x={x} />
          <Facts fields={plain} x={x} />
          {advToggle}
          {showAdv ? <Facts fields={adv} x={x} /> : null}
          {extra}
        </div>
      )}
    </section>
  );
};
