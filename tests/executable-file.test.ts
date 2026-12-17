import { describe, expect, it } from 'vitest';

import { executableExtension } from '../src/lib/executable-file';

describe('executableExtension', () => {
  it.each([
    ['setup.exe', 'exe'],
    ['shortcut.lnk', 'lnk'],
    ['app.hta', 'hta'],
    ['page.html', 'html'],
    ['SETUP.EXE', 'exe'],
    ['invoice.pdf.exe', 'exe'],
    ['install.command', 'command'],
    ['run.sh', 'sh'],
    ['launcher.desktop', 'desktop'],
    ['drawing.svg', 'svg'],
    ['.exe', 'exe'],
  ])('flags %s', (filename, extension) => {
    expect(executableExtension(filename)).toBe(extension);
  });

  it.each(['report.txt', 'exe.txt', 'invoice.pdf', 'exe', 'setup_exe', 'attachment-7-0.bin', 'photo.png', 'notes.md'])(
    'leaves %s alone',
    (filename) => {
      expect(executableExtension(filename)).toBeUndefined();
    }
  );
});
