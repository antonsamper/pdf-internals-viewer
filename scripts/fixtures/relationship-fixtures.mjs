import { classicPdf } from './pdf-fixtures.mjs';

const FIRST_PAGE = 10;

/**
 * One `/Pages` node (object 2) that lists `kids` pages, from object 10 on. `repeated` page numbers, counted from 0, are listed
 * again after the others. `annotations` adds an array of that many references to object 3 to each page.
 */
export const wideKidsPdf = (kids, { annotations = 0, repeated = [] } = {}) => {
    const pages = Array.from({ length: kids }, (_, index) => { return index; });
    const listed = [...pages, ...repeated].map((index) => { return `${FIRST_PAGE + index} 0 R`; });
    const annots = annotations ? ` /Annots [${'3 0 R '.repeat(annotations)}]` : '';

    return classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, `<< /Type /Pages /Kids [${listed.join(' ')}] /Count ${listed.length} >>`],
        [3, '<< /Type /Annot /Subtype /Text /Rect [0 0 10 10] /Contents (Shared note) >>'],
        ...pages.map((index) => {
            return [FIRST_PAGE + index, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]${annots} >>`];
        }),
    ]);
};
