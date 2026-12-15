import { channelKeys } from '../../data/service-form';
import type { PlainKey } from '../../i18n';
import { startKeys } from '../services/SetupTab';

const plainStartKeys: Record<string, PlainKey> = {
  chatOwn: 'v3Overview.startChat',
  api: 'v3Overview.startApi',
  mcp: 'v3Overview.startMcp',
  a2a: 'v3Overview.startA2a',
};

export const startKeyFor = (channel: string): PlainKey | undefined =>
  plainStartKeys[channel] ?? startKeys[channel];

export const startKeysFor = (channels: readonly string[]) =>
  channelKeys.flatMap((channel) => {
    const key = channels.includes(channel) ? startKeyFor(channel) : undefined;
    return key ? [key] : [];
  });
