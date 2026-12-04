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
