import type { Principal } from '@genai/contracts';
import type { TurnSteering } from './spi.js';

export const steeringKeys = ['plan', 'refine'] as const;

/** Caller data without the keys only the server may set; a turn's steering arrives in `InvocationContext.steering`. */
export const withoutSteering = (data: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(data).filter(([key]) => !(steeringKeys as readonly string[]).includes(key)),
  );

export const withSteering = (
  data: Record<string, unknown>,
  steering: TurnSteering | undefined,
): Record<string, unknown> => ({
  ...withoutSteering(data),
  ...(steering?.plan ? { plan: steering.plan } : {}),
  ...(steering?.refine ? { refine: steering.refine } : {}),
});

export const modeIdPattern = /^[a-z][a-z0-9-]{0,31}$/;

export type ModeGrant = { capability: string } | { refused: string; message: string };

export type ModeLookup = (
  principal: Principal,
  entry: { capability: string; version?: number },
  mode: string,
) => Promise<ModeGrant>;

export const modeRefusalStatus = (refused: string) =>
  refused === 'mode_limit_reached' ? 429 : 400;

export const readModeId = (value: unknown): { mode?: string } | { error: string } =>
  value === undefined
    ? {}
    : typeof value === 'string' && modeIdPattern.test(value)
      ? { mode: value }
      : {
          error:
            '`genai_mode` must be a mode id: a lowercase letter, then up to 31 lowercase letters, digits or hyphens.',
        };

export const withoutModeSuffix = (capability: string) =>
  capability.replace(/@\d+$/, '').replace(/\.(?:research|mode\.[a-z][a-z0-9-]{0,31})$/, '');
