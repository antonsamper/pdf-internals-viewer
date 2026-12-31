import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');

/** The text of each job, by its ID. */
const jobs = new Map(
  workflow
    .slice(workflow.indexOf('\njobs:\n') + '\njobs:\n'.length)
    .split(/^(?= {2}[\w-]+:\n)/m)
    .map((job) => {
      return [job.slice(2, job.indexOf(':')), job];
    })
);

const required = /\n {4}needs: \[(.+)\]/.exec(jobs.get('passed') ?? '')?.[1]?.split(', ') ?? [];

describe('stopping a Checks run when a required job fails', () => {
  it('finds the required jobs', () => {
    expect(required).toContain('browsers');
  });

  it.each(required)('has a stop job for %s', (id) => {
    const stop = jobs.get(`stop-${id}`);

    expect(stop).toContain(`\n    needs: ${id}\n`);
    expect(stop).toContain(`needs.${id}.result == 'failure'`);
    expect(stop).toMatch(/\n {4}steps: [&*]stop-run\n/);
  });

  it('lets only the stop jobs cancel runs, and they use no actions or checkout', () => {
    const writers = [...jobs].filter(([, job]) => {
      return /^ *actions: write$/m.test(job);
    });

    expect(
      writers.map(([id]) => {
        return id;
      })
    ).toEqual(
      required.map((id) => {
        return `stop-${id}`;
      })
    );

    for (const [, job] of writers) {
      expect(job).not.toContain('uses:');
    }
  });
});
