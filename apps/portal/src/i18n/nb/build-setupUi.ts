import { inputForm } from './setup-input';
import { languageTabs } from './setup-languages';
import { memorySetup } from './setup-memory';
import { setup, setupList } from './setup-tab';
import { tableOutput } from './setup-table';

export const setupUi = {
  inputForm,
  languageTabs,
  memorySetup,
  setup,
  setupList,
  tableOutput,
} as const;
