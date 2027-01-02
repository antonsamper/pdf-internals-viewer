import type { ContentDraws, Transform } from './content-draws';
import type { PdfDocumentInfo, PdfObjectRecord, PdfValue } from './types';

import { transformed } from './content-draws';
import { namedResource, resolveValue } from './content-stream';
import { MAX_IMAGE_PAGES, MAX_INDIRECT_IMAGE_STEPS, MAX_PAGE_DRAWS } from './limits';
import { hasSubtype, resolved, resourceScopes } from './navigation';
import { pageRotations } from './page-rotation';
import { isListed } from './page-stream-check';
import { pageContentIds } from './page-text';
import { resourceKind, scopedValues } from './resource-tools';
import { timeSlice } from './time-slice';

type Objects = Map<string, PdfObjectRecord>;
export type ReadDraws = (ids: string[]) => Promise<ContentDraws>;

interface DrawnFile {
  document: Pick<PdfDocumentInfo, 'pages'>;
  objects: Objects;
  readDraws: ReadDraws;
}

interface DrawnSide {
  inches: number;
  perInch: number;
  /** The way it runs on the page as shown, so an image's own width is high when it lies on its side. */
  side: 'high' | 'wide';
}

/** The largest size an image is drawn at, as the side with the fewest pixels per inch. */
export type DrawnSize = DrawnSide & { page: number };

interface PageImages {
  /** Null for an image drawn at a size that can't be worked out. */
  sizes: Map<string, DrawnSide | null>;
  /** Images that something the walk doesn't follow can draw too. */
  unclear: Set<Set<string>>;
}

interface PageWalk extends PageImages {
  /** The resources that names in a form with these resources stand for. */
  named: (resources: PdfValue | undefined) => { resources: PdfValue | undefined };
  /** Counts a drawing. Returns false past the limit, or when the card has gone. */
  step: () => boolean;
}

/** What a page's contents or a form start with. */
interface Start {
  /** The forms being drawn. */
  forms: string[];
  matrix: Transform;
  resources: PdfValue | undefined;
}

const numberOf = (value: PdfValue | undefined, otherwise = NaN) => {
  return value?.type === 'number' ? value.value : otherwise;
};

/** The side with fewer pixels per inch, which decides how sharp the image looks, or its width when they are alike. */
const drawnSide = (image: PdfValue, [a, b, c, d]: Transform, objects: Objects): DrawnSide | null => {
  const width = Math.hypot(a, b) / 72;
  const height = Math.hypot(c, d) / 72;
  const across = numberOf(resolved(image, 'Width', objects)) / width;
  const down = numberOf(resolved(image, 'Height', objects)) / height;

  if (!(across > 0 && down > 0 && Number.isFinite(across + down))) {
    return null;
  }

  // Rounded numbers in a PDF make the two differ by less than 2%.
  const [inches, perInch, x, y] = down < across * 0.98 ? [height, down, c, d] : [width, across, a, b];

  // A side at 45° is wide, also when its numbers are rounded.
  return { inches, perInch, side: Math.abs(x) >= Math.abs(y) * 0.99 ? 'wide' : 'high' };
};

/** A form's `/Matrix`, or undefined for an array that isn't six numbers. */
const formMatrix = (form: PdfValue, objects: Objects): Transform | undefined => {
  const matrix = resolved(form, 'Matrix', objects);

  if (matrix?.type !== 'array') {
    return [1, 0, 0, 1];
  }

  const numbers = matrix.items.map((item) => {
    return numberOf(resolveValue(item, objects));
  });

  return numbers.length === 6 && numbers.every(Number.isFinite) ? (numbers.slice(0, 4) as Transform) : undefined;
};

/** What a value holds. Fonts lead to no images, except Type 3. */
const innerValues = (value: PdfValue, objects: Objects): Iterable<PdfValue> => {
  if (value.type === 'dictionary' || value.type === 'stream') {
    return scopedValues(value.entries);
  }

  const object = value.type === 'reference' && objects.get(value.ref);

  if (object && (resourceKind(object) !== 'Font' || hasSubtype(object, 'Type3'))) {
    return [object.value];
  }

  return value.type === 'array' ? value.items : [];
};

/** The objects that these resources' patterns, Type 3 fonts and soft masks lead to, or undefined past a limit. They can draw images too. */
const indirectObjects = (resources: PdfValue, objects: Objects) => {
  const seen = new Set<string>();
  const pending: PdfValue[] = ['ExtGState', 'Font', 'Pattern'].flatMap((category) => {
    return resolved(resources, category, objects) ?? [];
  });
  let steps = MAX_INDIRECT_IMAGE_STEPS;

  for (let value = pending.pop(); value; value = pending.pop()) {
    if (value.type === 'reference' && seen.has(value.ref)) {
      continue;
    }

    if (value.type === 'reference') {
      seen.add(value.ref);
    }

    for (const item of innerValues(value, objects)) {
      if (steps-- <= 0) {
        return undefined;
      }

      pending.push(item);
    }
  }

  return seen;
};

const larger = <Size extends DrawnSide>(size: Size, than: Size | null | undefined) => {
  return than && than.perInch <= size.perInch ? than : size;
};

const readers = new WeakMap<Objects, DrawnImages>();

/** The reader of an open document, kept with what it has read while the user looks at something else. */
export const drawnImagesOf = (file: DrawnFile) => {
  const images = readers.get(file.objects) ?? new DrawnImages(file);

  readers.set(file.objects, images);

  return images;
};

