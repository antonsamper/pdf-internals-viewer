import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type Pull = {
  base: { ref: string };
  head: { ref: string; repo: { full_name: string }; sha: string };
  merge_commit_sha: string;
  merged_at: null | string;
  number: number;
};
/** The pages of a response. A page that is `undefined` is an API error. */
type Responses = Record<string, unknown[]>;

const repository = 'antonsamper/pdf-internals-viewer';
const branch = 'PIV-341';
const parent = 'a'.repeat(40);
const tree = 'b'.repeat(40);

// #417, #441 and #459 all came from PIV-341. #441 was closed without merging.
const pull = (number: number, sha: string, mergeCommit: string, mergedAt: null | string, base = 'main'): Pull => {
  return {
    base: { ref: base },
    head: { ref: branch, repo: { full_name: repository }, sha },
    merge_commit_sha: mergeCommit,
    merged_at: mergedAt,
    number,
  };
};

const merged = pull(459, 'dfc9a80455ec20bb90534ab00c235a18d9e1414b', '64095305195d50b1539b8b39aca298e324efe622', '2026-12-17T20:00:52Z');
const closed = pull(441, '2730b2727c79c81a380641b5a42bdffb2a39e344', 'cfabc1ecdba99032c51b05015ac93a83a0a4b244', null);
const earlier = pull(417, 'fd22b3983b640a2eb85a116c7d0985053f448ba3', 'b545cff726f4ba359716298e896a93bb4afbe9fe', '2026-12-17T11:51:52Z');
const head = merged.head.sha;
const forged = pull(460, head, 'c'.repeat(40), null, 'other');

const mergedPulls = `commits/${merged.merge_commit_sha}/pulls`;
const timeline = 'issues/459/timeline?per_page=100';
const headPulls = `commits/${head}/pulls?per_page=100`;
const branchPulls = `pulls?head=antonsamper:${branch}&per_page=100&state=all`;
const search = `search/issues?per_page=100&q=repo:${repository} is:pr ${head}`;

const reusable = (): Responses => {
  return {
    [`actions/runs/7/artifacts?per_page=100`]: [
      {
        artifacts: [
          { digest: null, expired: false, id: 70, name: `tested-tree-${tree}`, workflow_run: { head_sha: head, id: 7 } },
          { digest: `sha256:${'d'.repeat(64)}`, expired: false, id: 71, name: 'site', workflow_run: { head_sha: head, id: 7 } },
        ],
      },
    ],
    [`actions/workflows/ci.yml/runs?event=pull_request&status=success&head_sha=${head}&per_page=100`]: [
      {
        workflow_runs: [
          {
            conclusion: 'success',
            created_at: '2026-12-17T19:50:00Z',
            event: 'pull_request',
            head_branch: branch,
            head_repository: { full_name: repository },
            head_sha: head,
            id: 7,
            path: '.github/workflows/ci.yml',
          },
        ],
      },
    ],
    [branchPulls]: [[merged, closed, earlier]],
    [`compare/${parent}...${head}`]: [{ behind_by: 0, status: 'ahead' }],
    [`git/commits/${head}`]: [{ tree: { sha: tree } }],
    [headPulls]: [[merged]],
    [mergedPulls]: [[merged]],
    [search]: [{ incomplete_results: false, items: [{ number: 459 }], total_count: 1 }],
    [timeline]: [[{ event: 'committed' }, { event: 'merged' }, { event: 'closed' }]],
  };
};

/** The script of the reuse step, so the tests run what CI runs. */
const stepScript = () => {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const step = workflow.slice(workflow.indexOf('\n        id: reuse\n'));
  const block = /\n {8}run: \|\n((?: {10}.*\n|\n)+)/.exec(step)?.[1];

  if (!block) {
    throw new Error('ci.yml has no reuse step with a script');
  }

  return block.replaceAll(/^ {10}/gm, '');
};

// Answers `gh api` from responses.json. An unknown request, method or option fails, as an API error does.
const fakeGh = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const args = process.argv.slice(2);
const fields = [];
let filter, path, paginate = false;
if (args.shift() !== 'api') process.exit(2);
while (args.length) {
  const arg = args.shift();
  if (arg === '--paginate') paginate = true;
  else if (arg === '-X') { if (args.shift() !== 'GET') process.exit(2); }
  else if (arg === '-f') fields.push(args.shift());
  else if (arg === '--jq') filter = args.shift();
  else if (path === undefined && !arg.startsWith('-')) path = arg;
  else process.exit(2);
}
const key = path.replace('repos/${repository}/', '') + (fields.length ? '?' + fields.sort().join('&') : '');
const pages = JSON.parse(readFileSync(process.env.RESPONSES, 'utf8'))[key] ?? [null];
for (const page of paginate ? pages : pages.slice(0, 1)) {
  if (page === null) { console.error('gh: Server Error (HTTP 502)'); process.exit(1); }
  const { status, stdout } = spawnSync('jq', ['-r', filter], { encoding: 'utf8', input: JSON.stringify(page) });
  process.stdout.write(stdout);
  if (status !== 0) process.exit(1);
}
`;

const fakeGit = `#!/bin/sh
case "$*" in
  'rev-list --parents -n 1 HEAD') echo "$GITHUB_SHA ${parent}" ;;
  'rev-parse HEAD^{tree}') echo ${tree} ;;
  *) exit 1 ;;
