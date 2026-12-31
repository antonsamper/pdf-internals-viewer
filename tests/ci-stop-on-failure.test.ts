import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
const [top = '', body = ''] = workflow.split('\njobs:\n');

/** The text of each job, by its ID. */
const jobs = new Map(
  body.split(/^(?= {2}[\w-]+:\n)/m).map((job) => {
    return [job.slice(2, job.indexOf(':')), job];
  })
);

const needs = (id: string) => {
  return /\n {4}needs: \[(.+)\]/.exec(jobs.get(id) ?? '')?.[1]?.split(', ') ?? [];
};

/** The job's own condition, not its steps'. */
const condition = (id: string) => {
  return /\n {4}if: (.+)/.exec(jobs.get(id) ?? '')?.[1];
};

const canCancelRuns = (text: string) => {
  return /^[^#\n]*(?:actions: *write|write-all)/m.test(text);
};

const long = ['check', 'browsers'];

const quick = needs('passed').filter((id) => {
  return !long.includes(id);
});

describe('stopping a Checks run when a required job fails', () => {
  it.each(long)('skips %s when a quick required job fails', (id) => {
    expect(quick).toEqual(['secrets', 'changes', 'format']);
    expect(needs(id)).toEqual(quick);
    // A condition without a status function also requires every needed job to pass.
    expect(condition(id)).toContain('needs.changes.outputs');
    expect(condition(id)).not.toMatch(/(?:always|cancelled|failure)\(\)/);
  });

  it.each(long)('stops the run when %s fails, but not when a newer push cancels it', (id) => {
    expect(jobs.get(`stop-${id}`)).toContain(`\n    needs: ${id}\n`);
    expect(condition(`stop-${id}`)).toBe(`\${{ !cancelled() && needs.${id}.result == 'failure' }}`);
    expect(jobs.get(`stop-${id}`)).toMatch(/\n {4}steps: [&*]stop-run\n/);
  });

  it('stops the other browser entries when one fails', () => {
    expect(jobs.get('browsers')).toContain('\n      fail-fast: true\n');
  });

  it('reports a cancelled run as failed', () => {
    expect(condition('passed')).toBe('always()');
    expect(jobs.get('passed')).toContain('\n      - name: Check job results\n        if: always()\n');
  });

  it('lets only the stop jobs cancel runs, and they use no actions or checkout', () => {
    const writers = [...jobs].filter(([, job]) => {
      return canCancelRuns(job);
    });

    expect(canCancelRuns(top)).toBe(false);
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
