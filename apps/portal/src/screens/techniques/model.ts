export type Owner = 'digdir' | 'org';
export type Trigger = 'question' | 'document' | 'schedule' | 'api';
export type Output = 'answer' | 'fields' | 'table' | 'file' | 'system';
export type Purpose = 'answer' | 'documents' | 'write' | 'route' | 'background' | 'check' | 'part';

export const triggers: Trigger[] = ['question', 'document', 'schedule', 'api'];
export const outputs: Output[] = ['answer', 'fields', 'table', 'file', 'system'];
export const purposes: Purpose[] = ['answer', 'documents', 'write', 'route', 'background', 'check'];

export interface Effect {
  sup?: number;
  t?: number;
  kr?: number;
  att?: number;
}

export interface StepRun {
  s: number;
  kr: number;
  note: string;
  sources?: number;
  claims?: number;
}

export interface SlotOption {
  key: string;
  name: string;
  line: string;
  evalNote?: string;
  kr?: number;
  effect?: Effect;
  run?: StepRun;
  unavailable?: boolean;
}

export interface SlotSpec {
  id: string;
  label: string;
  iface: string;
  recommended: string;
  options: SlotOption[];
}

export interface StepSetting {
  key: string;
  label: string;
  value: number;
  recommended: number;
  min: number;
  max: number;
  hint: string;
}

export interface BranchCase {
  when: string;
  does: string;
  waits?: boolean;
}

export interface Step {
  uid: string;
  id: string;
  name: string;
  kind: string;
  uses?: string;
  stepRef?: string;
  role?: string;
  line?: string;
  control?: 'branch' | 'repeat' | 'forEach' | 'parallel';
  cases?: BranchCase[];
  elseLine?: string;
  steps?: Step[];
  technique?: string;
  fills?: Record<string, string>;
  slot?: string;
  offIn?: string[];
  onlyIn?: string[];
  enabled?: boolean;
  locked?: boolean;
  tier?: number;
  tierNote?: string;
  warn?: string;
  settings?: StepSetting[];
  run?: StepRun;
  offEffect?: Effect;
  added?: Effect;
  source?: Record<string, unknown>;
}

export interface Preset {
  id: string;
  name: string;
  line: string;
  budget: string;
}

export interface TechniqueVersion {
  version: number;
  at: string;
  by: string;
  reason: string;
}

export interface Baseline {
  sup: number;
  prec: number;
  t: number;
  kr: number;
}

export interface Technique {
  id: string;
  name: string;
  line: string;
  owner: Owner;
  version: number;
  origin?: string;
  purpose: Purpose;
  trigger: Trigger;
  output: Output;
  presets: Preset[];
  slots?: string[];
  steps: Step[];
  testSet: string;
  testCases: number;
  versions: TechniqueVersion[];
  baseline: Record<string, Baseline>;
  api?: TechniqueSource;
}

export interface TechniqueSource {
  publisher: 'digdir' | 'own';
  definition: Record<string, unknown>;
  originUpdate?: number;
  usedBy: { id: string; name: string }[];
}

export type Residency = 'norway' | 'eu' | 'global';

export type StepGroup =
  | 'find'
  | 'understand'
  | 'write'
  | 'check'
  | 'remember'
  | 'human'
  | 'code'
  | 'external'
  | 'composite';

export const stepGroups: StepGroup[] = [
  'find',
  'understand',
  'write',
  'check',
  'remember',
  'human',
  'code',
  'external',
  'composite',
];

export type StepDefKind = 'model' | 'code' | 'external' | 'composite' | 'platform';
export type FieldType = 'text' | 'number' | 'list' | 'boolean' | 'date' | 'evidence' | 'object';
export const fieldTypes: FieldType[] = [
  'text',
  'number',
  'list',
  'boolean',
  'date',
  'evidence',
  'object',
];

export interface FieldDef {
  name: string;
  type: FieldType;
}

export interface StepDef {
  id: string;
  name: string;
  line: string;
  owner: Owner;
  version: number;
  group: StepGroup;
  kind: StepDefKind;
  uses: string;
  role?: string;
  tier?: number;
  tierNote?: string;
  warn?: string;
  effect: Effect;
  run: StepRun;
  inputs: FieldDef[];
  outputs: FieldDef[];
  model?: { role: string; prompt: string; temperature: number; maxTokens: number };
  code?: {
    tier: number;
    language: string;
    source: string;
    timeoutS: number;
    memoryMiB: number;
    network: boolean;
    hosts: string;
    approver: string;
  };
  external?: {
    protocol: 'http' | 'mcp';
    endpoint: string;
    tool: string;
    authRef: string;
    timeoutS: number;
  };
  composite?: { from: string; steps: string[]; slots: string[] };
  versions: TechniqueVersion[];
}

export interface Assignment {
  technique: string;
  preset: string;
  fills?: Record<string, string>;
}

export interface TechniqueState {
  techniques: Technique[];
  stepDefs: StepDef[];
  assignments: Record<string, Assignment>;
  slots: Record<string, SlotSpec>;
  guarantees: { id: string; name: string }[];
  serviceNames: Record<string, string>;
  status: 'idle' | 'loading' | 'ready' | 'error';
  prototype: boolean;
}
