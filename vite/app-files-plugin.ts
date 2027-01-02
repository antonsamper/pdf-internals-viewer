import type { Plugin, Rolldown } from 'vite';

/** The preview, the page-text search, and what the PDFium engine imports each time it starts. */
const PARTS = /^(?:pdf-preview|page-text-search|library|wasm-url|noto-.*)$/;
const PART_COUNT = 8;
const PLACEHOLDER = 'globalThis.__APP_FILES__';

/** Gives `src/lib/app-files.ts` the names of the files it downloads, which are known only once the app is built. */
export const appFiles = (): Plugin => {
  return {
    generateBundle(_, bundle) {
      const chunks = Object.values(bundle).filter((output): output is Rolldown.OutputChunk => {
        return output.type === 'chunk';
      });
      const app = chunks.find(({ code }) => {
        return code.includes(PLACEHOLDER);
      });

      // The prerendered pages are built without the app.
      if (!app) {
        return;
      }

      const parts = chunks.filter(({ name }) => {
        return PARTS.test(name);
      });

      // An update of the engine or of Vite can rename a part, and trying again could then fail until a reload.
      if (parts.length !== PART_COUNT) {
        this.error(
          `Expected ${PART_COUNT} parts of the app that load later, found ${parts.length}. See PARTS in vite/app-files-plugin.ts.`
        );
      }

      const files = new Set(
        parts.flatMap(({ fileName, imports }) => {
          return [fileName, ...imports];
        })
      );

      files.delete(app.fileName);

      app.code = app.code.replace(PLACEHOLDER, () => {
        return JSON.stringify([...files]);
      });
    },
    name: 'app-files',
  };
};
