import { createContext, useContext, type ReactNode } from 'react';
import type { ApiClient } from '../../api';
import type { AssistantProposal } from '../../api/assistant';
import type { PlatformToolEntry } from '../../data/platform-tools';
import type { ModelChoice } from '../../data/services';
import type { ServiceDefinition, SpecEdit } from '../../data/service-definition';
import type { PublishProblem } from '../service/publish';
import type { Edition } from '../service/sections';
import type { useAssistant, TurnEntry } from '../services/assistant/useAssistant';
import type { ChangeNames } from '../services/setup-change-text';
import type { DraftChange } from '../services/setup-diff';
import type { AskSection } from './ask-section';
import type { LogView, V3Tab } from './tabs';

export type RailPane = 'try' | 'ask';

export interface DatasetOption {
  id: string;
  name: string;
  description?: string;
  shared: boolean;
  documents: number | null;
  updatedAt: string | null;
  owner?: { tenant: string; name: string | null };
}

export interface ToolOption {
  ref: string;
  name: string;
  description?: string | undefined;
  connection?: string;
  platform?: Pick<PlatformToolEntry, 'strategies' | 'needs'>;
}

export interface RailControls {
  open: boolean;
  pane: RailPane;
  /** With focus, moves focus to the pane's tab, and back to where it was when the pane closes. */
  show: (pane: RailPane, options?: { focus?: boolean }) => void;
  close: () => void;
  toggle: () => void;
  askAbout: (section: string, topic: string, question: string, improve?: boolean) => void;
  askTopic: string | undefined;
  askSection: AskSection | undefined;
  clearAskTopic: () => void;
  askQuestion: string | undefined;
  showRun: (taskId: string) => void;
  run: string | undefined;
  closeRun: () => void;
  comparing: boolean;
  setComparing: (on: boolean) => void;
  lastQuestion: string | undefined;
  setLastQuestion: (text: string) => void;
}

export interface ServiceV3Value {
  api: ApiClient;
  tenant: string;
  tenantName: string;
  live: boolean;
  id: string;
  routeId: string;
  isNew: boolean;
  tab: V3Tab;
  detail: string | undefined;
  edition: Edition;
  readOnly: boolean;
  canPublish: boolean;
  definition: ServiceDefinition;
  files: Record<string, string>;
  inUse: ServiceDefinition | undefined;
  inUseFiles: Record<string, string>;
  inUseVersion: number | undefined;
  operationSteps?: boolean;
  draftRevision: number;
  changes: DraftChange[];
  changeNames: ChangeNames;
  checkProblems: PublishProblem[];
  patch: (edit: SpecEdit) => void;
  editFile: (path: string, text: string) => void;
  removeFile: (path: string) => void;
  rename: (name: string) => void;
  replace: (next: ServiceDefinition) => void;
  modelCatalog: ModelChoice[] | undefined;
  datasets: DatasetOption[] | undefined;
  tools: ToolOption[] | undefined;
  yaml: string;
  assistant: ReturnType<typeof useAssistant>;
  applyProposal: (entry: TurnEntry, proposal: AssistantProposal) => void;
  rail: RailControls;
  highlight: (field: string) => void;
  highlighted: string;
  logView: LogView;
  isOpen: () => boolean;
}

const ServiceV3Context = createContext<ServiceV3Value | undefined>(undefined);

export const ServiceV3Provider = ({
  value,
  children,
}: {
  value: ServiceV3Value;
  children: ReactNode;
}) => <ServiceV3Context.Provider value={value}>{children}</ServiceV3Context.Provider>;

export const useServiceV3 = () => {
  const value = useContext(ServiceV3Context);
  if (!value) throw new Error('useServiceV3 outside the v3 service page');
  return value;
};
