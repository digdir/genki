import {
  Alert,
  Button,
  Checkbox,
  Details,
  Dialog,
  Field,
  Fieldset,
  Heading,
  Label,
  Radio,
  Select,
  Switch,
  Textarea,
  Textfield,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import { PlusIcon, TrashIcon } from '@navikt/aksel-icons';
import { useState } from 'react';
import { Icon } from '../../components/Icon';
import {
  authRefs,
  fieldTypes,
  roleModels,
  roles,
  saveStepDef,
  stepGroups,
  techniqueById,
  useTechniqueState,
  type FieldDef,
  type FieldType,
  type StepDef,
  type StepGroup,
  type Technique,
} from '../../mock/techniques';
import { useTx, type Tx } from './text';

type Kind = 'model' | 'code' | 'external' | 'composite';
const kinds: Kind[] = ['model', 'code', 'external', 'composite'];

const languagesByTier: Record<number, string[]> = {
  0: ['expression'],
  1: ['template'],
  2: ['rust', 'assemblyscript'],
  3: ['python', 'node'],
  4: ['http'],
};

const sampleCode: Record<string, string> = {
  expression: 'sum(fields.belop) > 50000 ? "leder" : "saksbehandler"',
  template: 'Hei {{ part.navn }}, vi har mottatt søknaden din {{ mottatt | dato }}.',
  rust: 'pub fn run(input: Input) -> Output {\n    // ...\n}\n',
  assemblyscript: 'export function run(input: Input): Output {\n  // ...\n}\n',
  python: 'def run(rows):\n    return [r for r in rows if r["belop"] > 0]\n',
  node: 'export const run = (rows) => rows.filter((r) => r.belop > 0);\n',
  http: '',
};

const defaultGroup: Record<Kind, StepGroup> = {
  model: 'understand',
  code: 'code',
  external: 'external',
  composite: 'composite',
};

const FieldsEditor = ({
  legend,
  fields,
  onChange,
  x,
}: {
  legend: string;
  fields: FieldDef[];
  onChange: (f: FieldDef[]) => void;
  x: Tx;
}) => {
  const { t } = x;
  return (
    <Fieldset data-size="sm" className="tq-fields">
      <Fieldset.Legend>{legend}</Fieldset.Legend>
      {fields.map((f, i) => (
        <div key={i} className="tq-field-row">
          <Textfield
            data-size="sm"
            label={t('tech.fFieldName')}
            value={f.name}
            onChange={(e) =>
              onChange(fields.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)))
            }
          />
          <Field data-size="sm">
            <Label>{t('tech.fFieldType')}</Label>
            <Select
              value={f.type}
              onChange={(e) =>
                onChange(
                  fields.map((y, j) => (j === i ? { ...y, type: e.target.value as FieldType } : y)),
                )
              }
            >
              {fieldTypes.map((ft) => (
                <Select.Option key={ft} value={ft}>
                  {t(`tech.type_${ft}`)}
                </Select.Option>
              ))}
            </Select>
          </Field>
          <Button
            variant="tertiary"
            data-size="sm"
            icon
            aria-label={t('tech.removeField', { name: f.name || String(i + 1) })}
            onClick={() => onChange(fields.filter((_, j) => j !== i))}
          >
            <Icon icon={TrashIcon} size={16} />
          </Button>
        </div>
      ))}
      <Button
        variant="tertiary"
        data-size="sm"
        onClick={() => onChange([...fields, { name: '', type: 'text' }])}
      >
        <Icon icon={PlusIcon} size={16} /> {t('tech.addField')}
      </Button>
    </Fieldset>
  );
};

const schemaOf = (fields: FieldDef[]) =>
  JSON.stringify(
    {
      type: 'object',
      required: fields.map((f) => f.name).filter(Boolean),
      properties: Object.fromEntries(
        fields
          .filter((f) => f.name)
          .map((f) => [
            f.name,
            f.type === 'list'
              ? { type: 'array', items: { type: 'string' } }
              : f.type === 'evidence'
                ? { $ref: 'genki:Evidence@1' }
                : f.type === 'date'
                  ? { type: 'string', format: 'date' }
                  : { type: f.type === 'text' ? 'string' : f.type },
          ]),
      ),
    },
    null,
    2,
  );

