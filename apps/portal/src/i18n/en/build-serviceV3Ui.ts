import { v3Frame } from './service-v3/frame';
import { v3Setup } from './service-v3/setup';
import { v3Try } from './service-v3/try';
import { v3Ask } from './service-v3/ask';
import { v3Quality } from './service-v3/quality';
import { v3Publish } from './service-v3/publish';
import { v3Log } from './service-v3/log';
import { v3Advanced } from './service-v3/advanced';
import { v3New } from './service-v3/new';
import { v3Overview } from './service-v3/overview';

export const serviceV3Ui = {
  v3Frame,
  v3Setup,
  v3Try,
  v3Ask,
  v3Quality,
  v3Publish,
  v3Log,
  v3Advanced,
  v3New,
  v3Overview,
} as const;
