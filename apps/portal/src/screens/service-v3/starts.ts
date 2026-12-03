import { channelKeys } from '../../data/service-form';
import type { PlainKey } from '../../i18n';
import { startKeys } from '../services/SetupTab';

const plainStartKeys: Record<string, PlainKey> = {
  chatOwn: 'v3Overview.startChat',
  api: 'v3Overview.startApi',
  mcp: 'v3Overview.startMcp',
  a2a: 'v3Overview.startA2a',
};

export const startKeyFor = (channel: string, v3: boolean): PlainKey | undefined =>
  (v3 ? plainStartKeys[channel] : undefined) ?? startKeys[channel];

export const startKeysFor = (channels: readonly string[], v3: boolean) =>
  channelKeys.flatMap((channel) => {
    const key = channels.includes(channel) ? startKeyFor(channel, v3) : undefined;
    return key ? [key] : [];
  });
