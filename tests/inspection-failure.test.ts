import { describe, expect, it } from 'vitest';

import { WORKER_FAILED, inspectionFailure, workerFailure } from '../src/lib/pdf/failure';

describe('inspection failure hints', () => {
  it('explains timeouts and gives the actual processing limit', () => {
    const result = inspectionFailure('PDF operation exceeded 15 seconds. Original bytes are still available; try a smaller file.');

    expect(result.title).toBe('Inspection timed out');
    expect(result.explanation).toContain('15-second');
    expect(result.suggestion).toContain('smaller document');
  });

  it('identifies resource limits separately from invalid documents', () => {
    expect(inspectionFailure('This PDF exceeds the 100,000 object inspection limit.').title).toBe('Inspection limit reached');
    expect(inspectionFailure('Decoded stream exceeds the 32 MiB inspection limit.').title).toBe('Inspection limit reached');
  });

  it('does not blame the PDF when the parser worker fails', () => {
    for (const message of [
      WORKER_FAILED,
      workerFailure('Uncaught Error: boom'),
      workerFailure("SyntaxError: Importing binding name 'Boolean' is not found."),
      workerFailure("Failed to construct 'Worker': Script cannot be accessed from origin 'null'."),
    ]) {
      const result = inspectionFailure(message);

      expect(result.title).toBe('PDF inspection engine unavailable');
      expect(result.explanation).toContain('does not establish a problem with your PDF');
      expect(result.suggestion).toContain('Reload');
    }
  });

  it('reads parser errors that mention a worker or module as PDF errors', () => {
    for (const message of [
      'Page tree: Expected modules in /Kids.',
      'Worker dictionary has no /Type.',
      'Object 5 0: Expected a dictionary after the modules.',
      "Object 3 0: Unknown export named 'Boolean'.",
      'Failed to fetch dynamically imported module',
      'The PDF parser worker failed.',
      'PDF parser worker failed',
    ]) {
      expect(inspectionFailure(message).title).toBe('PDF structure could not be read');
    }

    expect(inspectionFailure('Unsupported security handler module').title).toBe('Encryption could not be opened');
    expect(inspectionFailure('Object walk in the workers subtree exceeds its budget.').title).toBe('Inspection limit reached');
  });

  it('reports limits for the same messages as the old pattern', () => {
    // The check before it became a scan. It backtracks quadratically, so it only sees short messages.
    const legacy = /exceeds? .*\b(limit|budget)\b/i;
    const pieces = ['exceed', 'EXCEEDS', 's', ' ', 'limit', 'Budget', 'limits', '\n', '\r', '\u2028', 'x'];
    let level = [''];
    let messages = [''];

    for (let size = 1; size <= 5; size++) {
      level = level.flatMap((prefix) => {
        return pieces.map((piece) => {
          return prefix + piece;
        });
      });

      messages = messages.concat(level);
    }

    messages.push(`${'exceed '.repeat(300)}limit`, `${'exceed '.repeat(300)}\nlimit`, `limit ${'exceeds '.repeat(300)}`);
    const differences = messages.filter((message) => {
      return (inspectionFailure(message).title === 'Inspection limit reached') !== legacy.test(message);
    });

    expect(differences).toEqual([]);
  });

  it('reads a long message that repeats "exceed" in well under a second', () => {
    const started = performance.now();
    const result = inspectionFailure(`Unknown filter: ${'exceed '.repeat(40_000)}`);

    // A backtracking `exceeds? .*limit` pattern takes about 6 seconds here.
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result.title).toBe('PDF structure could not be read');
  });

  it('only reports an encryption limitation when the parser reported one', () => {
    expect(inspectionFailure('Unsupported encryption algorithm').title).toBe('Encryption could not be opened');
    expect(inspectionFailure('Password required').suggestion).toContain('This encryption could not be processed');
  });

  it('says a damaged encrypted file failed because its object streams were still encrypted', () => {
    const result = inspectionFailure(
      "Could not recover PDF structure: no objects found. The file is encrypted, and its catalogue may be in its object stream, which recovery can't read because it reads object streams before it decrypts the file."
    );

    expect(result.title).toBe('Damaged encrypted file could not be read');
    expect(result.explanation).toContain('The file is encrypted');
    expect(result.explanation).not.toContain('could not determine whether it is encrypted');
  });

  it('preserves uncertainty for unknown, malformed, or dismissed errors', () => {
    for (const message of [undefined, 'Could not recover PDF structure: no objects found', 'Unexpected parser response.']) {
      const result = inspectionFailure(message);

      expect(result.title).toBe('PDF structure could not be read');
      expect(result.explanation).toContain('could not determine whether it is encrypted');
      expect(result.suggestion).toContain('fresh copy');
    }
  });
});
