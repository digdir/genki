import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  Field,
  Fieldset,
  Heading,
  Label,
  Radio,
  Select,
  Tag,
  Textfield,
} from '@digdir/designsystemet-react';
import { useState } from 'react';
import { createItem, type Setting } from '../../mock/catalogue-v4';
import { apiOps, connectors, fakeResult, mcpTools } from '../../mock/catalogue-v4-fakes';
import { authRefs, saveStepDef } from '../../mock/techniques';
import { useTx } from '../techniques/text';
import { itemHref } from './items';

type How = 'list' | 'mcp' | 'api';
type Who = 'all' | 'selected' | 'owners';

export const AddToolDialog = ({ onClose }: { onClose: () => void }) => {
  const x = useTx();
  const { t, d } = x;
  const [step, setStep] = useState(1);
  const [how, setHow] = useState<How>('list');
  const [connector, setConnector] = useState(connectors[1]?.id ?? '');
  const [mcpUrl, setMcpUrl] = useState('https://saksystem.testetaten.example.no/mcp');
  const [auth, setAuth] = useState(authRefs[0] ?? '');
  const [fetched, setFetched] = useState(false);
  const [apiUrl, setApiUrl] = useState('https://api.testetaten.example.no/openapi.json');
  const [picked, setPicked] = useState<string[]>([]);
  const [testOp, setTestOp] = useState('');
  const [result, setResult] = useState<string>();
  const [name, setName] = useState('');
  const [line, setLine] = useState('');
  const [who, setWho] = useState<Who>('all');

  const chosen = how === 'list' ? connectors.find((c) => c.id === connector) : undefined;
  const ops = how === 'list' ? (chosen?.ops ?? []) : picked;
  const canNext =
    step === 1 ||
    (step === 2 && (how === 'list' ? !!chosen : picked.length > 0)) ||
    (step === 3 && !!result) ||
    step === 4;
  const toggle = (v: string) =>
    setPicked(picked.includes(v) ? picked.filter((p) => p !== v) : [...picked, v]);

  const next = () => {
    if (step === 2) {
      setTestOp(ops[0] ?? '');
      setResult(undefined);
      if (!name) {
        setName(
          how === 'list'
            ? d(chosen?.name)
            : how === 'mcp'
              ? x.t('cat4.toolNameMcp')
              : x.t('cat4.toolNameApi'),
        );
        setLine(how === 'list' ? d(chosen?.gives) : '');
      }
    }
    setStep(step + 1);
  };

  const save = () => {
    const settings: Setting[] = [
      { key: 'how', label: 'Koblet til som', value: t(`cat4.how_${how}`) },
      ...(how === 'list' && chosen
        ? [
            { key: 'from', label: 'Fra', value: chosen.from },
            { key: 'gives', label: 'Gir', value: chosen.gives },
          ]
        : []),
      ...(how !== 'list'
        ? [{ key: 'auth', label: 'Innlogging', value: auth, options: authRefs }]
        : []),
      {
        key: 'who',
        label: 'Hvem kan bruke det',
        value: t(`cat4.who_${who}`),
      },
      {
        key: 'ops',
        label: 'Operasjoner',
        value: ops.join(', '),
        advanced: true,
      },
      ...(how === 'mcp' ? [{ key: 'endpoint', label: 'MCP', value: mcpUrl, advanced: true }] : []),
      ...(how === 'api'
        ? [{ key: 'endpoint', label: 'OpenAPI', value: apiUrl, advanced: true }]
        : []),
    ];
    const gated = how === 'list' && !!chosen?.approver;
    const made = createItem(
      {
        kind: 'tool',
        name: name.trim() || d(chosen?.name) || t('cat4.draftName_tool'),
        line: line.trim() || d(chosen?.gives) || '',
        ownerName: '',
        settings,
        ...(gated ? { status: 'needsApproval' as const, gated: true } : {}),
      },
      'tool',
      t('cat4.draftReason'),
    );
    const toolName = name.trim() || d(chosen?.name);
    for (const op of ops)
      saveStepDef(
        {
          name: `${toolName}: ${op}`,
          line: line.trim() || d(chosen?.gives) || '',
          group: 'external',
          kind: 'external',
          uses: `org/${made.id}@1`,
          effect: { t: 0.4 },
          run: { s: 0.4, kr: 0, note: t('cat4.testOk') },
          inputs: [{ name: 'query', type: 'text' }],
          outputs: [{ name: 'result', type: 'object' }],
          external: {
            protocol: how === 'mcp' ? 'mcp' : 'http',
            endpoint:
              how === 'mcp' ? mcpUrl : how === 'api' ? apiUrl : `digdir:${chosen?.id ?? ''}`,
            tool: op,
            authRef: how === 'list' ? `digdir:${chosen?.id ?? ''}` : auth,
            timeoutS: 10,
          },
        },
        t('cat4.draftReason'),
      );
    onClose();
    window.location.hash = itemHref(made);
  };

  return (
    <Dialog
      open
      modal
      closeButton={t('cat4.close')}
      onClose={onClose}
      className="c4-wizard"
      aria-labelledby="c4-tool-h"
    >
      <div className="stack-sm">
        <Heading level={2} data-size="xs" id="c4-tool-h">
          {t('cat4.addTool')}
        </Heading>
        <span className="c4-muted">{t('cat4.stepOf', { step, total: 4 })}</span>

        {step === 1 ? (
          <fieldset className="tq-kinds">
            <legend className="visually-hidden">{t('cat4.howTitle')}</legend>
            {(['list', 'mcp', 'api'] as How[]).map((h) => (
              <label key={h} className="tq-kind" data-picked={how === h || undefined}>
                <input
                  type="radio"
                  name="c4-how"
                  className="visually-hidden"
                  checked={how === h}
                  onChange={() => {
                    setHow(h);
                    setPicked([]);
                    setFetched(false);
                  }}
                />
                <strong>{t(`cat4.how_${h}`)}</strong>
                <span>{t(`cat4.howLine_${h}`)}</span>
              </label>
            ))}
          </fieldset>
        ) : null}

        {step === 2 && how === 'list' ? (
          <fieldset className="c4-connectors">
            <legend className="visually-hidden">{t('cat4.how_list')}</legend>
            {connectors.map((c) => (
              <label
                key={c.id}
                className="c4-connector"
                data-picked={connector === c.id || undefined}
              >
                <input
                  type="radio"
                  name="c4-connector"
                  className="visually-hidden"
                  checked={connector === c.id}
                  onChange={() => setConnector(c.id)}
                />
                <span className="c4-connector-head">
                  <strong>{d(c.name)}</strong>
                  <span className="c4-muted">{d(c.from)}</span>
                </span>
                <span>{d(c.gives)}</span>
                {c.approver ? (
                  <Tag data-size="sm" data-color="neutral">
                    {t('cat4.approvedBy', { who: d(c.approver) })}
                  </Tag>
                ) : (
                  <Tag data-size="sm" data-color="success">
                    {t('cat4.openData')}
                  </Tag>
                )}
              </label>
            ))}
          </fieldset>
        ) : null}

        {step === 2 && how === 'mcp' ? (
          <>
            <Textfield
              data-size="sm"
              label={t('cat4.mcpAddress')}
              value={mcpUrl}
              onChange={(e) => setMcpUrl(e.target.value)}
            />
            <Field data-size="sm">
              <Label>{t('cat4.signIn')}</Label>
              <Select
                value={auth}
                onChange={(e) => setAuth(e.target.value)}
                aria-describedby="c4-auth-hint"
              >
                {authRefs.map((a) => (
                  <Select.Option key={a} value={a}>
                    {a}
                  </Select.Option>
                ))}
              </Select>
              <span id="c4-auth-hint" className="c4-muted">
                {t('cat4.signInHint')}
              </span>
            </Field>
            <Button variant="secondary" data-size="sm" onClick={() => setFetched(true)}>
              {t('cat4.fetchTools')}
            </Button>
            {fetched ? (
              <Fieldset data-size="sm">
                <Fieldset.Legend>{t('cat4.pickTools')}</Fieldset.Legend>
                {mcpTools.map((m) => (
                  <Checkbox
                    key={m}
                    data-size="sm"
                    label={m}
                    checked={picked.includes(m)}
                    onChange={() => toggle(m)}
                  />
                ))}
              </Fieldset>
            ) : null}
          </>
        ) : null}

        {step === 2 && how === 'api' ? (
          <>
            <Textfield
              data-size="sm"
              label={t('cat4.openApiUrl')}
              value={apiUrl}
              onChange={(e) => setApiUrl(e.target.value)}
            />
            <Field data-size="sm">
              <Label>{t('cat4.signIn')}</Label>
              <Select value={auth} onChange={(e) => setAuth(e.target.value)}>
                {authRefs.map((a) => (
                  <Select.Option key={a} value={a}>
                    {a}
                  </Select.Option>
                ))}
              </Select>
              <span className="c4-muted">{t('cat4.signInHint')}</span>
            </Field>
            <Button variant="secondary" data-size="sm" onClick={() => setFetched(true)}>
              {t('cat4.readSpec')}
            </Button>
            {fetched ? (
              <Fieldset data-size="sm">
                <Fieldset.Legend>{t('cat4.pickOps')}</Fieldset.Legend>
                {apiOps.map((m) => (
                  <Checkbox
                    key={m}
                    data-size="sm"
                    label={m}
                    checked={picked.includes(m)}
                    onChange={() => toggle(m)}
                  />
                ))}
              </Fieldset>
            ) : null}
          </>
        ) : null}

        {step === 3 ? (
          <>
            <Field data-size="sm">
              <Label>{t('cat4.testOp')}</Label>
              <Select
                value={testOp}
                onChange={(e) => {
                  setTestOp(e.target.value);
                  setResult(undefined);
                }}
              >
                {ops.map((o) => (
                  <Select.Option key={o} value={o}>
                    {o}
                  </Select.Option>
                ))}
              </Select>
            </Field>
            <Button
              variant="secondary"
              data-size="sm"
              onClick={() => setResult(JSON.stringify(fakeResult(testOp), null, 2))}
            >
              {t('cat4.testCall')}
            </Button>
            {result ? (
              <div role="status" className="stack-sm">
                <Tag data-size="sm" data-color="success">
                  {t('cat4.testOk')}
                </Tag>
                <pre className="tq-yaml c4-result">{result}</pre>
              </div>
            ) : null}
          </>
        ) : null}

        {step === 4 ? (
          <>
            <Textfield
              data-size="sm"
              label={t('cat4.name')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Textfield
              data-size="sm"
              label={t('cat4.line')}
              value={line}
              onChange={(e) => setLine(e.target.value)}
            />
            <Fieldset data-size="sm">
              <Fieldset.Legend>{t('cat4.whoTitle')}</Fieldset.Legend>
              {(['all', 'selected', 'owners'] as Who[]).map((w) => (
                <Radio
                  key={w}
                  name="c4-who"
                  value={w}
                  data-size="sm"
                  label={t(`cat4.who_${w}`)}
                  checked={who === w}
                  onChange={() => setWho(w)}
                />
              ))}
            </Fieldset>
            {how === 'list' && chosen?.approver ? (
              <Alert data-color="info" data-size="sm">
                {t('cat4.needsApprovalNote', { who: d(chosen.approver) })}
              </Alert>
            ) : null}
          </>
        ) : null}

        <div className="c4-actions">
          {step > 1 ? (
            <Button variant="tertiary" data-size="sm" onClick={() => setStep(step - 1)}>
              {t('cat4.back')}
            </Button>
          ) : null}
          {step < 4 ? (
            <Button data-size="sm" disabled={!canNext} onClick={next}>
              {t('cat4.next')}
            </Button>
          ) : (
            <Button data-size="sm" onClick={save}>
              {t('cat4.saveTool')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
};