/** Finds how large a document's pages draw its images. Each page and each form is read once, and one page at a time. */
export class DrawnImages {
  private readonly file: DrawnFile;
  private readonly scopeOf: ReturnType<typeof resourceScopes>;
  private readonly rotationOf: ReturnType<typeof pageRotations>;
  private readonly pause = timeSlice();
  private readonly forms = new Map<string, ContentDraws>();
  private readonly indirect = new Map<PdfValue, Set<string> | undefined>();
  /** Null for a page that couldn't be read to the end. */
  private readonly pages = new Map<string, PageImages | null>();
  private turn: Promise<unknown> = Promise.resolve();
  constructor(file: DrawnFile) {
    this.file = file;
    this.scopeOf = resourceScopes(file.objects);
    this.rotationOf = pageRotations(file.objects);
  }
  /** The largest size an image is drawn at on these pages, null when they don't draw it, or undefined when that isn't known. */
  async size(image: string, available: number[], card: AbortSignal): Promise<DrawnSize | null | undefined> {
    let largest: DrawnSize | null = null;

    if (!available.length || available.length > MAX_IMAGE_PAGES) {
      return undefined;
    }

    for (const number of available) {
      const page = await this.pageImages(this.file.document.pages[number - 1], card);
      const unclear = [...(page?.unclear ?? [])].some((objects) => {
        return objects.has(image);
      });
      const size = page && !unclear ? page.sizes.get(image) : null;

      if (size === null) {
        return undefined;
      }

      largest = size ? larger({ ...size, page: number }, largest) : largest;
    }

    return largest;
  }
  /** Waits for the pages other cards asked for first, and reads nothing when the card has gone by then. */
  private pageImages(id: string, card: AbortSignal) {
    const result = this.turn.then(async () => {
      const page = this.pages.has(id) || card.aborted ? this.pages.get(id) : await this.readPage(id, card);

      if (!card.aborted) {
        this.pages.set(id, page ?? null);
      }

      return page;
    });

    this.turn = Promise.allSettled([result]);

    return result;
  }
  private async readPage(id: string, card: AbortSignal) {
    const page = this.file.objects.get(id);
    const contents = page && pageContentIds(page, this.file.objects);
    const scale = numberOf(page && resolved(page.value, 'UserUnit', this.file.objects), 1);

    if (!contents || !isListed(contents) || contents.damaged || contents.repeated || !(scale > 0)) {
      return null;
    }

    let left = MAX_PAGE_DRAWS;
    const resources = resolveValue(this.scopeOf(page)?.value, this.file.objects);
    const walk: PageWalk = {
      // PDFium looks in the page's resources when a form's own list no images or forms at all.
      named: (own) => {
        return { resources: own && resolved(own, 'XObject', this.file.objects) ? own : resources };
      },
      sizes: new Map(),
      step: () => {
        return !card.aborted && left-- > 0;
      },
      unclear: new Set(),
    };

    const draws = await this.file.readDraws(contents.ids);
    const matrix = this.shownMatrix(id, scale);

    return (await this.follow(walk, draws, { forms: [], matrix, resources })) ? walk : null;
  }
  /** Turned with the page, so that a side is called wide or high as it's shown. */
  private shownMatrix(page: string, scale: number): Transform {
    return (this.rotationOf(page) ?? 0) % 180 ? [0, scale, -scale, 0] : [scale, 0, 0, scale];
  }
  /** Adds what `draws` paints. Returns false when some of it can't be known. */
  private async follow(walk: PageWalk, draws: ContentDraws, start: Start) {
    const indirect = start.resources ? this.indirectIn(start.resources) : new Set<string>();

    if (!draws.complete || !indirect) {
      return false;
    }

    walk.unclear.add(indirect);

    for (const draw of draws.draws) {
      // oxlint-disable-next-line react-doctor/async-await-in-loop -- sequential: it must stop once the card has gone.
      await this.pause();

      if (!walk.step() || !(await this.followDraw(walk, draw, start))) {
        return false;
      }
    }

    return true;
  }
  private async followDraw(walk: PageWalk, { matrix, name }: ContentDraws['draws'][number], start: Start) {
    const found = namedResource(walk.named(start.resources), 'XObject', name, this.file.objects);
    const object = this.file.objects.get(found?.id ?? '');
    const inner = transformed(matrix, start.matrix);

    if (object && hasSubtype(object, 'Form')) {
      return this.followForm(walk, object, { ...start, matrix: inner });
    }

    if (object && hasSubtype(object, 'Image')) {
      const known = walk.sizes.get(object.id);
      const size = known === null ? null : drawnSide(object.value, inner, this.file.objects);

      walk.sizes.set(object.id, size && larger(size, known));

      return true;
    }

    // Anything else may be a form that the parser couldn't read.
    return !found;
  }
  private async followForm(walk: PageWalk, { id, value }: PdfObjectRecord, { forms, matrix, resources }: Start) {
    const own = formMatrix(value, this.file.objects);

    // A form that draws itself never ends.
    if (!own || forms.includes(id)) {
      return false;
    }

    const draws = this.forms.get(id) ?? (await this.file.readDraws([id]));

    this.forms.set(id, draws);

    return this.follow(walk, draws, {
      forms: [...forms, id],
      matrix: transformed(own, matrix),
      resources: resolved(value, 'Resources', this.file.objects) ?? resources,
    });
  }
  private indirectIn(resources: PdfValue) {
    const images = this.indirect.has(resources) ? this.indirect.get(resources) : indirectObjects(resources, this.file.objects);

    this.indirect.set(resources, images);

    return images;
  }
}