const fakeByName: Record<string, [string, string]> = {
  class: ['tilskudd', 'grants'],
  reason: [
    'Brevet ber om tilskudd til fritidsklubb, avsnitt 1.',
    'The letter asks for a grant for a youth club, paragraph 1.',
  ],
  deadline: ['2027-01-15', '2027-01-15'],
};

const fakeValue = (f: FieldDef, en: boolean) =>
  fakeByName[f.name]
    ? fakeByName[f.name]?.[en ? 1 : 0]
    : f.type === 'number'
      ? 48000
      : f.type === 'boolean'
        ? true
        : f.type === 'date'
          ? '2026-12-04'
          : f.type === 'list'
            ? en
              ? ['Section for grants']
              : ['Seksjon for tilskudd']
            : f.type === 'evidence'
              ? { source: 'soknad-2026-0412.pdf', page: 2 }
              : en
                ? 'Grant for after-school activity'
                : 'Tilskudd til fritidsaktivitet';

export const StepDialog = ({
  from,
  editing,
  onClose,
  onSaved,
}: {
  from?: Technique | undefined;
  editing?: StepDef | undefined;
  onClose: () => void;
  onSaved: (d: StepDef) => void;
}) => {
  const x = useTx();
  const { t, d } = x;
  const store = useTechniqueState();
  const startKind: Kind | undefined =
    editing && editing.kind !== 'platform' ? editing.kind : undefined;
  const [kind, setKind] = useState<Kind | undefined>(startKind);
  const [name, setName] = useState(editing?.name ?? '');
  const [line, setLine] = useState(editing?.line ?? '');
  const [group, setGroup] = useState<StepGroup | undefined>(editing?.group);
  const [inputs, setInputs] = useState<FieldDef[]>(
    editing?.inputs ?? [{ name: 'document', type: 'text' }],
  );
  const [outputsF, setOutputs] = useState<FieldDef[]>(
    editing?.outputs ?? [
      { name: 'class', type: 'text' },
      { name: 'reason', type: 'text' },
    ],
  );
  const [role, setRole] = useState(editing?.model?.role ?? editing?.role ?? 'router');
  const [prompt, setPrompt] = useState(
    editing?.model?.prompt ??
      (x.en
        ? 'Read the letter and choose the case area from the list.\n\nLetter:\n{{steps.read.text}}\n\nAnswer with the class and one sentence of reasoning.'
        : 'Les brevet og velg saksområde fra listen.\n\nBrev:\n{{steps.read.text}}\n\nSvar med klassen og én setning begrunnelse.'),
  );
  const [temperature, setTemperature] = useState(String(editing?.model?.temperature ?? 0));
  const [maxTokens, setMaxTokens] = useState(String(editing?.model?.maxTokens ?? 800));
  const [sample, setSample] = useState(
    x.en
      ? 'We apply for NOK 48,000 in grants for the after-school club in Lillevik.'
      : 'Vi søker om 48 000 kr i tilskudd til fritidsklubben på Lillevik.',
  );
  const [tryState, setTryState] = useState<'running' | 'done'>();
  const [tier, setTier] = useState(editing?.code?.tier ?? 0);
  const [language, setLanguage] = useState(editing?.code?.language ?? 'expression');
  const [source, setSource] = useState(editing?.code?.source ?? sampleCode.expression ?? '');
  const [timeoutS, setTimeoutS] = useState(String(editing?.code?.timeoutS ?? 5));
  const [memory, setMemory] = useState(String(editing?.code?.memoryMiB ?? 64));
  const [network, setNetwork] = useState(editing?.code?.network ?? false);
  const [hosts, setHosts] = useState(editing?.code?.hosts ?? '');
  const [approver, setApprover] = useState(editing?.code?.approver ?? 'owner');
  const [protocol, setProtocol] = useState<'http' | 'mcp'>(editing?.external?.protocol ?? 'http');
  const [endpoint, setEndpoint] = useState(
    editing?.external?.endpoint ?? 'https://arkiv.testetaten.example.no/api/genki/v1/',
  );
  const [tool, setTool] = useState(editing?.external?.tool ?? '');
  const [authRef, setAuthRef] = useState(editing?.external?.authRef ?? authRefs[0] ?? '');
  const [extTimeout, setExtTimeout] = useState(String(editing?.external?.timeoutS ?? 10));
  const sources = store.techniques.filter((tq) => tq.steps.length > 2);
  const [fromId, setFromId] = useState(
    editing?.composite?.from ?? from?.id ?? sources[0]?.id ?? '',
  );
  const fromT = techniqueById(store, fromId);
  const [picked, setPicked] = useState<string[]>(editing?.composite?.steps ?? []);
  const [slots, setSlots] = useState<string[]>(editing?.composite?.slots ?? []);
  const [saved, setSaved] = useState<StepDef>();

  const earlier = (from?.steps ?? []).filter((s) => !s.locked && !s.control).slice(0, 6);
  const variables = [
    '{{input.question}}',
    '{{input.document}}',
    ...earlier.map((s) => `{{steps.${s.id}.output}}`),
  ];

  const pickKind = (k: Kind) => {
    setKind(k);
    if (!group) setGroup(defaultGroup[k]);
    if (k === 'composite' && !name && fromT) setName('');
  };

  const setTierAndLanguage = (n: number) => {
    setTier(n);
    const lang = languagesByTier[n]?.[0] ?? 'expression';
    setLanguage(lang);
    setSource(sampleCode[lang] ?? '');
    if (n >= 3) setTimeoutS('30');
    if (n >= 3) setMemory('512');
  };

  const canSave = !!kind && name.trim().length > 0 && (kind !== 'composite' || picked.length > 0);

  const save = () => {
    if (!kind) return;
    const base = {
      ...(editing ? { id: editing.id } : {}),
      name: name.trim(),
      line: line.trim() || name.trim(),
      group: group ?? defaultGroup[kind],
      kind,
      uses: editing?.uses ?? '',
      inputs: inputs.filter((f) => f.name),
      outputs: outputsF.filter((f) => f.name),
    };
    const reason = editing ? t('tech.changedStep') : t('tech.firstVersion');
    const made =
      kind === 'model'
        ? saveStepDef(
            {
              ...base,
              role,
              model: {
                role,
                prompt,
                temperature: Number(temperature) || 0,
                maxTokens: Number(maxTokens) || 800,
              },
              effect: { t: 1.1, kr: 0.03 },
              run: { s: 1.1, kr: 0.03, note: x.en ? '1 call' : '1 kall' },
            },
            reason,
          )
        : kind === 'code'
          ? saveStepDef(
              {
                ...base,
                tier,
                tierNote: t(`tech.tier${tier}` as 'tech.tier0'),
                ...(tier === 4
                  ? {
                      warn: x.en
                        ? 'Outside genki: use is self-reported.'
                        : 'Utenfor genki: bruken er selvrapportert.',
                    }
                  : {}),
                code: {
                  tier,
                  language,
                  source,
                  timeoutS: Number(timeoutS) || 5,
                  memoryMiB: Number(memory) || 64,
                  network,
                  hosts,
                  approver,
                },
                effect: { t: tier >= 3 ? 2 : 0.1, kr: tier === 3 ? 0.32 : 0 },
                run: {
                  s: tier >= 3 ? 2 : 0.1,
                  kr: tier === 3 ? 0.32 : 0,
                  note: x.en ? 'ran' : 'kjørt',
                },
              },
              reason,
            )
          : kind === 'external'
            ? saveStepDef(
                {
                  ...base,
                  external: {
                    protocol,
                    endpoint,
                    tool,
                    authRef,
                    timeoutS: Number(extTimeout) || 10,
                  },
                  effect: { t: 0.8 },
                  run: { s: 0.8, kr: 0, note: x.en ? '200 OK' : '200 OK' },
                },
                reason,
              )
            : saveStepDef(
                {
                  ...base,
                  composite: { from: fromId, steps: picked, slots },
                  effect: { t: 3, kr: 0.1 },
                  run: {
                    s: 3,
                    kr: 0.1,
                    note: x.en ? `${picked.length} steps` : `${picked.length} steg`,
                  },
                },
                reason,
              );
    setSaved(made);
    onSaved(made);
  };

  const modelForm = () => {
    const [model, where] = roleModels[role]?.('standard') ?? ['', 'eu'];
    return (
      <>
        <Fieldset data-size="sm">
          <Fieldset.Legend>{t('tech.fRole')}</Fieldset.Legend>
          {roles.map((r) => {
            const [m, res] = roleModels[r]?.('standard') ?? ['', 'eu'];
            return (
              <Radio
                key={r}
                name="tq-role"
                value={r}
                data-size="sm"
                label={t(`tech.role_${r}` as 'tech.role_agent')}
                description={`${m}, ${t(`tech.residency_${res}`)}`}
                checked={role === r}
                onChange={() => setRole(r)}
              />
            );
          })}
        </Fieldset>
        <Field data-size="sm">
          <Label>{t('tech.fPrompt')}</Label>
          <Textarea
            aria-describedby="tq-prompt-hint"
            rows={6}
            className="tq-code"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </Field>
        <div className="tq-vars">
          <span className="tq-label" id="tq-prompt-hint">
            {t('tech.fVariables')}
          </span>
          {variables.map((v) => (
            <Button
              key={v}
              variant="tertiary"
              data-size="sm"
              aria-label={t('tech.insertVariable', { name: v })}
              onClick={() => setPrompt(`${prompt}${prompt.endsWith('\n') ? '' : ' '}${v}`)}
            >
              <code>{v}</code>
            </Button>
          ))}
        </div>
        <div className="tq-io-grid">
          <FieldsEditor legend={t('tech.fInputs')} fields={inputs} onChange={setInputs} x={x} />
          <FieldsEditor legend={t('tech.fOutputs')} fields={outputsF} onChange={setOutputs} x={x} />
        </div>
        <Details data-size="sm">
          <Details.Summary>{t('tech.moreSettings')}</Details.Summary>
          <Details.Content>
            <div className="tq-io-grid">
              <Textfield
                data-size="sm"
                type="number"
                label={t('tech.temperature')}
                value={temperature}
                step="0.1"
                min={0}
                max={1}
                onChange={(e) => setTemperature(e.target.value)}
              />
              <Textfield
                data-size="sm"
                type="number"
                label={t('tech.maxTokens')}
                value={maxTokens}
                onChange={(e) => setMaxTokens(e.target.value)}
              />
            </div>
            <span className="tq-label">{t('tech.jsonSchema')}</span>
            <pre className="tq-yaml">{schemaOf(outputsF)}</pre>
          </Details.Content>
        </Details>
        <div className="tq-try-step">
          <Textarea
            data-size="sm"
            aria-label={t('tech.sampleInput')}
            rows={2}
            value={sample}
            onChange={(e) => {
              setSample(e.target.value);
              setTryState(undefined);
            }}
          />
          <Button
            variant="secondary"
            data-size="sm"
            onClick={() => {
              setTryState('running');
              window.setTimeout(() => setTryState('done'), 900);
            }}
          >
            {t('tech.tryStep')}
          </Button>
          {tryState === 'running' ? (
            <div className="tq-progress" role="status">
              <span />
            </div>
          ) : null}
          {tryState === 'done' ? (
            <div role="status">
              <span className="tq-label">{t('tech.tryResult')}</span>
              <pre className="tq-yaml">
                {JSON.stringify(
                  Object.fromEntries(
                    outputsF.filter((f) => f.name).map((f) => [f.name, fakeValue(f, x.en)]),
                  ),
                  null,
                  2,
                )}
              </pre>
              <span className="tq-muted">
                {t('tech.tryMeta', {
                  time: x.sec(1.1),
                  kr: x.nok(0.03),
                  model: `${model}, ${t(`tech.residency_${where}`)}`,
                })}
              </span>
            </div>
          ) : null}
        </div>
      </>
    );
  };

  const codeForm = () => (
    <>
      <Fieldset data-size="sm">
        <Fieldset.Legend>{t('tech.tier')}</Fieldset.Legend>
        {[0, 1, 2, 3].map((n) => (
          <Radio
            key={n}
            name="tq-tier"
            value={String(n)}
            data-size="sm"
            label={t(`tech.tier${n}` as 'tech.tier0')}
            description={t(`tech.tier${n}Line` as 'tech.tier0Line')}
            checked={tier === n}
            onChange={() => setTierAndLanguage(n)}
          />
        ))}
      </Fieldset>
      {tier === 4 ? (
        <Textfield
          data-size="sm"
          label={t('tech.endpoint')}
          value={endpoint}
          onChange={(e) => setEndpoint(e.target.value)}
        />
      ) : (
        <>
          {(languagesByTier[tier]?.length ?? 0) > 1 ? (
            <Field data-size="sm">
              <Label>{t('tech.language')}</Label>
              <Select
                value={language}
                onChange={(e) => {
                  setLanguage(e.target.value);
                  setSource(sampleCode[e.target.value] ?? '');
                }}
              >
                {(languagesByTier[tier] ?? []).map((l) => (
                  <Select.Option key={l} value={l}>
                    {l}
                  </Select.Option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Textarea
            data-size="sm"
            aria-label={t('tech.code')}
            rows={tier >= 2 ? 6 : 2}
            className="tq-code"
            spellCheck={false}
            value={source}
            onChange={(e) => setSource(e.target.value)}
          />
        </>
      )}
      <div className="tq-io-grid">
        <FieldsEditor legend={t('tech.fInputs')} fields={inputs} onChange={setInputs} x={x} />
        <FieldsEditor legend={t('tech.fOutputs')} fields={outputsF} onChange={setOutputs} x={x} />
      </div>
      {tier >= 2 ? (
        <Fieldset data-size="sm">
          <Fieldset.Legend>{t('tech.limits')}</Fieldset.Legend>
          <div className="tq-io-grid">
            <Textfield
              data-size="sm"
              type="number"
              label={t('tech.timeout')}
              value={timeoutS}
              onChange={(e) => setTimeoutS(e.target.value)}
            />
            <Textfield
              data-size="sm"
              type="number"
              label={t('tech.memory')}
              value={memory}
              onChange={(e) => setMemory(e.target.value)}
            />
          </div>
          {tier >= 3 ? (
            <Switch
              data-size="sm"
              label={t('tech.network')}
              checked={network}
              onChange={() => setNetwork(!network)}
            />
          ) : null}
          {network && tier >= 3 ? (
            <Textarea
              data-size="sm"
              aria-label={t('tech.hosts')}
              placeholder="api.testetaten.example.no"
              rows={2}
              value={hosts}
              onChange={(e) => setHosts(e.target.value)}
            />
          ) : null}
        </Fieldset>
      ) : null}
      {tier >= 2 ? (
        <Field data-size="sm">
          <Label>{t('tech.approver')}</Label>
          <Select value={approver} onChange={(e) => setApprover(e.target.value)}>
            {['owner', 'security', 'digdir'].map((a) => (
              <Select.Option key={a} value={a}>
                {t(`tech.approver_${a}` as 'tech.approver_owner')}
              </Select.Option>
            ))}
          </Select>
        </Field>
      ) : null}
    </>
  );

  const externalForm = () => (
    <>
      <div className="tq-presets">
        <span className="tq-label">{t('tech.protocol')}</span>
        <ToggleGroup
          data-size="sm"
          value={protocol}
          onChange={(v) => setProtocol(v as 'http' | 'mcp')}
          aria-label={t('tech.protocol')}
        >
          <ToggleGroup.Item value="http">HTTP</ToggleGroup.Item>
          <ToggleGroup.Item value="mcp">MCP</ToggleGroup.Item>
        </ToggleGroup>
      </div>
      <Textfield
        data-size="sm"
        label={t('tech.endpoint')}
        value={endpoint}
        onChange={(e) => setEndpoint(e.target.value)}
      />
      {protocol === 'mcp' ? (
        <Textfield
          data-size="sm"
          label={t('tech.mcpTool')}
          value={tool}
          onChange={(e) => setTool(e.target.value)}
        />
      ) : null}
      <Field data-size="sm">
        <Label>{t('tech.authRef')}</Label>
        <Select
          value={authRef}
          onChange={(e) => setAuthRef(e.target.value)}
          aria-describedby="tq-auth-hint"
        >
          {authRefs.map((a) => (
            <Select.Option key={a} value={a}>
              {a}
            </Select.Option>
          ))}
        </Select>
        <span id="tq-auth-hint" className="tq-muted">
          {t('tech.authHint')}
        </span>
      </Field>
      <div className="tq-io-grid">
        <FieldsEditor legend={t('tech.fInputs')} fields={inputs} onChange={setInputs} x={x} />
        <FieldsEditor legend={t('tech.fOutputs')} fields={outputsF} onChange={setOutputs} x={x} />
      </div>
      <Textfield
        data-size="sm"
        type="number"
        label={t('tech.timeout')}
        value={extTimeout}
        onChange={(e) => setExtTimeout(e.target.value)}
      />
    </>
  );

  const compositeForm = () => (
    <>
      <Field data-size="sm">
        <Label>{t('tech.fromTechnique')}</Label>
        <Select
          value={fromId}
          onChange={(e) => {
            setFromId(e.target.value);
            setPicked([]);
            setSlots([]);
          }}
        >
          {sources.map((tq) => (
            <Select.Option key={tq.id} value={tq.id}>
              {d(tq.name)}
            </Select.Option>
          ))}
        </Select>
      </Field>
      <Fieldset data-size="sm">
        <Fieldset.Legend>{t('tech.pickSteps')}</Fieldset.Legend>
        <Fieldset.Description>{t('tech.slotsHint')}</Fieldset.Description>
        {(fromT?.steps ?? [])
          .filter((s) => !s.locked)
          .map((s) => (
            <div key={s.uid} className="tq-pick-row">
              <Checkbox
                data-size="sm"
                label={d(s.name)}
                checked={picked.includes(s.id)}
                onChange={() =>
                  setPicked(
                    picked.includes(s.id) ? picked.filter((y) => y !== s.id) : [...picked, s.id],
                  )
                }
              />
              {picked.includes(s.id) ? (
                <Switch
                  data-size="sm"
                  label={t('tech.makeSlot', { name: d(s.name) })}
                  checked={slots.includes(s.id)}
                  onChange={() =>
                    setSlots(
                      slots.includes(s.id) ? slots.filter((y) => y !== s.id) : [...slots, s.id],
                    )
                  }
                />
              ) : null}
            </div>
          ))}
      </Fieldset>
    </>
  );

  return (
    <Dialog
      open
      modal
      closeButton={t('tech.close')}
      onClose={onClose}
      className="tq-step-dialog"
      aria-labelledby="tq-step-h"
    >
      <div className="stack-sm">
        <Heading level={2} data-size="xs" id="tq-step-h">
          {editing ? t('tech.editStepTitle', { name: d(editing.name) }) : t('tech.newStepTitle')}
        </Heading>
        {editing ? null : (
          <fieldset className="tq-kinds">
            <legend className="tq-label">{t('tech.chooseKind')}</legend>
            {kinds.map((k) => (
              <label key={k} className="tq-kind" data-picked={kind === k || undefined}>
                <input
                  type="radio"
                  name="tq-kind"
                  className="visually-hidden"
                  checked={kind === k}
                  onChange={() => pickKind(k)}
                />
                <strong>{t(`tech.stepKind_${k}`)}</strong>
                <span>{t(`tech.kindLine_${k}`)}</span>
              </label>
            ))}
          </fieldset>
        )}
        {kind ? (
          <>
            <div className="tq-io-grid">
              <Textfield
                data-size="sm"
                label={t('tech.name')}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Field data-size="sm">
                <Label>{t('tech.fGroup')}</Label>
                <Select
                  value={group ?? defaultGroup[kind]}
                  onChange={(e) => setGroup(e.target.value as StepGroup)}
                >
                  {stepGroups.map((g) => (
                    <Select.Option key={g} value={g}>
                      {t(`tech.group_${g}`)}
                    </Select.Option>
                  ))}
                </Select>
              </Field>
            </div>
            <Textfield
              data-size="sm"
              label={t('tech.fLine')}
              value={line}
              onChange={(e) => setLine(e.target.value)}
            />
            {kind === 'model'
              ? modelForm()
              : kind === 'code'
                ? codeForm()
                : kind === 'external'
                  ? externalForm()
                  : compositeForm()}
          </>
        ) : null}
        {saved ? (
          <Alert data-color="success" data-size="sm">
            {t('tech.stepSaved')}
          </Alert>
        ) : null}
        <div className="tq-actions">
          <Button data-size="sm" disabled={!canSave} onClick={save}>
            {t('tech.saveStep')}
          </Button>
          <Button variant="tertiary" data-size="sm" onClick={onClose}>
            {t('tech.cancel')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
};
