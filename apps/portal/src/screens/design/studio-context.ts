import type { BlockCase } from '../../api/design';
import type { BlockData } from '@genai/contracts/block-fields';
import type { BlockDetail, BlockState } from '@genai/contracts/blocks';
import { createContext, useContext } from 'react';
import type { Connection } from './ConnectorStatus';
import type { ApiClient } from '../../api';
import type { LookManifest } from './look';
import type { Doc, Hunk, Op, Origin } from './studio-model';

export type Kind = 'look' | 'block' | 'code';
export type StageView = BlockState | 'all';
export type StageWidth = 'mobile' | 'w1000' | 'w1280';
export type Pop = 'history' | 'use' | 'claude' | 'app' | 'data' | 'a11y';
export type CodeTab = 'source' | 'matrix' | 'variables' | 'data';

export type Selection =
  | { kind: 'part'; part: string; vars: string[]; texts: string[] }
  | { kind: 'node'; id: string; type: string; texts: string[] };

export interface Editing {
  key: string;
  value: string;
}

export interface Problem {
  id: string;
  state: BlockState;
  where: string;
  ratio: number;
  variable?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  part?: string | undefined;
}

export type Claude =
  | {
      phase: 'waiting';
      id: string;
      text: string;
      prompt: string;
      element: string;
      base: number;
      selection: string;
      ids: string[];
      fresh?: Doc;
      picked?: boolean;
    }
  | {
      phase: 'review';
      text: string;
      element: string;
      selection: string;
      from: number;
      to: number;
      after: Doc;
      hunks: Hunk[];
      picked: string[];
      warned: string[];
      before: boolean;
    }
  | { phase: 'web' | 'connect' };

export interface Toast {
  text: string;
  undo?: boolean;
}

export interface StudioContext {
  api: ApiClient;
  tenant: string;
  tenantName: string;
  detail: BlockDetail;
  kind: Kind;
  builtIn: string;
  manifest: LookManifest | undefined;
  name: string;
  editable: boolean;
  definition: Doc;
  source: string;
  saved: Doc;
  version: number;
  dirty: boolean;
  view: StageView;
  states: BlockState[];
  dark: boolean;
  width: StageWidth;
  app: string;
  data: BlockData | undefined;
  selection: Selection | null;
  editing: Editing | null;
  problems: Problem[];
  claude: Claude | null;
  connection: Connection | undefined;
  connectionEnded: () => void;
  compare: { version: number; definition: Doc; picture: boolean } | null;
  set: (patch: Partial<StudioUi>) => void;
  apply: (ops: Op[], label: string, origin: Origin) => void;
  select: (selection: Selection | null) => void;
  toast: (toast: Toast) => void;
  refresh: () => void;
  cases: BlockCase[];
  dataCase: string | null;
  canSaveCase: boolean;
}

export interface StudioUi {
  view: StageView;
  dark: boolean;
  width: StageWidth;
  app: string;
  real: boolean;
  dataCase: string | null;
  saveCase: boolean;
  pop: Pop | null;
  code: boolean;
  codeTab: CodeTab;
  palette: boolean;
  editing: Editing | null;
  issue: boolean;
  prompt: string;
}

export const Studio = createContext<StudioContext | undefined>(undefined);

export const useStudio = () => {
  const found = useContext(Studio);
  if (!found) throw new Error('useStudio outside the studio');
  return found;
};
