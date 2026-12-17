import { execFileSync, spawnSync } from 'node:child_process';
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
import { afterEach, describe, expect, it } from 'vitest';
import {
  agentHooksOff,
  bashDecision,
  bashHook,
  type HookInput,
  isPushCommand,
  parsePushedRefs,
  prePushDecision,
  pushedState,
  pushHook,
  stopDecision,
  stopFromInput,
  stopHook,
  treeState,
  verifyOff,
  verifyRun,
} from './agent-hook.ts';
import { hooksPathArgs, hooksPathWanted, repoRoot } from './setup.ts';
import { mergeBase, stampFresh, withoutRepoGitVars, workingTree, writeStamp } from './verify.ts';

const stale = { ownChanges: true, codeChanges: true, fresh: false };
const fresh = { ownChanges: true, codeChanges: true, fresh: true };
const noDiff = { ownChanges: false, codeChanges: false, fresh: false };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: withoutRepoGitVars(process.env) }).trim();

const put = (dir: string, path: string, text: string) => {
  mkdirSync(join(dir, dirname(path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};

const commit = (dir: string, message: string) => {
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', message);
  return sh(dir, 'rev-parse', 'HEAD');
};

/** A repository on a lane branched from main, with origin/main pointing at main. */
const laneRepo = () => {
  const dir = mkdtempSync(join(tmpdir(), 'genki-hook-repo-'));
  dirs.push(dir);
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 'test@example.invalid');
  sh(dir, 'config', 'user.name', 'test');
  put(dir, 'apps/api/src/a.ts', 'export const a = 1;\n');
  put(dir, 'docs/guide.md', '# Guide\n');
  sh(dir, 'update-ref', 'refs/remotes/origin/main', commit(dir, 'first'));
  sh(dir, 'checkout', '-q', '-b', 'lane');
  return dir;
};

/** Writes the stamp a green verify writes on the working tree. */
const verified = (dir: string) => {
  const base = mergeBase(dir) ?? '';
  writeStamp(dir, workingTree(dir), base);
};

/** Moves origin/main on by one commit that touches another file. */
const mainMovesOn = (dir: string, path = 'packages/kernel/src/k.ts') => {
  sh(dir, 'checkout', '-q', 'main');
  put(dir, path, 'export const k = 1;\n');
  sh(dir, 'update-ref', 'refs/remotes/origin/main', commit(dir, 'main moves on'));
  sh(dir, 'checkout', '-q', 'lane');
};

const pushOf = (dir: string) =>
  prePushDecision(
    pushedState(dir, [{ localRef: 'refs/heads/lane', localSha: sh(dir, 'rev-parse', 'HEAD') }]),
    workingTree(dir),
  );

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

describe('what the hooks count as a change', () => {
  it('lets a turn end without verify when the only change is an untracked file outside the code folders', () => {
    const dir = laneRepo();
    put(dir, 'report.xlsx', 'not code');
    put(dir, 'benchmarks/run.json', '{}');
    const state = treeState(dir);
    expect(state.ownChanges).toBe(true);
    expect(stopDecision(state, false)).toEqual({ code: 0 });
  });

  it('asks for verify at the turn end for an untracked new file under a code folder', () => {
    for (const path of [
      'apps/api/src/new.ts',
      'packages/kernel/src/x.ts',
      'scripts/x.ts',
      'infra/x.bicep',
      '.github/x.yml',
      'examples/x/y.yaml',
      'docker/x/Dockerfile',
      'test/x.ts',
    ]) {
      const dir = laneRepo();
      put(dir, path, 'x\n');
      expect(stopDecision(treeState(dir), false).code, path).toBe(2);
    }
  });

  it('lets a turn end without verify for a docs-only change', () => {
    const dir = laneRepo();
    put(dir, 'docs/guide.md', '# Guide\n\nMore.\n');
    put(dir, 'docs/new.md', '# New\n');
    sh(dir, 'add', 'docs/new.md');
    commit(dir, 'docs');
    put(dir, 'AGENTS.md', '# Agents\n');
    expect(stopDecision(treeState(dir), false)).toEqual({ code: 0 });
  });

  it('still runs verify before pushing a docs-only change', () => {
    const dir = laneRepo();
    put(dir, 'docs/guide.md', '# Guide\n\nMore.\n');
    commit(dir, 'docs');
    expect(pushOf(dir)).toBe('verify');
  });

  it('asks for verify at the turn end for a tracked code change without a fresh stamp', () => {
    const dir = laneRepo();
    put(dir, 'apps/api/src/a.ts', 'export const a = 2;\n');
    expect(stopDecision(treeState(dir), false).code).toBe(2);
    commit(dir, 'code');
    expect(stopDecision(treeState(dir), false).code).toBe(2);
    verified(dir);
    expect(stopDecision(treeState(dir), false)).toEqual({ code: 0 });
  });

  it('keeps the stamp at the turn end after a rebase onto origin/main without conflicts', () => {
    const dir = laneRepo();
    put(dir, 'apps/api/src/a.ts', 'export const a = 2;\n');
    commit(dir, 'code');
    verified(dir);
    mainMovesOn(dir);
    sh(dir, 'rebase', '-q', 'origin/main');
    expect(stopDecision(treeState(dir), false)).toEqual({ code: 0 });
  });

  it('lets a push through without verify after a clean rebase of a verified change', () => {
    const dir = laneRepo();
    put(dir, 'apps/api/src/a.ts', 'export const a = 2;\n');
    commit(dir, 'code');
    verified(dir);
    mainMovesOn(dir);
    sh(dir, 'rebase', '-q', 'origin/main');
    expect(pushOf(dir)).toBe('allow');
    expect(bashDecision('git push', treeState(dir)).code).toBe(0);
  });

  it('runs verify before a push when the rebased tree is not the clean replay of the verified change', () => {
    const dir = laneRepo();
    put(dir, 'apps/api/src/a.ts', 'export const a = 2;\n');
    commit(dir, 'code');
    verified(dir);
    mainMovesOn(dir);
    sh(dir, 'rebase', '-q', 'origin/main');
    put(dir, 'apps/api/src/a.ts', 'export const a = 3;\n');
    sh(dir, 'commit', '-q', '-a', '--amend', '--no-edit');
    expect(pushOf(dir)).toBe('verify');
    expect(stopDecision(treeState(dir), false).code).toBe(2);

    const conflicted = laneRepo();
    put(conflicted, 'apps/api/src/a.ts', 'export const a = 2;\n');
    commit(conflicted, 'code');
    verified(conflicted);
    mainMovesOn(conflicted, 'apps/api/src/a.ts');
    expect(() => sh(conflicted, 'rebase', '-q', 'origin/main')).toThrow();
    put(conflicted, 'apps/api/src/a.ts', 'export const a = 2;\nexport const k = 1;\n');
    sh(conflicted, 'add', '-A');
    execFileSync('git', ['-c', 'core.editor=true', 'rebase', '--continue'], {
      cwd: conflicted,
      env: withoutRepoGitVars(process.env),
      stdio: 'ignore',
    });
    expect(pushOf(conflicted)).toBe('verify');
  });

  it('reads an old stamp with only a tree as fresh for that tree only', () => {
    let replayed = 0;
    const replay = () => {
      replayed += 1;
      return 'tree2';
    };
    expect(stampFresh('tree1', 'tree1', replay)).toBe(true);
    expect(stampFresh('tree1', 'tree2', replay)).toBe(false);
    expect(replayed).toBe(0);
    expect(stampFresh('tree1 base1', 'tree2', replay)).toBe(true);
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

  const pushed = (tree: string, isFresh: boolean) => ({ tree, fresh: isFresh });

  it('pushes without verifying again when the pushed tree is the one verify passed', () => {
    expect(prePushDecision([pushed('tree1', true)], 'tree2')).toBe('allow');
    expect(prePushDecision([], 'tree1')).toBe('allow');
  });

  it('runs verify when the stamp is stale and the working tree is what is pushed', () => {
    expect(prePushDecision([pushed('tree1', false)], 'tree1')).toBe('verify');
    expect(prePushDecision([pushed('tree1', false), pushed('tree1', false)], 'tree1')).toBe(
      'verify',
    );
  });

  it('refuses when the working tree differs from what is pushed, since verify cannot check that', () => {
    expect(prePushDecision([pushed('tree1', false)], 'tree2')).toBe('dirty');
    expect(prePushDecision([pushed('tree1', false), pushed('tree2', false)], 'tree1')).toBe(
      'dirty',
    );
  });

  it('is installed by setup unless the contributor points git at other hooks', () => {
    expect(hooksPathWanted(undefined)).toBe(true);
    expect(hooksPathWanted('.githooks')).toBe(true);
    expect(hooksPathWanted('.husky')).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('runs the hook script', () => {
    const fd = openSync(join(repoRoot, hooksPathArgs[2] ?? '', 'pre-push'), 'r');
    try {
      expect(fstatSync(fd).mode & 0o111).not.toBe(0);
      expect(readFileSync(fd, 'utf8')).toContain('scripts/agent-hook.ts pre-push');
    } finally {
      closeSync(fd);
    }
  });

  describe.skipIf(process.platform === 'win32')('the hook script launcher', () => {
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

describe('the genki.verify setting', () => {
  const staleLane = (setting?: string) => {
    const dir = laneRepo();
    put(dir, 'apps/api/src/a.ts', 'export const a = 2;\n');
    commit(dir, 'code');
    put(dir, 'apps/api/src/a.ts', 'export const a = 3;\n');
    if (setting) sh(dir, 'config', 'genki.verify', setting);
    return dir;
  };
  const lanePush = (dir: string) => [
    { localRef: 'refs/heads/lane', localSha: sh(dir, 'rev-parse', 'HEAD') },
  ];

  it('verify is on when genki.verify is unset', () => {
    const dir = staleLane();
    expect(verifyOff(dir)).toBe(false);
    expect(stopHook(dir, {}).code).toBe(2);
    expect(bashHook(dir, 'git push').code).toBe(2);
  });

  it('verify stays on for any value other than off', () => {
    expect(verifyOff(staleLane('on'))).toBe(false);
    expect(verifyOff(staleLane('false'))).toBe(false);
  });

  it('with genki.verify off the stop hook lets a stale tree end the turn', () => {
    expect(stopHook(staleLane('off'), { stop_hook_active: true })).toEqual({ code: 0 });
    expect(stopHook(staleLane('off'), {})).toEqual({ code: 0 });
  });

  it('with genki.verify off a git push command is allowed', () => {
    const dir = staleLane('off');
    expect(bashHook(dir, 'git push')).toEqual({ code: 0 });
    expect(bashHook(dir, 'gh pr create --fill')).toEqual({ code: 0 });
  });

  it('with genki.verify off the pre-push hook pushes without a stamp', () => {
    const dir = staleLane('off');
    expect(pushHook(dir, lanePush(dir))).toBe('allow');
    sh(dir, 'config', '--unset', 'genki.verify');
    expect(pushHook(dir, lanePush(dir))).toBe('dirty');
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
