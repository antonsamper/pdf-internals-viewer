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

const needs = (id: string) => {
  return /\n {4}needs: \[(.+)\]/.exec(jobs.get(id) ?? '')?.[1]?.split(', ') ?? [];
};

const long = ['check', 'browsers'];

const quick = needs('passed').filter((id) => {
  return !long.includes(id);
});

describe('stopping a Checks run when a required job fails', () => {
  it.each(long)('starts %s only after every quick required job, and stops the run if it fails', (id) => {
    const stop = jobs.get(`stop-${id}`);

    expect(quick).toContain('format');
    expect(needs(id)).toEqual(quick);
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
    ).toEqual(['stop-check', 'stop-browsers']);

    for (const [, job] of writers) {
      expect(job).not.toContain('uses:');
    }
  });
});