esac
`;

let directory = '';

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'ci-build-reuse-'));
  writeFileSync(join(directory, 'step.sh'), stepScript());

  for (const [name, source] of Object.entries({ gh: fakeGh, git: fakeGit })) {
    writeFileSync(join(directory, name), source);
    chmodSync(join(directory, name), 0o755);
  }
});

afterAll(() => {
  rmSync(directory, { force: true, recursive: true });
});

const decide = (options: string[], changes: Responses = {}) => {
  const output = join(directory, 'output');
  const responses = join(directory, 'responses.json');

  writeFileSync(output, '');
  writeFileSync(responses, JSON.stringify({ ...reusable(), ...changes }));

  const { status, stdout } = spawnSync('bash', [...options, join(directory, 'step.sh')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GITHUB_OUTPUT: output,
      GITHUB_REPOSITORY: repository,
      GITHUB_REPOSITORY_OWNER: 'antonsamper',
      GITHUB_SHA: merged.merge_commit_sha,
      PATH: `${directory}${delimiter}${process.env.PATH}`,
      RESPONSES: responses,
    },
  });

  return { log: stdout, output: readFileSync(output, 'utf8'), status };
};

// No mutant is in the workflow, and mutation testing would run these slow tests again for every static mutant.
// GitHub runs a step with no `shell` as `bash -e`, and one with `shell: bash` with the longer options.
describe.skipIf(process.env.STRYKER_MUTATOR_WORKER).each([[['-e']], [['--noprofile', '--norc', '-eo', 'pipefail']]])(
  'CI build reuse under bash %j',
  (options) => {
    it('reuses the build when other pull requests from the branch have a different head', () => {
      expect(decide(options)).toMatchObject({ output: 'reuse=true\nsite_run=7\nsite_artifact=71\n', status: 0 });
    });

    it('counts a pull request listed on two pages once', () => {
      expect(
        decide(options, {
          [branchPulls]: [
            [merged, closed],
            [merged, earlier],
          ],
        }).output
      ).toContain('reuse=true');
    });

    it.each<[string, Responses, string]>([
      [
        'a closed pull request into another branch has the same head, and only the branch list shows it',
        { [branchPulls]: [[forged, merged, closed, earlier]] },
        `the pull requests from ${branch} with head ${head} are not only #459: 459 460`,
      ],
      [
        'the other pull request is on the second page of the branch list',
        { [branchPulls]: [[merged, closed, earlier], [forged]] },
        `the pull requests from ${branch} with head ${head} are not only #459: 459 460`,
      ],
      [
        'the branch list lacks the merged pull request',
        { [branchPulls]: [[closed, earlier]] },
        `the pull requests from ${branch} with head ${head} are not only #459`,
      ],
      ['the branch list fails', { [branchPulls]: [null] }, `the pull requests from ${branch} are unavailable`],
      [
        'the branch list fails after its first page',
        { [branchPulls]: [[merged], null] },
        `the pull requests from ${branch} are unavailable`,
      ],
      [
        'the branch list is an error object',
        { [branchPulls]: [{ message: 'Not Found' }] },
        `the pull requests from ${branch} are unavailable`,
      ],
      ['the branch list is empty', { [branchPulls]: [[]] }, `the list of pull requests from ${branch} is empty or malformed`],
      [
        'a pull request in the branch list has no head commit',
        { [branchPulls]: [[merged, { head: { sha: null }, number: 460 }]] },
        `the list of pull requests from ${branch} is empty or malformed`,
      ],
      [
        'the head commit belongs to another pull request',
        { [headPulls]: [[merged, forged]] },
        `${head} belongs to pull requests other than #459`,
      ],
      [
        'the commit search finds another pull request',
        { [search]: [{ incomplete_results: false, items: [{ number: 459 }, { number: 460 }], total_count: 2 }] },
        `the commit search for ${head} did not find only #459`,
      ],
      ['the commit search fails', { [search]: [null] }, `the commit search for ${head} did not find only #459`],
      [
        'the base branch changed',
        { [timeline]: [[{ event: 'base_ref_changed' }, { event: 'merged' }]] },
        '#459 changed or lost its base branch',
      ],
      ['the timeline fails', { [timeline]: [null] }, 'the timeline of #459 is unavailable'],
    ])('runs every check when %s', (_, changes, reason) => {
      const { log, output, status } = decide(options, changes);

      expect(log).toContain(`Running every check: ${reason}`);
      expect(output).toBe('');
      expect(status).toBe(0);
    });
  }
);
