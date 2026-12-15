import { assistantUi } from './build-assistantUi';
import { servicesUi } from './build-servicesUi';
import { setupUi } from './build-setupUi';
import { serviceUi } from './build-serviceUi';
import { stepflowsUi } from './build-stepflowsUi';
import { batchUi } from './build-batchUi';
import { playgroundUi } from './build-playgroundUi';
import { blocksUi } from './build-blocksUi';
import { designUi } from './build-designUi';
import { themeUi } from './build-themeUi';
import { serviceV3Ui } from './build-serviceV3Ui';
import { catalogueUi } from './build-catalogueUi';

export const build = {
  ...servicesUi,
  ...setupUi,
  ...serviceUi,
  ...stepflowsUi,
  ...batchUi,
  ...playgroundUi,
  ...assistantUi,
  ...blocksUi,
  ...designUi,
  ...themeUi,
  ...serviceV3Ui,
  ...catalogueUi,
} as const;
