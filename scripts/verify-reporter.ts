import { writeFileSync } from 'node:fs';
import type { Reporter, SerializedError, TestModule } from 'vitest/node';
import type { TestReport } from './verify.ts';

// verify's own vitest reporter. vitest's JSON report leaves out the errors of a
// describe's hooks and the unhandled errors, so verify could not tell a hook
// timeout from any other failure; this writes every error of every failed file.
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
      failed: module.state() === 'failed',
    }))
    .filter(({ errors, failed }) => failed || errors.length > 0)
    .map(({ file, errors }) => ({ file, errors })),
  unhandled: unhandled.map(messageOf),
});

export default class VerifyReporter implements Reporter {
  onTestRunEnd(modules: ReadonlyArray<TestModule>, unhandled: ReadonlyArray<SerializedError>) {
    const path = process.env.GENKI_VERIFY_REPORT;
    if (path) writeFileSync(path, JSON.stringify(reportOf(modules, unhandled)));
  }
}
