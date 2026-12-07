import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  agentHooksOff,
  bashDecision,
  type HookInput,
  isPushCommand,
  messagesHash,
  parsePushedRefs,
  prePushDecision,
  stopDecision,
  stopFromInput,
  touchesMessages,
  verifyRun,
} from './agent-hook.ts';
import { hooksPathArgs, hooksPathWanted, repoRoot } from './setup.ts';
import { workingTree } from './verify.ts';

const stale = { ownChanges: true, fresh: false };
const fresh = { ownChanges: true, fresh: true };
const noDiff = { ownChanges: false, fresh: false };

describe('the Stop hook', () => {
  it('blocks with "run npm run verify" while the stamp is stale', () => {
    const decision = stopDecision(stale, false);
    expect(decision.code).toBe(2);
    expect(decision.stderr).toMatch(/run npm run verify/);
  });

  it('allows stopping when the stamp matches the working tree', () => {
    expect(stopDecision(fresh, false).code).toBe(0);
  });

  it('allows stopping when there is no diff against origin/main', () => {
    expect(stopDecision(noDiff, false)).toEqual({ code: 0 });
  });

  it('allows with a warning to the user when it already blocked once', () => {
    const decision = stopDecision(stale, true);
    expect(decision.code).toBe(0);
    expect(JSON.parse(decision.stdout ?? '{}').systemMessage).toMatch(/stale verify stamp/);
  });

  it('lets a turn end without verify while its own subagent is still working', () => {
    const subagent = {
      id: 'a1',
      type: 'subagent',
      status: 'running',
      agent_type: 'general-purpose',
    };
    expect(stopDecision(stale, false, [subagent])).toEqual({ code: 0 });
  });

  it('lets a turn end without verify while npm run verify runs in the background', () => {
    for (const command of [
      'cd ../genki-x && npm run verify',
      'cd ../genki-x; DOCKER_HOST=unix:///x mise exec -- npm run verify > verify.log 2>&1',
      'npm run verify -- --static',
      'node scripts/verify.ts',
    ])
      for (const type of ['shell', 'monitor'])
        expect(stopDecision(stale, false, [{ type, command }]), `${type}: ${command}`).toEqual({
          code: 0,
        });
  });

  it('still blocks a finished turn whose tree is stale', () => {
    expect(stopDecision(stale, false, []).code).toBe(2);
  });

  it('still blocks when the only background work is a shell or monitor that is not verify', () => {
    const devServer = { type: 'shell', status: 'running', command: 'npm start' };
    const ciWatch = { type: 'monitor', status: 'running', command: 'gh pr checks 12 --watch' };
    expect(stopDecision(stale, false, [devServer, ciWatch]).code).toBe(2);
  });

  it('still blocks when a background command only mentions verify', () => {
    for (const command of [
      'grep -n "npm run verify" AGENTS.md',
      'git diff scripts/verify.ts',
      'while true; do sleep 60; done # npm run verify',
      'npm run verify:x',
    ])
      expect(stopDecision(stale, false, [{ type: 'shell', command }]).code, command).toBe(2);
  });

  it('still blocks while only a teammate, a workflow or a task without a type is in the background', () => {
    for (const task of [{ type: 'teammate' }, { type: 'workflow' }, { command: 'npm start' }])
      expect(stopDecision(stale, false, [task]).code, JSON.stringify(task)).toBe(2);
  });

  it('reads the background work from the Stop input and ignores a field of another shape', () => {
    const subagent = { type: 'subagent', status: 'running' };
    expect(stopFromInput(stale, { background_tasks: [subagent] }).code).toBe(0);
    expect(stopFromInput(stale, {}).code).toBe(2);
    expect(stopFromInput(stale, { stop_hook_active: true }).code).toBe(0);
    for (const field of ['subagent', [null, 'subagent'], { type: 'subagent' }])
      expect(
        stopFromInput(stale, { background_tasks: field } as unknown as HookInput).code,
        JSON.stringify(field),
      ).toBe(2);
  });
});

