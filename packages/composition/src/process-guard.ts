import type { ApiLog } from './failure-log.js';

type Target = Pick<NodeJS.Process, 'on' | 'exit'>;

/**
 * A setting the process refuses at start. Its log line names the setting and what it allows, never
 * the value it got, so a refusal says why without logging what was set (issue 947).
 */
export class SettingError extends Error {
  override readonly name = 'SettingError';
  constructor(
    readonly setting: string,
    readonly allowed: string,
    value: string,
  ) {
    super(`${setting} must be ${allowed}, not "${value}"`);
  }
}

const reasonFields = (reason: unknown) => {
  const code = (reason as { code?: unknown } | null)?.code;
  return {
    error: reason instanceof Error ? reason.name : typeof reason,
    ...(typeof code === 'string' ? { code } : {}),
    ...(reason instanceof SettingError ? { setting: reason.setting, allowed: reason.allowed } : {}),
  };
};

/** Logs an unhandled rejection by error name and code only, and keeps the process running. */
export const keepRunningOnRejection = (log: ApiLog, target: Target = process) => {
  let count = 0;
  target.on('unhandledRejection', (reason) => {
    count += 1;
    log('unhandled promise rejection', { ...reasonFields(reason), count });
  });
  target.on('uncaughtException', (error) => {
    log('uncaught exception, exiting', reasonFields(error));
    target.exit(1);
  });
};
