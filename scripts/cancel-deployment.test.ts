import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = join(import.meta.dirname, '..');
const cancel = (states: string[], failCancel = false) => {
  const dir = mkdtempSync(join(tmpdir(), 'cancel-deployment-'));
  writeFileSync(join(dir, 'states'), states.join('\n') + '\n');
  writeFileSync(join(dir, 'calls'), '');
  writeFileSync(
    join(dir, 'az'),
    `#!/usr/bin/env bash
echo "$*" >> "$FAKE_DIR/calls"
if [ "$3" = cancel ]; then [ "$FAIL_CANCEL" != true ]; exit; fi
head -1 "$FAKE_DIR/states"
if [ "$(wc -l < "$FAKE_DIR/states")" -gt 1 ]; then sed -i.bak 1d "$FAKE_DIR/states"; fi
`,
  );
  writeFileSync(join(dir, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
  for (const name of ['az', 'sleep']) chmodSync(join(dir, name), 0o755);
  let succeeded = true;
  try {
    execFileSync(
      'bash',
      [join(root, 'scripts/cancel-deployment.sh'), 'rg-test', 'candidate-test'],
      {
        env: {
          ...process.env,
          PATH: `${dir}:${process.env.PATH ?? ''}`,
          FAKE_DIR: dir,
          FAIL_CANCEL: String(failCancel),
        },
        stdio: 'ignore',
      },
    );
  } catch {
    succeeded = false;
  }
  return { succeeded, calls: readFileSync(join(dir, 'calls'), 'utf8') };
};

describe.skipIf(process.platform === 'win32')('unfinished candidate deployments', () => {
  it('cancels a running deployment and waits for it to stop without touching worker revisions', () => {
    const result = cancel(['Running', 'Running', 'Canceled']);
    expect(result.succeeded).toBe(true);
    expect(result.calls).toContain('deployment group cancel -g rg-test -n candidate-test');
    expect(result.calls.match(/deployment group show/g)).toHaveLength(3);
    expect(result.calls).not.toContain('containerapp');
  });

  it.each(['Succeeded', 'Failed', 'Canceled', ''])(
    'does not cancel a deployment in state %s',
    (state) => {
      const result = cancel([state]);
      expect(result.succeeded).toBe(true);
      expect(result.calls).not.toContain('deployment group cancel');
    },
  );

  it('accepts a deployment that finished between checking and cancelling it', () => {
    expect(cancel(['Running', 'Succeeded'], true).succeeded).toBe(true);
  });

  it('fails cleanup when the deployment never stops', () => {
    expect(cancel(['Running']).succeeded).toBe(false);
  });
});

it('attempts ARM cleanup after failed or interrupted candidate polling without requiring revision outputs', () => {
  const deploy = parse(readFileSync(join(root, '.github/workflows/deploy.yml'), 'utf8')) as {
    jobs: Record<
      string,
      {
        steps: {
          name?: string;
          id?: string;
          if?: string;
          run?: string;
          env?: Record<string, string>;
        }[];
      }
    >;
  };
  const steps = deploy.jobs.candidate?.steps ?? [];
  const at = steps.findIndex((s) => s.id === 'deploy');
  const cleanup = steps[at + 1];
  expect(cleanup?.if).toContain('always()');
  expect(cleanup?.if).toContain("steps.deploy.outcome != 'success'");
  expect(cleanup?.run).toBe('bash scripts/cancel-deployment.sh "$RG" "$DEPLOYMENT"');
  expect(cleanup?.env?.DEPLOYMENT).toBe(
    'genki-${{ github.run_id }}-${{ github.run_attempt }}-candidate',
  );
  expect(JSON.stringify(cleanup)).not.toContain('outputs.');
});