describe('the Bash hook', () => {
  it('recognises a push or a new pull request, however git is called', () => {
    for (const command of [
      'git push',
      'git push -u origin verify-gate',
      'git -C ../genki-x push',
      'npm run verify && git push --force-with-lease',
      'gh pr create --fill',
      'cd ../genki-x && git push',
      'GIT_SSH_COMMAND=ssh git push',
      'git status\ngit push',
      'git -c core.x=1 -C ../genki-x push origin HEAD',
    ])
      expect(isPushCommand(command), command).toBe(true);
    for (const command of [
      'git status',
      'gh pr view 12',
      'git log --grep push',
      'npm run verify',
      'git commit -m "block git push when stale"',
      'grep -n "gh pr create" AGENTS.md',
    ])
      expect(isPushCommand(command), command).toBe(false);
  });

  it('matches commands in linear time', () => {
    const started = performance.now();
    isPushCommand(`${'a=b '.repeat(20_000)}git ${'-x '.repeat(20_000)}`);
    isPushCommand(`&git\t${'-c '.repeat(20_000)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('blocks a push while the stamp is stale', () => {
    expect(bashDecision('git push', stale).code).toBe(2);
    expect(bashDecision('gh pr create', stale).stderr).toMatch(/run npm run verify/);
  });

  it('allows a push when the stamp is fresh or there is nothing to push', () => {
    expect(bashDecision('git push', fresh).code).toBe(0);
    expect(bashDecision('git push', noDiff).code).toBe(0);
  });

  it('blocks a push of a change to screens or their text until the message check has run on it', () => {
    const screens = { ...fresh, messages: 'diff1' };
    expect(bashDecision('git push', screens).stderr).toMatch(/message-check/);
    expect(bashDecision('gh pr create', { ...screens, messagesChecked: 'diff0' }).code).toBe(2);
    expect(bashDecision('git push', { ...screens, messagesChecked: 'diff1' }).code).toBe(0);
  });

  it('asks for verify before the message check when both are missing', () => {
    expect(bashDecision('git push', { ...stale, messages: 'diff1' }).stderr).toMatch(
      /run npm run verify/,
    );
  });

  it('runs the message check only on screens, their styles and user-facing text', () => {
    for (const path of [
      'packages/ui-blocks/src/answer-actions/Feedback.tsx',
      'packages/ui-blocks/src/answer-actions/answer-actions.css',
      'packages/ui-blocks/src/answer-actions/i18n.ts',
      'packages/ui-assembly/src/i18n.ts',
      'packages/ui-blocks/src/declarative/text.ts',
      'packages/strategy-agent-loop/src/verifier-text.ts',
      'packages/identity/src/mock-ansattporten-text.ts',
      'apps/portal/src/i18n/nb/service-v3/sources.ts',
      'apps/console/src/pages/Login.tsx',
    ])
      expect(touchesMessages(path), path).toBe(true);
    for (const path of [
      'packages/ui-blocks/src/answer-actions/feedback.test.tsx',
      'apps/api/src/i18n/i18n.test.ts',
      'apps/api/src/routes/runs.ts',
      'packages/ui-blocks/src/answer-actions/types.ts',
      'packages/ui-blocks/src/context.ts',
      'docs/components/chat.html',
      'scripts/agent-hook.ts',
    ])
      expect(touchesMessages(path), path).toBe(false);
  });

  it('asks for the message check again after an edit to screens or their text, not after edits elsewhere', () => {
    const dir = mkdtempSync(join(tmpdir(), 'genki-message-check-'));
    try {
      const git = (...args: string[]) =>
        spawnSync('git', args, { cwd: dir, encoding: 'utf8' }).stdout.trim();
      const write = (path: string, text: string) => {
        mkdirSync(join(dir, dirname(path)), { recursive: true });
        writeFileSync(join(dir, path), text);
      };
      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 'test@example.invalid');
      git('config', 'user.name', 'test');
      write('README.md', 'genki\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'first');
      const base = git('rev-parse', 'HEAD');
      expect(messagesHash(dir, base, workingTree(dir))).toBeUndefined();
      write('packages/ui-blocks/src/a/i18n.ts', "export const thanks = 'Takk!';\n");
      const checked = messagesHash(dir, base, workingTree(dir));
      expect(checked).toBeDefined();
      write('scripts/other.ts', 'export const other = 1;\n');
      expect(messagesHash(dir, base, workingTree(dir))).toBe(checked);
      write('packages/ui-blocks/src/a/i18n.ts', "export const thanks = 'Takk! Sendt.';\n");
      expect(messagesHash(dir, base, workingTree(dir))).not.toBe(checked);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('allows every other command, even with a stale stamp', () => {
    expect(bashDecision('npx vitest run --changed origin/main', stale).code).toBe(0);
  });

  it('stays out of the way in GitHub Actions, where the review runs Claude Code', () => {
    expect(agentHooksOff({ GITHUB_ACTIONS: 'true' })).toBe(true);
    expect(agentHooksOff({})).toBe(false);
  });
});

describe('the pre-push hook', () => {
  it('runs verify in the repository without the git variables the push gave the hook', () => {
    const run = verifyRun('/repo', {
      GIT_DIR: '/repo/.git/worktrees/x',
      GIT_INDEX_FILE: '/repo/.git/worktrees/x/index',
      GIT_WORK_TREE: '/repo',
      PATH: '/usr/bin',
    });
    expect(run.args).toContain('verify');
    expect(run.options.cwd).toBe('/repo');
    expect(run.options.env).toEqual({ PATH: '/usr/bin' });
  });

  it('reads the pushed refs and skips deletions and tags', () => {
    const zero = '0'.repeat(40);
    expect(
      parsePushedRefs(
        [
          `refs/heads/a 1111 refs/heads/a ${zero}`,
          `(delete) ${zero} refs/heads/old 2222`,
          `refs/tags/v1 3333 refs/tags/v1 ${zero}`,
        ].join('\n'),
      ),
    ).toEqual([{ localRef: 'refs/heads/a', localSha: '1111' }]);
  });

  it('pushes without verifying again when the pushed tree is the one verify passed', () => {
    expect(prePushDecision(['tree1'], 'tree1', 'tree2')).toBe('allow');
    expect(prePushDecision([], undefined, 'tree1')).toBe('allow');
  });

  it('runs verify when the stamp is stale and the working tree is what is pushed', () => {
    expect(prePushDecision(['tree1'], 'tree0', 'tree1')).toBe('verify');
    expect(prePushDecision(['tree1'], undefined, 'tree1')).toBe('verify');
  });

  it('refuses when the working tree differs from what is pushed, since verify cannot check that', () => {
    expect(prePushDecision(['tree1'], 'tree0', 'tree2')).toBe('dirty');
    expect(prePushDecision(['tree1', 'tree2'], 'tree0', 'tree1')).toBe('dirty');
  });

  it('is installed by setup unless the contributor points git at other hooks', () => {
    expect(hooksPathWanted(undefined)).toBe(true);
    expect(hooksPathWanted('.githooks')).toBe(true);
    expect(hooksPathWanted('.husky')).toBe(false);
  });

  it('runs the hook script', () => {
    const fd = openSync(join(repoRoot, hooksPathArgs[2] ?? '', 'pre-push'), 'r');
    try {
      expect(fstatSync(fd).mode & 0o111).not.toBe(0);
      expect(readFileSync(fd, 'utf8')).toContain('scripts/agent-hook.ts pre-push');
    } finally {
      closeSync(fd);
    }
  });

  describe('the hook script launcher', () => {
    const hook = join(repoRoot, '.githooks', 'pre-push');
    const fake = (dir: string, name: string, body: string) => {
      writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(dir, name), 0o755);
    };
    const runHook = (withMise: boolean, stdin: string, env: Record<string, string> = {}) => {
      const dir = mkdtempSync(join(tmpdir(), 'genki-hook-'));
      try {
        fake(dir, 'node', 'echo "plain node: $*"');
        if (withMise)
          fake(
            dir,
            'mise',
            'echo "trusted: $MISE_TRUSTED_CONFIG_PATHS"; shift 3; echo "mise node: $*"; cat',
          );
        const result = spawnSync('/bin/sh', [hook, 'origin', 'url'], {
          input: stdin,
          encoding: 'utf8',
          cwd: dir,
          env: { PATH: `${dir}:/usr/bin:/bin`, ...env },
        });
        return result.stdout;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it('runs the script through mise exec and passes the pushed refs on stdin', () => {
      const out = runHook(true, 'refs/heads/x abc refs/heads/x def\n');
      expect(out).toContain('mise node: scripts/agent-hook.ts pre-push origin url');
      expect(out).toContain('refs/heads/x abc refs/heads/x def');
    });

    it("trusts the pushing worktree's own mise.toml, so a fresh worktree gets the pinned Node", () => {
      const out = runHook(true, '', { MISE_TRUSTED_CONFIG_PATHS: '/elsewhere' });
      expect(out).toMatch(/trusted: \/.*genki-hook-[^:]+:\/elsewhere/);
    });

    it('falls back to the node on PATH when mise is missing', () => {
      expect(runHook(false, '')).toContain('plain node: scripts/agent-hook.ts pre-push origin url');
    });
  });
});

describe('the Claude Code settings', () => {
  const settings = JSON.parse(readFileSync(join(repoRoot, '.claude/settings.json'), 'utf8')) as {
    hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
  };
  const commandFor = (event: string) => settings.hooks[event]?.[0];

  it('formats edited files, guards pushes and checks the stamp before stopping', () => {
    expect(commandFor('PostToolUse')?.matcher).toBe('Edit|MultiEdit|Write');
    expect(commandFor('PostToolUse')?.hooks[0]?.command).toMatch(/agent-hook\.ts" post-edit$/);
    expect(commandFor('PreToolUse')?.matcher).toBe('Bash');
    expect(commandFor('PreToolUse')?.hooks[0]?.command).toMatch(/agent-hook\.ts" bash$/);
    expect(commandFor('Stop')?.hooks[0]?.command).toMatch(/agent-hook\.ts" stop$/);
  });
});
