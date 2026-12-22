import { writeFileSync } from 'node:fs';
import type { Reporter, SerializedError, TestModule } from 'vitest/node';
import type { TestReport } from './verify.ts';

// vitest's JSON report drops hook and unhandled errors; this keeps every error of every failed file.
const messageOf = (error: SerializedError) => error.message ?? String(error);

export const reportOf = (
  modules: ReadonlyArray<TestModule>,
  unhandled: ReadonlyArray<SerializedError>,
): TestReport => ({
  files: modules
    .map((module) => ({
      file: module.relativeModuleId,
      errors: [
        ...module.errors(),
        ...[...module.children.allSuites()].flatMap((suite) => suite.errors()),
        ...[...module.children.allTests()].flatMap((test) => {
          const result = test.result();
          return result.state === 'failed' ? result.errors : [];
        }),
      ].map(messageOf),
      tests: [...module.children.allTests()].flatMap((test) => {
        const result = test.result();
        const error = result.state === 'failed' ? result.errors?.[0] : undefined;
        return error ? [{ name: test.fullName, error: messageOf(error) }] : [];
      }),
      failed: module.state() === 'failed',
    }))
    .filter(({ errors, failed }) => failed || errors.length > 0)
    .map(({ file, errors, tests }) => ({ file, errors, ...(tests.length ? { tests } : {}) })),
  unhandled: unhandled.map(messageOf),
  skipped: modules
    .filter((module) =>
      [...module.children.allTests()].some((test) => test.result().state === 'skipped'),
    )
    .map((module) => module.relativeModuleId),
});

export default class VerifyReporter implements Reporter {
  onTestRunEnd(modules: ReadonlyArray<TestModule>, unhandled: ReadonlyArray<SerializedError>) {
    const path = process.env.GENKI_VERIFY_REPORT;
    if (path) writeFileSync(path, JSON.stringify(reportOf(modules, unhandled)));
  }
}
