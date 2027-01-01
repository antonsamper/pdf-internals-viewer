import type { SeenValues } from './seen-values';
import type { PdfDocumentInfo, PdfiumRebuild, PdfObjectRecord, PdfValue, StreamResult, XRefConflicts } from './types';

import { directPageOwner, isDirectPage } from './direct-page';
import { visibleStoredName, visibleText } from './downloads';
import { property } from './navigation';
import { plural } from './plural';
import { recoveredCatalogFallback } from './recovered-catalog';
import { seenValues } from './seen-values';

/** The mark on an action that runs a script, whatever its `/S` type. */
export const RUNS_SCRIPT = 'Runs a script';

/** What triggers a link's action or destination. */
export const LINK_TRIGGER = 'When the link is clicked';

/** Action types that run code, open files or move form data. The panel marks them so they stand out. */
const SENSITIVE_ACTIONS: Record<string, string> = {
  ImportData: 'Loads form data',
  JavaScript: RUNS_SCRIPT,
  Launch: 'Opens a file or app',
  SubmitForm: 'Sends form data',
};

/** What an action points at. `text` is a decoded value; `streamId` names a script stream to read on demand. */
export interface PdfActionTarget {
  label: string;
  text?: string;
  /** Extra decoded detail, such as a launch action's parameters. */
  detail?: string;
  /** Set when `text` is a script decoded from a string value. */
  decodedString?: boolean;
  /** Set when `text` was cut short for display. */
  truncated?: boolean;
  streamId?: string;
  /** The page a go-to destination leads to, looked up in the page tree. The file doesn't store the number. */
  page?: PdfDestinationPage;
}

export interface PdfDestinationPage {
  /** 1-based position in the page tree. */
  number: number;
  id: string;
}

export interface PdfAction {
  /** Unique within the report. */
  key: string;
  /** The event that runs the action, such as "When the document opens". */
  trigger: string;
  /** The dictionary key path the action was read from, such as `/AA /O`. */
  entry: string;
  /** Where the entry sits, such as "Page 1" or "Link annotation on page 2". */
  context: string;
  /** The indirect object whose dictionary holds the entry. */
  holderId?: string;
  /** The action's own object, when the action dictionary is indirect. */
  actionId?: string;
  /** The `/S` value, without the slash. Unset for a destination or a malformed action. */
  type?: string;
  /** Why the action is marked, such as "Runs a script". Unset for the other types. */
  sensitive?: string;
  /** The name of the bookmark that holds the action, safe to show. Empty when it has none. */
  bookmark?: string;
  /** Set when the row is a destination instead of an action: an `/OpenAction` array, or a link's or outline item's `/Dest`. */
  destination?: boolean;
  target?: PdfActionTarget;
  notes: string[];
  next: PdfAction[];
}

/** One of the document's own bookmarks, in the order readers list them. */
export interface PdfBookmark {
  /** Safe to show. Empty when the bookmark has no name. */
  name: string;
  /** How many bookmarks it is nested in. */
  level: number;
  /** The number of the page it goes to. */
  page?: number;
  /** What it does other than go to that page, or why it has none. Empty when it only goes there. */
  detail: string;
}

export interface PdfActionReport {
  actions: PdfAction[];
  bookmarks: PdfBookmark[];
  /** Why some bookmarks may be missing. */
  bookmarkNote?: string;
  /** Problems met while walking the sources, outside any one action. */
  notes: string[];
  /** The number of actions, chained ones included. Destination rows aren't counted. */
  total: number;
  /** Set when a source was only partly read or a walk limit was reached, so the list may miss actions. */
  partial?: true;
  /** Set when the list stopped at its destination limit, so it may miss links within the PDF but no actions. */
  destinationsFull?: true;
}

type Objects = Map<string, PdfObjectRecord>;
interface Resolved {
  value?: PdfValue;
  id?: string;
  note?: string;
  /** Set when an object exists but couldn't be read, as opposed to a reference to a missing object. */
  cut?: true;
}
interface Origin {
  trigger: string;
  entry: string;
  context: string;
  holderId?: string;
  allowDestination?: boolean;
  bookmark?: string;
}
/** The sources a partial-read note can be about. `pages` covers a page or its whole `/Annots` array; `annotations` covers one item in it, so many bad items can't stand in for a lost page. */
type NoteSource = 'xref' | 'catalogue' | 'scripts' | 'form' | 'pages' | 'annotations' | 'fields' | 'outline' | 'destinations' | 'walk';
/**
 * What cut the read short: an item that couldn't be read, the source's own entry (`root`) or an array of children (`array`) that
 * couldn't be read, an array the inspector cut, a depth, length or visit limit, and so on.
 */
type NoteCause =
  | 'conflict'
  | 'rebuild'
  | 'fallback'
  | 'others'
  | 'unreadable'
  | 'root'
  | 'array'
  | 'omitted'
  | 'depth'
  | 'budget'
  | 'length'
  | 'undecoded'
  | 'xfa'
  | 'none'
  | 'direct'
  | 'nodes'
  | 'uncounted'
  | 'error';
/** One partial-read note is kept per source and cause, so a crafted file can add only a fixed number of them. */
type PartialKey = `${NoteSource}:${NoteCause}`;
interface Walk {
  objects: Objects;
  /** The listed pages in order. */
  pages: string[];
  bookmarks: PdfBookmark[];
  rows: Map<string, PdfAction>;
  /** The first note for each source and cause that says the source was only partly read. They don't count towards `MAX_NOTES`. */
  partial: string[];
  partialKeys: Set<PartialKey>;
  /** Later partial-read notes that didn't fit in the `MAX_NOTES` list. */
  hiddenPartial: number;
  notes: string[];
  noted: Set<string>;
  hiddenNotes: number;
  total: number;
  /** Destination rows, kept apart from `total` so a file with many links can't push its actions out of the list. */
  destinationRows: number;
  /** Set when a `/Dest` entry was left out because the list already holds `MAX_DESTINATIONS` of them. */
  destinationsFull: boolean;
  /** Pages, annotations, action entries and tree items visited, repeats included. */
  steps: number;
  /** Sources the document has that the walk never started because it was full. */
  unread: string[];
  /** Set when one action, or the rest of its `/Next` chain, was cut short or couldn't be read. Only its own row notes it. */
  cut: boolean;
  /** The listed pages by object number. */
  pagesByObject: Map<string, PdfDestinationPage>;
  catalog?: PdfObjectRecord;
  /** Built on the first named destination, so a document without one never reads the trees. */
  destinations?: DestinationIndex;
}
interface DestinationIndex {
  /** `/Names /Dests` entries by key. The first entry for a key wins. */
  tree: Map<string, PdfValue>;
  /** Entries of the catalogue's `/Dests` dictionary by name. */
  dictionary: Map<string, PdfValue>;
  /** False when part of either source couldn't be read, so a name that isn't found may be in the unread part. */
  complete: boolean;
}
/** The action objects and `/Next` arrays above an action, and how many actions deep it is. */
interface Chain {
  ids: string[];
  depth: number;
}

/** How many top-level actions the panel shows at first, and how many more each "Show more" adds. */
export const ACTION_PAGE_SIZE = 100;

const MAX_HOPS = 8;
const MAX_CHAIN = 64;
const MAX_ACTIONS = 5000;
const MAX_DESTINATIONS = 5000;
const MAX_NOTES = 200;
const MAX_WALK = 10_000;
const MAX_NAME_TREE_DEPTH = 32;
/** Visits per walk. A shared `/Annots` array is visited once per page, so a small file can ask for millions. */
const MAX_STEPS = 500_000;
const MAX_SCRIPT_TEXT = 4096;
const MAX_TARGET_TEXT = 1000;
const MAX_LABEL_TEXT = 120;
/** Longer destination names aren't matched. Parsed strings keep their bytes only up to 4,096 bytes, and real names are short. */
const MAX_NAME_LENGTH = 1024;

const CATALOG_TRIGGERS: Record<string, string> = {
  DP: 'After the document is printed',
  DS: 'After the document is saved',
  WC: 'Before the document closes',
  WP: 'Before the document is printed',
  WS: 'Before the document is saved',
};
const PAGE_TRIGGERS: Record<string, string> = { C: 'When the page closes', O: 'When the page opens' };
// A widget annotation and its form field often share one dictionary, so the two sets are read together.
const ANNOTATION_TRIGGERS: Record<string, string> = {
  Bl: 'When it loses input focus',
  C: 'When the field value is recalculated',
  D: 'When the mouse button is pressed',
  E: 'When the pointer enters',
  F: 'When the field value is formatted',
  Fo: 'When it receives input focus',
  K: 'When a keystroke or selection changes it',
  PC: 'When its page closes',
  PI: 'When its page is no longer visible',
  PO: 'When its page opens',
  PV: 'When its page becomes visible',
  U: 'When the mouse button is released',
  V: 'When the field value is validated',
  X: 'When the pointer exits',
};

/** Looks up a PDF name in a table without reaching inherited keys such as `__proto__`. */
const lookup = <T>(table: Record<string, T>, key: string): T | undefined => {
  return Object.hasOwn(table, key) ? table[key] : undefined;
};

/**
 * What names and targets hide. Wide and no-break spaces, and variation selectors that belong to a letter, emoji or keycap, stay as written.
 * No text needs a selector after a Latin letter, where it could disguise an address.
 */
const HIDDEN_TEXT_CHARS =
  /(?![\u00a0\u202f\u3000]|(?<=(?!\p{Script=Latin})[\p{L}\p{Extended_Pictographic}])\p{Variation_Selector}|(?<=[\d#*])\ufe0f\u20e3)(?:[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\p{Cs}\u2800]|(?! )\s)/gu;
/** What a script hides. Its tabs, line breaks, wide spaces and emoji stay as written, so that it can be read. */
const HIDDEN_SCRIPT_CHARS = /(?![\t\n\r])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u2065\u{e0000}-\u{e007f}]/gu;
const visibleScript = (raw: string) => {
  return visibleText(raw, HIDDEN_SCRIPT_CHARS);
};

/** Decoded text made safe to read: hidden characters become visible, and long text is cut short. */
const displayText = (raw: string, max: number, multiline = false) => {
  const start = raw.length > max * 2 ? raw.slice(0, max * 2) : raw;
  const text = multiline ? visibleScript(start) : visibleText(start, HIDDEN_TEXT_CHARS);

  return text.length > max ? { text: `${text.slice(0, max)}…`, truncated: true } : { text };
};

const shortLabel = (raw: string | undefined) => {
  return raw ? displayText(raw, MAX_LABEL_TEXT).text : undefined;
};

/** Follows references until a direct value, noting a missing object instead of throwing. */
const resolve = (value: PdfValue | undefined, objects: Objects): Resolved => {
  let current = value;
  let id: string | undefined;

  for (let hop = 0; current?.type === 'reference'; hop++) {
    if (hop >= MAX_HOPS) {
      return { cut: true, id, note: `Reference chain from ${current.ref} R is too long to follow.` };
    }

    const record = objects.get(current.ref);

    if (!record) {
      return { id: current.ref, note: `${current.ref} R could not be resolved.` };
    }

    id = current.ref;
    current = record.value;
  }

  if (current?.type === 'raw') {
    return { cut: true, id, note: `The value could not be parsed: ${shortLabel(current.text)}` };
  }

  return { id, value: current };
};

const isDictionary = (value: PdfValue | undefined) => {
  return value?.type === 'dictionary' || value?.type === 'stream';
};

const textOf = (value: PdfValue | undefined): string | undefined => {
  if (value?.type === 'string' || value?.type === 'name') {
    return value.value;
  }

  return value?.text;
};

const resolvedText = (value: PdfValue | undefined, objects: Objects) => {
  return textOf(resolve(value, objects).value);
};

/** The file a `/F` entry names: a string, or a file specification's `/UF`, `/F` or `/Win /F`. */
const fileName = (value: PdfValue | undefined, objects: Objects): string | undefined => {
  const file = resolve(value, objects).value;

  if (!file || !isDictionary(file)) {
    return textOf(file);
  }

  const win = resolve(property(file, 'Win'), objects).value;
  const name = property(file, 'UF') ?? property(file, 'F') ?? (win && property(win, 'F'));

  return resolvedText(name, objects);
};

const labelled = (label: string, raw: string | undefined): PdfActionTarget | undefined => {
  return raw ? { label, ...displayText(raw, MAX_TARGET_TEXT) } : undefined;
};

const script = (value: PdfValue | undefined, objects: Objects): PdfActionTarget | undefined => {
  const resolved = resolve(value, objects);

  if (resolved.value?.type === 'stream') {
    return { label: 'Script', streamId: resolved.id };
  }

  if (resolved.value?.type !== 'string') {
    return undefined;
  }

  return { decodedString: true, label: 'Script', ...displayText(resolved.value.value, MAX_SCRIPT_TEXT, true) };
};

/** A launch action's file, from `/F` or `/Win`, with the Windows parameters that go with it. */
const launchTarget = (action: PdfValue, objects: Objects) => {
  const target = labelled('File', fileName(property(action, 'F') ?? property(action, 'Win'), objects));
  const win = resolve(property(action, 'Win'), objects).value;
  const parameters = win && isDictionary(win) ? resolvedText(property(win, 'P'), objects) : undefined;

  if (!target || !parameters) {
    return target;
  }

  const shown = displayText(parameters, MAX_TARGET_TEXT);

  target.detail = `Parameters: ${shown.text}${shown.truncated ? ' (truncated)' : ''}`;

  return target;
};

const SUMMARIES: Record<string, (action: PdfValue, objects: Objects) => PdfActionTarget | undefined> = {
  GoTo: (action, objects) => {
    return labelled('Destination', resolvedText(property(action, 'D'), objects));
  },
  GoToE: (action, objects) => {
    return labelled('File', fileName(property(action, 'F'), objects));
  },
  GoToR: (action, objects) => {
    return labelled('File', fileName(property(action, 'F'), objects));
  },
  Hide: (action, objects) => {
    return labelled('Annotations', resolvedText(property(action, 'T'), objects));
  },
  ImportData: (action, objects) => {
    return labelled('File', fileName(property(action, 'F'), objects));
  },
  JavaScript: (action, objects) => {
    return script(property(action, 'JS'), objects);
  },
  Launch: launchTarget,
  Named: (action, objects) => {
    return labelled('Operation', resolvedText(property(action, 'N'), objects));
  },
  // A rendition action can carry a script in /JS as well as a media clip.
  Rendition: (action, objects) => {
    return script(property(action, 'JS'), objects);
  },
  SubmitForm: (action, objects) => {
    return labelled('Submit to', fileName(property(action, 'F'), objects));
  },
  URI: (action, objects) => {
    return labelled('URI', resolvedText(property(action, 'URI'), objects));
  },
};

const MISSING_TARGET: Record<string, string> = {
  GoTo: '/D',
  GoToE: '/F',
  GoToR: '/F',
  Hide: '/T',
  ImportData: '/F',
  JavaScript: '/JS',
  Launch: '/F',
  Named: '/N',
  SubmitForm: '/F',
  URI: '/URI',
};

/** The note for an array the inspector cut short. The walk can't read the items past the cut. */
const omittedNote = (value: PdfValue | undefined, label: string) => {
  if (value?.type !== 'array' || !value.omitted) {
    return undefined;
  }

  const count = value.omitted.toLocaleString('en-US');

  return `${label}: ${count} ${value.omitted === 1 ? 'item past the inspection limit is' : 'items past the inspection limit are'} not read.`;
};

/**
 * Adds a walk note once, keeping at most `MAX_NOTES` so a damaged file cannot flood the panel.
 * Use it for problems in the file, such as an item that isn't a dictionary. A note that says part of a source
 * was not read goes through `addPartialNote` instead, so these notes can't push it out.
 */
const addNote = (walk: Walk, note: string) => {
  if (walk.noted.has(note)) {
    return;
  }

  walk.noted.add(note);
  if (walk.notes.length < MAX_NOTES) {
    walk.notes.push(note);
  } else {
    walk.hiddenNotes++;
  }
};

/**
 * Adds a note that says part of a source was not read. The first note for each source and cause is always shown.
 * Later ones take the room left in the `MAX_NOTES` list, and those that don't fit get their own count.
 */
const addPartialNote = (walk: Walk, key: PartialKey, note: string) => {
  if (walk.noted.has(note)) {
    return;
  }

  walk.noted.add(note);
  if (!walk.partialKeys.has(key)) {
    walk.partialKeys.add(key);
    walk.partial.push(note);
  } else if (walk.notes.length < MAX_NOTES) {
    walk.notes.push(note);
  } else {
    walk.hiddenPartial++;
  }
};

/** A note for a value that is missing or not the expected type: partial-read when the walk couldn't read it, a plain note otherwise. */
const addValueNote = (walk: Walk, resolved: Resolved, source: NoteSource, note: string, cause: NoteCause = 'unreadable') => {
  if (resolved.note) {
    addPartialNote(walk, `${source}:${cause}`, note);
  } else {
    addNote(walk, note);
  }
};

const blankAction = (origin: Origin, key: string, actionId?: string): PdfAction => {
  return {
    actionId,
    ...(origin.bookmark !== undefined && { bookmark: origin.bookmark }),
    context: origin.context,
    entry: origin.entry,
    holderId: origin.holderId,
    key,
    next: [],
    notes: [],
    trigger: origin.trigger,
  };
};

/** The `/S` type, its target and the notes for a well-formed action dictionary. */
const describe = (walk: Walk, action: PdfAction, value: PdfValue) => {
  const objects = walk.objects;
  const type = resolve(property(value, 'S'), objects).value;

  if (type?.type !== 'name') {
    action.notes.push(type ? 'The /S action type is not a name.' : 'The action dictionary has no /S action type.');

    return;
  }

  action.type = shortLabel(type.value);
  action.target = lookup(SUMMARIES, type.value)?.(value, objects);
  action.sensitive = lookup(SENSITIVE_ACTIONS, type.value) ?? (action.target?.label === 'Script' ? 'Runs a script' : undefined);
  const missing = lookup(MISSING_TARGET, type.value);

  if (missing && !action.target) {
    action.notes.push(`The ${missing} entry is missing or could not be read.`);
  }
};

const unexpected = (value: PdfValue | undefined, allowDestination: boolean | undefined) => {
  const found = value?.type === 'array' ? 'an array' : `a ${value?.type ?? 'missing value'}`;

  return `Expected an action dictionary${allowDestination ? ' or a destination array' : ''}, found ${found}.`;
};

const cycleNote = (id: string) => {
  return `Cycle: /Next leads back to ${id} obj, which already runs earlier in this chain. The chain stops here.`;
};

/** Fills in an action from its resolved value: a destination, a malformed value or an action dictionary and its chain. */
const readValue = (walk: Walk, action: PdfAction, value: PdfValue, origin: Origin, chain: Chain) => {
  if (origin.allowDestination && value.type === 'array') {
    // readAction counted the row as an action before it knew.
    walk.total--;
    walk.destinationRows++;
    action.destination = true;
    action.target = labelled('Destination', value.text);
    addDestinationPage(walk, action, value);
  } else if (!isDictionary(value)) {
    action.notes.push(unexpected(value, origin.allowDestination));
  } else {
    describe(walk, action, value);
    if (action.type === 'GoTo') {
      addDestinationPage(walk, action, property(value, 'D'));
    }

    readNext(walk, action, value, { depth: chain.depth + 1, ids: action.actionId ? [...chain.ids, action.actionId] : chain.ids });
  }
};

/** True once the report holds `MAX_ACTIONS` actions or the walk has used `MAX_STEPS`. Every loop over the sources stops then, so the rest of a large file isn't read. */
const isFull = (walk: Walk) => {
  return walk.total >= MAX_ACTIONS || walk.steps > MAX_STEPS;
};

/** Counts one visit. False once the walk is full, so the caller reads nothing more. */
const spend = (walk: Walk) => {
  walk.steps++;

  return !isFull(walk);
};

/** Reads one action and its `/Next` chain, or nothing once the report holds `MAX_ACTIONS` actions. */
const readAction = (walk: Walk, value: PdfValue, origin: Origin, key: string, chain: Chain): PdfAction | undefined => {
  if (!spend(walk)) {
    return undefined;
  }

  walk.total++;
  const resolved = resolve(value, walk.objects);
  // Link the action's own object only when it exists, so a missing reference offers nothing to inspect.
  const action = blankAction(origin, key, resolved.id && walk.objects.has(resolved.id) ? resolved.id : undefined);

  if (resolved.note || !resolved.value) {
    walk.cut ||= Boolean(resolved.cut);
    action.notes.push(resolved.note ?? 'The action is empty.');
  } else if (resolved.id && chain.ids.includes(resolved.id)) {
    action.notes.push(cycleNote(resolved.id));
  } else {
    readValue(walk, action, resolved.value, origin, chain);
  }

  return action;
};

/** The actions a `/Next` entry lists, and the object of an indirect `/Next` array. */
const nextItems = (next: PdfValue, objects: Objects) => {
  const resolved = resolve(next, objects);

  return resolved.value?.type === 'array' ? { arrayId: resolved.id, items: resolved.value.items } : { items: [next] };
};

/** `/Next` holds one action or an array of them, each with its own chain. */
const readNext = (walk: Walk, action: PdfAction, value: PdfValue, chain: Chain) => {
  const next = property(value, 'Next');

  if (!next) {
    return;
  }

  if (chain.depth >= MAX_CHAIN) {
    walk.cut = true;
    action.notes.push(`The /Next chain is longer than ${MAX_CHAIN} actions. Later actions are not listed.`);

    return;
  }

  const { arrayId, items } = nextItems(next, walk.objects);
  const omitted = omittedNote(resolve(next, walk.objects).value, '/Next');

  if (omitted) {
    walk.cut = true;
    action.notes.push(omitted);
  }

  // An indirect /Next array can list the action that holds it, so the array's own object counts as part of the chain.
  if (arrayId && chain.ids.includes(arrayId)) {
    return void action.notes.push(cycleNote(arrayId));
  }

  const ids = arrayId ? [...chain.ids, arrayId] : chain.ids;
  const origin = { context: action.context, entry: '/Next', holderId: action.actionId ?? action.holderId, trigger: 'Then' };

  action.next = items
    .map((item, index) => {
      return readAction(walk, item, origin, `${action.key}/Next[${index}]`, { depth: chain.depth, ids });
    })
    .filter((item): item is PdfAction => {
      return !!item;
    });
};

/** Adds a top-level row and returns it, or nothing when the walk is full or the row is already listed. */
const addAction = (walk: Walk, value: PdfValue | undefined, origin: Origin, place: string) => {
  if (!value || !spend(walk)) {
    return undefined;
  }

  const key = `${place}|${origin.entry}`;

  if (walk.rows.has(key)) {
    return undefined;
  }

  const action = readAction(walk, value, origin, key, { depth: 0, ids: [] });

  if (action) {
    walk.rows.set(key, action);
  }

  return action;
};

/** A row for an `/AA` entry that isn't a dictionary, counted like any other action. */
const addMalformedAdditional = (walk: Walk, origin: Omit<Origin, 'entry' | 'trigger'>, place: string, note: string) => {
  if (isFull(walk)) {
    return;
  }

  walk.total++;
  const row = blankAction({ ...origin, entry: '/AA', trigger: 'Additional actions' }, `${place}|/AA`);

  row.notes.push(note);
  walk.rows.set(row.key, row);
};

/** Every event in an `/AA` dictionary, labelled from `triggers` or shown by its key. */
const addAdditional = (
  walk: Walk,
  holder: PdfValue,
  origin: Omit<Origin, 'entry' | 'trigger'>,
  place: string,
  triggers: Record<string, string>
) => {
  const entry = property(holder, 'AA');

  if (!entry) {
    return;
  }

  const additional = resolve(entry, walk.objects);
  const events = additional.value;

  if (events?.type !== 'dictionary' && events?.type !== 'stream') {
    return addMalformedAdditional(walk, origin, place, additional.note ?? unexpected(events, false));
  }

  for (const { key, value } of events.entries) {
    if (isFull(walk)) {
      return;
    }

    const name = shortLabel(key);

    addAction(walk, value, { ...origin, entry: `/AA /${name}`, trigger: lookup(triggers, key) ?? `When the /${name} event fires` }, place);
  }
};

/** Notes the script source the panel doesn't list, so an empty list isn't read as "no scripts". */
const noteUnlistedScripts = (walk: Walk, catalog: PdfObjectRecord) => {
  const form = resolve(property(catalog.value, 'AcroForm'), walk.objects);

  if (form.value && isDictionary(form.value) && property(form.value, 'XFA')) {
    addPartialNote(
      walk,
      'form:xfa',
      `The form in ${form.id ?? catalog.id} obj has an /XFA entry. Scripts inside XFA forms are not listed here.`
    );
  }
};

/** True, and records the source as unread, when the document has it but the walk is already full. */
const isUnread = (walk: Walk, label: string, present: boolean) => {
  if (present && isFull(walk)) {
    walk.unread.push(label);

    return true;
  }

  return false;
};

const hasEntry = (value: PdfValue | undefined, key: string, objects: Objects) => {
  const resolved = resolve(value, objects).value;

  return !!resolved && isDictionary(resolved) && !!property(resolved, key);
};

const addCatalog = (walk: Walk, catalog: PdfObjectRecord) => {
  const origin = { context: 'Document catalogue', holderId: catalog.id };

  addAction(
    walk,
    property(catalog.value, 'OpenAction'),
    { ...origin, allowDestination: true, entry: '/OpenAction', trigger: 'When the document opens' },
    catalog.id
  );
  addAdditional(walk, catalog.value, origin, catalog.id, CATALOG_TRIGGERS);
  const names = property(catalog.value, 'Names');
  // An unreadable /Names may still hold scripts, so it counts as a source too.
  const hasScripts = !!names && (hasEntry(names, 'JavaScript', walk.objects) || !isDictionary(resolve(names, walk.objects).value));

  if (!isUnread(walk, 'document-level scripts', hasScripts)) {
    addDocumentScripts(walk, catalog);
  }

  noteUnlistedScripts(walk, catalog);
};

const subtypeOf = (value: PdfValue, objects: Objects) => {
  return shortLabel(resolvedText(property(value, 'Subtype'), objects));
};

const activationTrigger = (subtype: string | undefined) => {
  if (subtype === 'Link') {
    return LINK_TRIGGER;
  }

  if (subtype === 'Widget') {
    return 'When the widget is activated';
  }

  return 'When the annotation is activated';
};

const fieldName = (value: PdfValue, objects: Objects) => {
  return shortLabel(resolvedText(property(value, 'T'), objects));
};

/** An annotation's or form field's `/A` and `/AA`. `place` identifies a direct dictionary that has no object of its own. */
const addWidgetLike = (walk: Walk, value: PdfValue, holderId: string | undefined, place: string, context: string) => {
  const origin = { context, holderId };

  addAction(walk, property(value, 'A'), { ...origin, entry: '/A', trigger: activationTrigger(subtypeOf(value, walk.objects)) }, place);
  addAdditional(walk, value, origin, place, ANNOTATION_TRIGGERS);
};

const annotationContext = (value: PdfValue, objects: Objects, pageNumber: number) => {
  const subtype = subtypeOf(value, objects);
  const name = fieldName(value, objects);

  return `${subtype ? `${subtype} annotation` : 'Annotation'}${name ? ` (${name})` : ''} on page ${pageNumber}`;
};

const addAnnotation = (walk: Walk, page: PdfObjectRecord, pageNumber: number, item: PdfValue, index: number) => {
  if (!spend(walk)) {
    return;
  }

  const annotation = resolve(item, walk.objects);

  if (!annotation.value || !isDictionary(annotation.value)) {
    addValueNote(
      walk,
      annotation,
      'annotations',
      `Page ${pageNumber} (${page.id} obj): annotation ${index + 1} ${annotation.note ?? 'is not a dictionary'}`
    );

    return;
  }

  const place = annotation.id ?? `${page.id}/Annots[${index}]`;
  const holderId = annotation.id ?? page.id;
  const context = annotationContext(annotation.value, walk.objects, pageNumber);

  addWidgetLike(walk, annotation.value, holderId, place, context);
  // Only link annotations go to a destination through /Dest.
  if (subtypeOf(annotation.value, walk.objects) === 'Link') {
    addDirectDestination(walk, annotation.value, { context, holderId, trigger: activationTrigger('Link') }, place);
  }
};

const addAnnotations = (walk: Walk, page: PdfObjectRecord, pageNumber: number) => {
  const entry = property(page.value, 'Annots');

  if (!entry) {
    return;
  }

  const annots = resolve(entry, walk.objects);

  if (annots.value?.type !== 'array') {
    addValueNote(walk, annots, 'pages', `Page ${pageNumber} (${page.id} obj): /Annots ${annots.note ?? 'is not an array'}`);

    return;
  }

  const items = annots.value.items;
  const omitted = omittedNote(annots.value, `Page ${pageNumber} (${page.id} obj): /Annots`);

  if (omitted) {
    addPartialNote(walk, 'pages:omitted', omitted);
  }

  for (let index = 0; index < items.length && !isFull(walk); index++) {
    addAnnotation(walk, page, pageNumber, items[index], index);
  }
};

const addPage = (walk: Walk, id: string, pageNumber: number) => {
  if (!spend(walk)) {
    return;
  }

  const page = walk.objects.get(id);

  // A record sent without its properties holds a raw value, not the page dictionary.
  if (!page || !isDictionary(page.value)) {
    return addPartialNote(walk, 'pages:unreadable', `Page ${pageNumber} (${id} obj) could not be read, so its actions are not listed.`);
  }

  addAdditional(walk, page.value, { context: `Page ${pageNumber}`, holderId: id }, id, PAGE_TRIGGERS);
  addAnnotations(walk, page, pageNumber);
};

/** Notes the pages written directly in /Kids arrays once, as a file can hold thousands and each has the same problem. */
const noteDirectPages = (walk: Walk) => {
  const direct = [...walk.pagesByObject.values()].filter(({ id }) => {
    return isDirectPage(id);
  });

  if (!direct.length) {
    return;
  }

  const [{ id, number }] = direct;
  const others = direct.length - 1;

  addPartialNote(
    walk,
    'pages:direct',
    others
      ? `Page ${number} and ${plural(others, 'other page')} are written directly in the page tree, not as objects of their own, so their actions are not listed.`
      : `Page ${number} is written directly in ${directPageOwner(id)} obj, not as an object of its own, so its actions are not listed.`
  );
};

const isPageNode = (value: PdfValue, objects: Objects) => {
  const type = property(value, 'Kids') && resolve(property(value, 'Type'), objects).value;

  return type?.type === 'name' && type.value === 'Page';
};

/** How many /Type /Page dictionaries with /Kids an object holds: its own value, and ones written directly in its /Kids arrays. */
const pageNodesIn = (own: PdfValue, objects: Objects) => {
  const left = [own];
  let count = 0;

  while (left.length) {
    const value = left.pop()!;
    const kids = value.type === 'array' ? value : isDictionary(value) ? property(value, 'Kids') : undefined;

    count += isDictionary(value) && isPageNode(value, objects) ? 1 : 0;
    if (kids?.type === 'array') {
      for (const kid of kids.items) {
        if (isDictionary(kid)) {
          left.push(kid);
        }
      }
    }
  }

  return count;
};

/**
 * The same count for each object that has any. The page tree walk's own count can be higher, as it also has the ones that the display
 * values leave out, such as those nested too deep. It can be lower when the walk stopped at a limit.
 */
const pageNodeCounts = (walk: Walk, inTree: NonNullable<PdfDocumentInfo['pageNodes']>) => {
  const objects = [...walk.objects.values()];
  // Object numbers that share an offset share one value, which can be a long array.
  const seen = new Map<PdfValue, number>();
  const countIn = (value: PdfValue) => {
    const count = seen.get(value) ?? pageNodesIn(value, walk.objects);

    seen.set(value, count);

    return count;
  };

  for (const { objectNumber, value } of objects) {
    if (inTree.has(objectNumber)) {
      countIn(value);
    }
  }

  return objects.flatMap(({ id, objectNumber, value }) => {
    const treeCount = inTree.get(objectNumber);

    // A page tree root can have a /Kids that isn't an array and be listed itself.
    if (!treeCount && (seen.has(value) || walk.pagesByObject.has(String(objectNumber)))) {
      return [];
    }

    const count = Math.max(treeCount ?? 0, countIn(value));

    return count ? [{ count, id }] : [];
  });
};

/** A /Type /Page dictionary with /Kids is read as a node, as in PDFium, but another reader may show it as a page and run its actions. */
const notePageNodes = (walk: Walk, inTree: PdfDocumentInfo['pageNodes'] = new Map()) => {
  const found = pageNodeCounts(walk, inTree);
  const first = found[0]?.id;
  const count = found.reduce((total, object) => {
    return total + object.count;
  }, 0);

  if (first) {
    addPartialNote(
      walk,
      'pages:nodes',
      count > 1
        ? `${count.toLocaleString('en-US')} dictionaries with /Type /Page and /Kids, the first in ${first} obj, are not listed as pages, so their actions are not listed.`
        : `A dictionary with /Type /Page and /Kids in ${first} obj is not listed as a page, so its actions are not listed.`
    );
  }
};

const addPages = (walk: Walk, { pageNodes, uncountedPage: uncounted }: PdfDocumentInfo) => {
  if (!walk.pagesByObject.size) {
    addPartialNote(walk, 'pages:none', 'No pages were read from the page tree, so page and annotation actions are not listed. See Issues.');
  }

  if (uncounted) {
    addPartialNote(
      walk,
      'pages:uncounted',
      `At least one page in the page tree (${uncounted}) is past the page count, so Pages leaves it out and its actions are not listed.`
    );
  }

  noteDirectPages(walk);
  notePageNodes(walk, pageNodes);

  // A page listed more than once has the same actions each time, so it's read once, under its first number.
  for (const { id, number } of walk.pagesByObject.values()) {
    if (isFull(walk)) {
      break;
    }

    if (!isDirectPage(id)) {
      addPage(walk, id, number);
    }
  }
};

interface TreeItem {
  place: string;
  value: PdfValue;
  /** How many levels below a root the item sits. An outline item's siblings are on its own level. */
  depth: number;
  /** The object the item is written in, which can be an indirect array. */
  owner?: string;
  /** The nearest object that holds the item, so a direct dictionary still has an object to inspect. A visitor gets the item's own object when it has one. */
  holderId?: string;
}
/** The items of an array, and the object they're written in. */
interface Children {
  items: PdfValue[];
  /** A sibling that follows the item and its children. */
  next?: PdfValue;
  owner?: string;
}
type Visit = (value: PdfValue, id: string | undefined, place: string, item: TreeItem) => Children;

/** Visits a dictionary and places its children one level down, under its own object or its nearest one above. */
const visitChildren = (value: PdfValue, id: string | undefined, item: TreeItem, visit: Visit): TreeItem[] => {
  const base = id ?? item.place;
  const holderId = id ?? item.holderId;
  const { items, next, owner = id ?? item.owner } = visit(value, id, base, { ...item, holderId });

  return (next ? [...items, next] : items).map((child, index) => {
    return { depth: index < items.length ? item.depth + 1 : item.depth, holderId, owner, place: `${base}/${index}`, value: child };
  });
};

/** Visits one tree item and returns its children, or none when it repeats or isn't a dictionary. */
const visitItem = (walk: Walk, tree: Tree, seen: SeenValues, item: TreeItem, visit: Visit): TreeItem[] => {
  if (!spend(walk)) {
    return [];
  }

  const { place, value } = item;
  const resolved = resolve(value, walk.objects);

  if (resolved.value && seen.add(resolved.value, resolved.id ?? item.owner)) {
    addNote(
      walk,
      `${tree.label}: ${resolved.id ? `${resolved.id} obj` : 'a dictionary'} is reached more than once, so the walk stops there.`
    );

    return [];
  }

  if (!resolved.value || !isDictionary(resolved.value)) {
    addValueNote(walk, resolved, tree.source, `${tree.label}: ${resolved.note ?? `an item at ${place} is not a dictionary`}`);

    return [];
  }

  return visitChildren(resolved.value, resolved.id, item, visit);
};

/** A tree the action walk reads: the label its notes start with, and the source its partial-read notes are kept under. */
interface Tree {
  label: string;
  source: NoteSource;
}

const FIELDS_TREE: Tree = { label: 'Form fields', source: 'fields' };
const OUTLINE_TREE: Tree = { label: 'Outline', source: 'outline' };

/** Depth-first walk of a linked tree, guarding against cycles and very large trees. */
const walkTree = (walk: Walk, { items, owner }: Children, tree: Tree, visit: Visit, holderId: string) => {
  const { label } = tree;
  const seen = seenValues();
  const stack = items
    .map((value, index): TreeItem => {
      return { depth: 0, holderId, owner: owner ?? holderId, place: `${label}[${index}]`, value };
    })
    .toReversed();

  for (let steps = 0; stack.length && !isFull(walk); steps++) {
    if (steps + stack.length > MAX_WALK) {
      return addPartialNote(walk, `${tree.source}:budget`, `${label}: more than ${plural(MAX_WALK, 'item')}. Later items are not listed.`);
    }

    const children = visitItem(walk, tree, seen, stack.pop()!, visit);

    for (let index = children.length - 1; index >= 0; index--) {
      stack.push(children[index]);
    }
  }
};

const fieldItems = (walk: Walk, value: PdfValue | undefined, label: string): Children => {
  const resolved = resolve(value, walk.objects);
  const omitted = omittedNote(resolved.value, label);

  if (resolved.note) {
    addPartialNote(walk, 'fields:array', `${label} could not be read. ${resolved.note}`);
  }

  if (omitted) {
    addPartialNote(walk, 'fields:omitted', omitted);
  }

  return { items: resolved.value?.type === 'array' ? resolved.value.items : [], owner: resolved.id };
};

/** A source's entry in the catalogue as a dictionary, noting an entry that is there but couldn't be read. */
const sourceRoot = (walk: Walk, catalog: PdfObjectRecord, key: string, source: NoteSource, label: string) => {
  const resolved = resolve(property(catalog.value, key), walk.objects);

  if (resolved.note) {
    addPartialNote(walk, `${source}:root`, `${label}: the catalogue's /${key} could not be read. ${resolved.note}`);
  }

  return resolved.value && isDictionary(resolved.value) ? { id: resolved.id ?? catalog.id, value: resolved.value } : undefined;
};

const addFields = (walk: Walk, catalog: PdfObjectRecord) => {
  const form = sourceRoot(walk, catalog, 'AcroForm', 'fields', FIELDS_TREE.label);

  if (!form) {
    return;
  }

  const visit: Visit = (value, id, place) => {
    const name = fieldName(value, walk.objects);

    addWidgetLike(walk, value, id, place, name ? `Form field (${name})` : 'Form field');

    return fieldItems(walk, property(value, 'Kids'), `Form fields: /Kids in ${id ?? place}`);
  };

  walkTree(walk, fieldItems(walk, property(form.value, 'Fields'), 'Form fields: /Fields'), FIELDS_TREE, visit, form.id);
};

/** What an action a bookmark starts would do. The inspector never does it. */
const EFFECTS: Record<string, string> = {
  GoToE: 'Opens another file',
  GoToR: 'Opens another file',
  Named: 'Runs a viewer command',
  URI: 'Opens a web address',
};

const effectText = ({ sensitive, target, type = '' }: PdfAction) => {
  const effect = sensitive ?? lookup(EFFECTS, type) ?? (type ? `Has a /${type} action` : "Has an action that can't be read");

  return target?.text && !target.decodedString ? `${effect}: ${target.text}` : effect;
};

const UNREAD_NAME =
  "The name is not in the parts of /Names /Dests and the catalogue's /Dests that could be read, so its page is not resolved.";

const NO_PAGE_OBJECT = 'Its page is written directly in the page tree, so it has no object of its own to open';

const pageNumber = (row?: PdfAction) => {
  return row?.target?.page?.number;
};

/** Why a destination or go-to action gives no page. */
const lostPage = (row: PdfAction) => {
  if (pageNumber(row) || !(row.destination || row.type === 'GoTo')) {
    return [];
  }

  if (row.notes.includes(`${NO_PAGE_OBJECT}.`)) {
    return [NO_PAGE_OBJECT];
  }

  return [
    row.notes.includes(UNREAD_NAME) ? 'Its page is not in the part of the named destinations that was read' : "Its page can't be found",
  ];
};

/** What a bookmark's action would do, apart from going to the page the bookmark already gives. */
const actionEffects = (action: PdfAction, page?: number) => {
  const actionPage = pageNumber(action);
  const effects = action.type === 'GoTo' ? [] : [effectText(action)];

  if (actionPage && actionPage !== page) {
    effects.push(`Its action goes to page ${actionPage.toLocaleString('en-US')}`);
  }

  return action.next.length ? [...effects, 'Starts more actions'] : effects;
};

/** A bookmark as the row PDFium follows gives it, and what its action would do in a reader that follows the action instead. */
const readBookmark = (name: string, level: number, row?: PdfAction, action?: PdfAction): PdfBookmark => {
  const page = pageNumber(row);
  const details = [...(row ? lostPage(row) : ['Leads to no page']), ...(action ? actionEffects(action, page) : [])];

  return { detail: details.join('. '), level, name, page };
};

/** An entry's value, unless it is null, which counts as absent. Some writers put null in every outline entry they don't use. */
const present = (value: PdfValue, key: string) => {
  const entry = property(value, key);

  return entry?.type === 'null' ? undefined : entry;
};

/** Adds the rows of an outline item, and returns its action and the row PDFium follows, or nothing when the list is too full for them. */
const addBookmarkRows = (walk: Walk, value: PdfValue, origin: Omit<Origin, 'entry'>, place: string) => {
  const link = present(value, 'A');
  const direct = present(value, 'Dest');
  const added = addAction(walk, link, { ...origin, entry: '/A' }, place);
  const destination = direct && addDirectDestination(walk, value, origin, place);

  const isCut = [
    [link, added],
    [direct, destination],
  ].some(([entry, row]) => {
    return entry && !row;
  });

  // Without its rows, a bookmark would seem to lead nowhere.
  if (isCut) {
    return undefined;
  }

  // An /A that isn't a dictionary matters only when there is no /Dest.
  const action = !destination || isDictionary(resolve(link, walk.objects).value) ? added : undefined;
  // PDFium follows a /Dest that leads to an array, even one that gives no page. Otherwise it follows /A.
  const followed = direct && destinationArray(walk, direct).items ? destination : (action ?? destination);

  return { action, followed };
};

const addOutline = (walk: Walk, catalog: PdfObjectRecord) => {
  const outlines = sourceRoot(walk, catalog, 'Outlines', 'outline', OUTLINE_TREE.label);

  if (!outlines) {
    return;
  }

  const first = present(outlines.value, 'First');
  const visit: Visit = (value, id, place, { depth }) => {
    const title = visibleStoredName(resolvedText(present(value, 'Title'), walk.objects) ?? '', HIDDEN_TEXT_CHARS);
    const bookmark = title.trim() ? title : '';
    const origin = { bookmark, context: 'Outline item', holderId: id, trigger: 'When the bookmark is selected' };
    const rows = addBookmarkRows(walk, value, origin, place);
    const child = present(value, 'First');

    if (rows) {
      walk.bookmarks.push(readBookmark(bookmark, depth, rows.followed, rows.action));
    }

    // An outline item's /Next is its next sibling, not an action chain.
    return { items: child ? [child] : [], next: present(value, 'Next') };
  };

  walkTree(walk, { items: first ? [first] : [] }, OUTLINE_TREE, visit, outlines.id);
};

const SCRIPTS_LABEL = 'Document-level scripts';
const DESTINATIONS_LABEL = 'Named destinations';
const SCRIPTS_TREE: Tree = { label: SCRIPTS_LABEL, source: 'scripts' };
const DESTINATIONS_TREE: Tree = { label: DESTINATIONS_LABEL, source: 'destinations' };

/**
 * A name-tree node's `/Kids` or `/Names` array, noting an entry that is there but isn't an array.
 * `complete` is false when the entry couldn't be read or the inspector cut the array short.
 */
const nodeArray = (walk: Walk, node: PdfValue, key: string, label: string, { label: tree, source }: Tree) => {
  const entry = property(node, key);

  if (!entry) {
    return { complete: true, items: [] };
  }

  const resolved = resolve(entry, walk.objects);

  if (resolved.value?.type !== 'array') {
    addValueNote(
      walk,
      resolved,
      source,
      `${tree}: /${key} in ${label} ${resolved.note ? `could not be read. ${resolved.note}` : 'is not an array.'}`,
      'array'
    );

    return { complete: false, items: [] };
  }

  const omitted = omittedNote(resolved.value, `${tree}: /${key} in ${label}`);

  if (omitted) {
    addPartialNote(walk, `${source}:omitted`, omitted);
  }

  return { complete: !omitted, items: resolved.value.items, owner: resolved.id };
};

/**
 * Readers run every entry in the tree as a script, so the row is marked even when `/S` is missing or different.
 * A `/JS` script is shown when `/S` didn't lead to a target, and noted when `/S` led to another one.
 */
const markScript = (walk: Walk, action: PdfAction, value: PdfValue) => {
  action.sensitive ??= SENSITIVE_ACTIONS.JavaScript;
  const resolved = resolve(value, walk.objects).value;
  const js = resolved && isDictionary(resolved) ? script(property(resolved, 'JS'), walk.objects) : undefined;

  if (!js || action.target?.label === 'Script') {
    return;
  }

  if (action.target) {
    action.notes.push(
      `The /S action type is /${action.type}, not /JavaScript, and the entry also has a /JS script. Inspect it to read the script.`
    );
  } else {
    action.target = js;
  }
};

const addScript = (walk: Walk, key: PdfValue, value: PdfValue, place: string, holderId: string | undefined) => {
  const name = resolve(key, walk.objects).value;
  const label = name?.type === 'string' ? shortLabel(name.value) : undefined;
  const origin = {
    context: label ? `Document-level script (${label})` : 'Document-level script',
    entry: '/Names /JavaScript',
    holderId,
    trigger: 'When the document opens',
  };
  const action = addAction(walk, value, origin, place);

  if (!action) {
    return;
  }

  markScript(walk, action, value);
  if (name?.type !== 'string') {
    action.notes.push(`The script's name is ${name ? `a ${name.type}` : 'missing'}, not a string.`);
  }
};

/** A leaf's `/Names` array holds name and script pairs. */
const addScripts = (walk: Walk, names: PdfValue[], place: string, holderId: string | undefined, label: string) => {
  if (names.length % 2) {
    addNote(walk, `${SCRIPTS_LABEL}: /Names in ${label} has an odd number of items. The last name has no script and is skipped.`);
  }

  for (let index = 0; index + 1 < names.length && !isFull(walk); index += 2) {
    addScript(walk, names[index], names[index + 1], `${place}/Names[${index}]`, holderId);
  }
};

/** One node of the `/Names /JavaScript` tree: its scripts, then its `/Kids` unless the tree is too deep. */
const visitScriptNode = (walk: Walk, node: PdfValue, id: string | undefined, place: string, { depth, holderId }: TreeItem) => {
  const label = id ? `${id} obj` : `a node in ${holderId} obj`;

  if (!property(node, 'Names') && !property(node, 'Kids')) {
    addNote(walk, `${SCRIPTS_LABEL}: ${label} has neither /Names nor /Kids.`);
  }

  addScripts(walk, nodeArray(walk, node, 'Names', label, SCRIPTS_TREE).items, place, holderId, label);
  const kids = nodeArray(walk, node, 'Kids', label, SCRIPTS_TREE);

  if (kids.items.length && depth + 1 >= MAX_NAME_TREE_DEPTH) {
    addPartialNote(
      walk,
      'scripts:depth',
      `${SCRIPTS_LABEL}: the tree is more than ${MAX_NAME_TREE_DEPTH} levels deep, so the /Kids of ${label} are not listed.`
    );

    return { items: [] };
  }

  return kids;
};

/** Each entry in the catalogue's `/Names /JavaScript` tree, which readers run when the document opens. */
const addDocumentScripts = (walk: Walk, catalog: PdfObjectRecord) => {
  const entry = property(catalog.value, 'Names');
  const names = resolve(entry, walk.objects);

  if (entry && (!names.value || !isDictionary(names.value))) {
    addValueNote(
      walk,
      names,
      'scripts',
      `${SCRIPTS_LABEL}: the catalogue's /Names ${names.note ? `could not be read. ${names.note}` : 'is not a dictionary.'}`
    );

    return;
  }

  const tree = names.value && property(names.value, 'JavaScript');

  if (!tree) {
    return;
  }

  walkTree(
    walk,
    { items: [tree] },
    SCRIPTS_TREE,
    (node, id, place, item) => {
      return visitScriptNode(walk, node, id, place, item);
    },
    names.id ?? catalog.id
  );
};

interface DestinationResult {
  page?: PdfDestinationPage;
  note?: string;
}
interface DestinationNode {
  value: PdfValue;
  depth: number;
  /** The object the node is written in. */
  owner?: string;
}

/** The parser decodes `#xx` escapes in a name as UTF-8, so bytes that aren't UTF-8 all become this character. */
const UNDECODED = '\uFFFD';

/** Leaves out a longer key: `unmatchable` stops it being looked up, and one past `MAX_HASHED_TEXT` is slow to add. */
const addDestinationName = (index: DestinationIndex, key: string, value: PdfValue) => {
  if (key.length <= MAX_NAME_LENGTH && !index.dictionary.has(key)) {
    index.dictionary.set(key, value);
  }
};

/** The catalogue's `/Dests` dictionary, which names destinations with PDF names. */
const readDestinationDictionary = (walk: Walk, index: DestinationIndex, catalog: PdfObjectRecord) => {
  const entry = property(catalog.value, 'Dests');

  if (!entry) {
    return;
  }

  const dests = resolve(entry, walk.objects);

  if (dests.value?.type !== 'dictionary' && dests.value?.type !== 'stream') {
    index.complete = false;

    return addValueNote(
      walk,
      dests,
      'destinations',
      `${DESTINATIONS_LABEL}: the catalogue's /Dests ${dests.note ? `could not be read. ${dests.note}` : 'is not a dictionary.'}`
    );
  }

  for (const { key, value } of dests.value.entries) {
    if (key.includes(UNDECODED)) {
      index.complete = false;
      addPartialNote(
        walk,
        'destinations:undecoded',
        `${DESTINATIONS_LABEL}: the catalogue's /Dests has a name with bytes that don't decode. It is skipped.`
      );
    } else {
      addDestinationName(index, key, value);
    }
  }
};

/** A string's key in `/Names /Dests`: its bytes, so two keys that decode alike stay apart. */
const stringKey = (value: Extract<PdfValue, { type: 'string' }>) => {
  return value.bytes ?? value.value;
};

/** A key in a `/Names` array that isn't added to the index. */
type PairNote = 'long' | 'repeat' | 'type';

const notePair = (walk: Walk, note: PairNote, label: string) => {
  const names = `${DESTINATIONS_LABEL}: /Names in ${label}`;

  if (note === 'long') {
    addPartialNote(walk, 'destinations:length', `${names} has a key longer than ${plural(MAX_NAME_LENGTH, 'character')}. It is skipped.`);
  } else {
    addNote(
      walk,
      note === 'type'
        ? `${names} has a key that is not a string. It is skipped.`
        : `${names} repeats a key listed earlier. The first entry is used.`
    );
  }
};

/** Adds a pair to the index, or returns why it can't. */
const addDestinationPair = (index: DestinationIndex, key: PdfValue | undefined, destination: PdfValue): PairNote | undefined => {
  if (key?.type !== 'string') {
    index.complete = false;

    return 'type';
  }

  if (key.value.length > MAX_NAME_LENGTH) {
    index.complete = false;

    return 'long';
  }

  if (index.tree.has(stringKey(key))) {
    return 'repeat';
  }

  index.tree.set(stringKey(key), destination);
};

/**
 * A leaf's `/Names` array holds key and destination pairs. Keys must be strings. Nodes that share an offset share the array, and
 * reading it again would only find keys it added, so for a later node its notes are kept.
 */
const addDestinationPairs = (walk: Walk, index: DestinationIndex, pairs: DestinationWalk['pairs'], items: PdfValue[], label: string) => {
  if (items.length % 2) {
    addNote(walk, `${DESTINATIONS_LABEL}: /Names in ${label} has an odd number of items. The last key has no destination and is skipped.`);
  }

  const known = pairs.get(items);

  if (known) {
    for (const note of known) {
      notePair(walk, note, label);
    }

    return;
  }

  const later = new Set<PairNote>();

  pairs.set(items, later);

  for (let item = 0; item + 1 < items.length; item += 2) {
    const note = addDestinationPair(index, resolve(items[item], walk.objects).value, items[item + 1]);

    later.add(note ?? 'repeat');

    if (note) {
      notePair(walk, note, label);
    }
  }
};

/** A tree node to read, or nothing when it isn't a dictionary or was already read. */
const destinationNode = (walk: Walk, index: DestinationIndex, { owner, value }: DestinationNode, seen: SeenValues) => {
  const node = resolve(value, walk.objects);

  if (!node.value || !isDictionary(node.value)) {
    index.complete = false;
    addValueNote(walk, node, 'destinations', `${DESTINATIONS_LABEL}: ${node.note ?? 'a tree node is not a dictionary.'}`);

    return undefined;
  }

  if (seen.add(node.value, node.id ?? owner)) {
    addNote(
      walk,
      `${DESTINATIONS_LABEL}: ${node.id ? `${node.id} obj` : 'a tree node'} is reached more than once, so the walk stops there.`
    );

    return undefined;
  }

  return { id: node.id, owner: node.id ?? owner, value: node.value };
};

/** One node of the `/Names /Dests` tree: its pairs, then its `/Kids` unless the tree is too deep. */
const visitDestinationNode = (walk: Walk, index: DestinationIndex, item: DestinationNode, { pairs, seen }: DestinationWalk): Children => {
  const node = destinationNode(walk, index, item, seen);

  if (!node) {
    return { items: [] };
  }

  const label = node.id ? `${node.id} obj` : 'a tree node written inline';
  const names = nodeArray(walk, node.value, 'Names', label, DESTINATIONS_TREE);
  const kids = nodeArray(walk, node.value, 'Kids', label, DESTINATIONS_TREE);

  index.complete &&= names.complete && kids.complete;

  // Many nodes can share one /Names array. Reading it once keeps a small file from costing billions of lookups.
  if (seen.add(names.items, names.owner ?? node.owner)) {
    addNote(walk, `${DESTINATIONS_LABEL}: /Names in ${label} is an array already read, so it is skipped.`);
  } else {
    addDestinationPairs(walk, index, pairs, names.items, label);
  }

  if (kids.items.length && item.depth + 1 >= MAX_NAME_TREE_DEPTH) {
    index.complete = false;
    addPartialNote(
      walk,
      'destinations:depth',
      `${DESTINATIONS_LABEL}: the tree is more than ${MAX_NAME_TREE_DEPTH} levels deep, so the /Kids of ${label} are not read.`
    );

    return { items: [] };
  }

  return { items: kids.items, owner: kids.owner ?? node.owner };
};

/** What the destination walk has read or queued. */
interface DestinationWalk {
  /** Nodes and /Names arrays. */
  seen: SeenValues;
  /** What there is to note about each /Names array when another node that shares it is read. */
  pairs: Map<PdfValue[], Set<PairNote>>;
  queuedIds: Set<string>;
  queuedInline: SeenValues;
  /** /Kids arrays queued once, or twice with only the kids written inline in them. */
  kids: Map<PdfValue[], PdfValue[] | undefined>;
}

/**
 * The kids in an array that can still add a node or a note. Nodes that share an offset share the array, and from its third
 * reading on, each of its references is queued and noted already.
 */
const kidsToQueue = ({ kids: read }: DestinationWalk, kids: PdfValue[]) => {
  const inline = read.get(kids);

  if (!inline && read.has(kids)) {
    read.set(
      kids,
      kids.filter(({ type }) => {
        return type !== 'reference';
      })
    );
  } else if (!inline) {
    read.set(kids, undefined);
  }

  return inline ?? kids;
};

/** Pushes kids in reverse so the first is read first. A kid already queued is noted and skipped. */
const queueKids = (walk: Walk, state: DestinationWalk, stack: DestinationNode[], { items, owner }: Children, depth: number) => {
  const kids = kidsToQueue(state, items);

  for (let kid = kids.length - 1; kid >= 0; kid--) {
    const value = kids[kid];
    const isReference = value.type === 'reference';

    if (isReference ? state.queuedIds.has(value.ref) : state.queuedInline.add(value, owner)) {
      const node = isReference ? `${value.ref} obj` : 'a tree node';

      addNote(walk, `${DESTINATIONS_LABEL}: ${node} is listed in /Kids more than once, so it is read once.`);
    } else {
      if (isReference) {
        state.queuedIds.add(value.ref);
      }

      stack.push({ depth, owner, value });
    }
  }
};

/**
 * The catalogue's `/Names /Dests` tree, which names destinations with strings.
 * It has its own visit budget, so a large tree can't shorten the action list.
 */
const readDestinationTree = (walk: Walk, index: DestinationIndex, catalog: PdfObjectRecord) => {
  const entry = property(catalog.value, 'Names');
  const resolvedNames = resolve(entry, walk.objects);
  const names = resolvedNames.value;

  // The script walk notes a /Names that can't be read.
  if (entry && (!names || !isDictionary(names))) {
    index.complete = false;

    return;
  }

  const tree = names && property(names, 'Dests');
  const stack: DestinationNode[] = tree ? [{ depth: 0, owner: resolvedNames.id ?? catalog.id, value: tree }] : [];
  // A reference listed many times is queued once, so repeats can't use up the node budget.
  const state: DestinationWalk = {
    kids: new Map(),
    pairs: new Map(),
    queuedIds: new Set(),
    queuedInline: seenValues(),
    seen: seenValues(),
  };

  for (let visits = 0; stack.length; visits++) {
    if (visits + stack.length > MAX_WALK) {
      index.complete = false;

      return addPartialNote(
        walk,
        'destinations:budget',
        `${DESTINATIONS_LABEL}: more than ${plural(MAX_WALK, 'tree node')}. Later names are not read.`
      );
    }

    const item = stack.pop()!;

    queueKids(walk, state, stack, visitDestinationNode(walk, index, item, state), item.depth + 1);
  }
};

/** The named destinations, read on first use. */
const destinationIndex = (walk: Walk) => {
  if (!walk.destinations) {
    const index: DestinationIndex = { complete: !!walk.catalog, dictionary: new Map(), tree: new Map() };

    walk.destinations = index;
    if (walk.catalog) {
      readDestinationDictionary(walk, index, walk.catalog);
      readDestinationTree(walk, index, walk.catalog);
    }
  }

  return walk.destinations;
};

const objectNumberOf = (id: string) => {
  return id.split(' ')[0];
};

/** The page at a place counted from 0. The format means it for destinations in other files, but PDFium takes it here too. */
const pageAt = ({ pages }: Walk, place: number): DestinationResult | undefined => {
  const id = pages[place];

  if (!id) {
    return undefined;
  }

  return isDirectPage(id) ? { note: `${NO_PAGE_OBJECT}.` } : { page: { id, number: place + 1 } };
};

/** The page an explicit destination array starts with. */
const explicitPage = (walk: Walk, items: PdfValue[]): DestinationResult => {
  const [first] = items;
  const placed = first?.type === 'number' ? pageAt(walk, first.value) : undefined;

  if (placed) {
    return placed;
  }

  if (first?.type !== 'reference') {
    return {
      note: first
        ? `The destination starts with a ${first.type}, not a page reference, so its page is not resolved.`
        : 'The destination array is empty, so it names no page.',
    };
  }

  const page = walk.pagesByObject.get(objectNumberOf(first.ref));

  return page ? { page } : { note: `The destination's page ${first.ref} R is not one of the pages read from the page tree.` };
};

/** The array a destination leads to, or a note saying why there is none. */
interface DestinationArray {
  items?: PdfValue[];
  note?: string;
}

/** The array of a named destination's value: a destination array, or a dictionary whose `/D` holds one. */
const namedValueArray = (walk: Walk, found: PdfValue): DestinationArray => {
  const value = resolve(found, walk.objects);
  const wrapped = !!value.value && isDictionary(value.value);
  const destination = wrapped ? resolve(property(value.value!, 'D'), walk.objects) : value;

  if (destination.value?.type === 'array') {
    return { items: destination.value.items };
  }

  const kind = destination.value?.type ?? 'missing value';

  return { note: destination.note ?? `The named destination${wrapped ? "'s /D" : ''} is a ${kind}, not a destination array.` };
};

type NamedDestination = Extract<PdfValue, { type: 'string' | 'name' }>;

const isAscii = (text: string) => {
  return !/[^\p{ASCII}]/u.test(text);
};

/** Why a name can't be matched exactly, or nothing when it can. */
const unmatchable = (name: NamedDestination) => {
  if (name.value.length > MAX_NAME_LENGTH) {
    return `The name is longer than ${plural(MAX_NAME_LENGTH, 'character')}, so it is not looked up.`;
  }

  if (name.type === 'name' && name.value.includes(UNDECODED)) {
    return "The name has bytes that don't decode, so it can't be matched exactly and its page is not resolved.";
  }

  return undefined;
};

/**
 * The value a name leads to. A string is first a key in `/Names /Dests` and a name a key in the catalogue's `/Dests`.
 * Each falls back to the other source, as readers do, only when the two keys are certain to have the same bytes.
 */
const lookupName = (index: DestinationIndex, name: NamedDestination) => {
  if (name.type === 'string') {
    return index.tree.get(stringKey(name)) ?? (name.bytes === undefined ? index.dictionary.get(name.value) : undefined);
  }

  return index.dictionary.get(name.value) ?? (isAscii(name.value) ? index.tree.get(name.value) : undefined);
};

const namedArray = (walk: Walk, name: NamedDestination): DestinationArray => {
  const unmatched = unmatchable(name);

  if (unmatched) {
    return { note: unmatched };
  }

  const index = destinationIndex(walk);
  const found = lookupName(index, name);

  if (!found) {
    return {
      note: index.complete ? "The name is not in /Names /Dests or the catalogue's /Dests, so its page is not resolved." : UNREAD_NAME,
    };
  }

  return namedValueArray(walk, found);
};

const destinationArray = (walk: Walk, value: PdfValue | undefined): DestinationArray => {
  const destination = resolve(value, walk.objects).value;

  if (destination?.type === 'array') {
    return { items: destination.items };
  }

  if (destination?.type === 'string' || destination?.type === 'name') {
    return namedArray(walk, destination);
  }

  return destination ? { note: `The destination is a ${destination.type}, not an array, name or string.` } : {};
};

/** Adds the page a go-to destination leads to, or a note saying why it can't be found. */
const addDestinationPage = (walk: Walk, action: PdfAction, value: PdfValue | undefined) => {
  if (!action.target) {
    return;
  }

  const { items, note } = destinationArray(walk, value);
  const result: DestinationResult = items ? explicitPage(walk, items) : { note };

  if (result.page) {
    action.target.page = result.page;
  }

  if (result.note) {
    action.notes.push(result.note);
  }
};

/** A `/Dest` row's target and page. The destination resolves the same way as a go-to action's `/D`. */
const readDirectDestination = (walk: Walk, row: PdfAction, value: PdfValue) => {
  const resolved = resolve(value, walk.objects);

  if (resolved.id && walk.objects.has(resolved.id)) {
    row.actionId = resolved.id;
  }

  if (resolved.note || !resolved.value) {
    return void row.notes.push(resolved.note ?? 'The /Dest entry is empty.');
  }

  row.target = labelled('Destination', textOf(resolved.value));
  if (!row.target) {
    return void row.notes.push('The /Dest entry is an empty name or string, so it names no destination.');
  }

  addDestinationPage(walk, row, resolved.value);
};

/** A row for a link's or outline item's `/Dest`, which goes to a destination without an action. */
const addDirectDestination = (walk: Walk, holder: PdfValue, origin: Omit<Origin, 'entry'>, place: string) => {
  const value = property(holder, 'Dest');
  const key = `${place}|/Dest`;

  if (!value || walk.rows.has(key)) {
    return undefined;
  }

  if (walk.destinationRows >= MAX_DESTINATIONS) {
    walk.destinationsFull = true;

    return undefined;
  }

  if (!spend(walk)) {
    return undefined;
  }

  walk.destinationRows++;
  const row = blankAction({ ...origin, entry: '/Dest' }, key);

  row.destination = true;
  walk.rows.set(key, row);
  if (present(holder, 'A')) {
    row.notes.push("It also has an /A action, which the format doesn't allow alongside /Dest. Readers may follow either one.");
  }

  readDirectDestination(walk, row, value);

  return row;
};

/** The catalogue as a dictionary, or a note saying why catalogue, form and outline actions can't be read. */
const readCatalog = (walk: Walk, document: PdfDocumentInfo) => {
  const catalog = document.catalogId ? walk.objects.get(document.catalogId) : undefined;

  if (catalog && isDictionary(catalog.value)) {
    return catalog;
  }

  const reason = document.catalogId ? `The catalogue ${document.catalogId} obj could not be read` : 'The trailer names no catalogue';

  addPartialNote(walk, 'catalogue:unreadable', `${reason}, so catalogue, form field and outline actions are not listed.`);

  return undefined;
};

const walkSources = (walk: Walk, document: PdfDocumentInfo) => {
  const catalog = readCatalog(walk, document);

  walk.catalog = catalog;
  if (catalog) {
    addCatalog(walk, catalog);
  }

  // The catalogue's script tree can fill the list on its own, so later sources are named in a note instead of vanishing.
  if (!isUnread(walk, 'pages with their annotations', document.pages.length > 0)) {
    addPages(walk, document);
  }

  if (!catalog) {
    return;
  }

  if (!isUnread(walk, 'form fields', hasEntry(property(catalog.value, 'AcroForm'), 'Fields', walk.objects))) {
    addFields(walk, catalog);
  }

  if (!isUnread(walk, 'the outline', hasEntry(property(catalog.value, 'Outlines'), 'First', walk.objects))) {
    addOutline(walk, catalog);
  }
};

const NUMBER_LIST = new Intl.ListFormat('en-GB');

/** Object numbers as a short list, such as "1, 5 and 3 more". */
const numberList = (ids: string[], count: number) => {
  const shown = ids.slice(0, 5).map(objectNumberOf);
  const more = count - shown.length;

  return NUMBER_LIST.format(more ? [...shown, `${more.toLocaleString('en-US')} more`] : shown);
};

/** Object numbers for a note, such as "object number 4" or "object numbers 4 and 6". */
const objectNumbers = ({ count, ids }: { count: number; ids: string[] }) => {
  return `${count === 1 ? 'object number' : 'object numbers'} ${numberList(ids, count)}`;
};

/** Names for the main entries: an xref table, or a cross-reference stream that also carries /XRefStm. */
const conflictSources = ({ count, streamSectionCount }: XRefConflicts) => {
  if (!streamSectionCount) {
    return { main: 'The xref table', other: 'the stream', short: 'table' };
  }

  if (streamSectionCount === count) {
    return { main: 'The main cross-reference stream', other: 'the /XRefStm stream', short: 'main stream' };
  }

  return { main: 'The main cross-reference entries', other: 'the /XRefStm stream', short: 'main entries' };
};

/** Where Actions are read from when entries conflict, as a sentence without its full stop. */
const conflictSource = ({ count, streamCount }: XRefConflicts, { other, short }: ReturnType<typeof conflictSources>) => {
  if (!streamCount) {
    return `Actions are read from the objects in the ${short}`;
  }

  return streamCount === count
    ? `No object can start at the ${short} offsets, so Actions are read from the objects in ${other}`
    : `Actions are read from the ${short} where an object can start at its offset, and from ${other} otherwise`;
};

/** Which of the conflicting entries PDFium uses, as the end of the sentence that says where Actions are read from. */
const conflictPdfium = ({ count, pdfium, streamCount }: XRefConflicts, { other, short }: ReturnType<typeof conflictSources>) => {
  if (pdfium === 'rebuilt') {
    return '. PDFium rebuilds the cross-references by scanning the file instead, and may run different actions.';
  }

  if (pdfium === 'unopened') {
    return ". PDFium can't open the file, so it runs no actions. Issues says why.";
  }

  if (pdfium === 'unknown') {
    return '. The check for the entries PDFium uses is incomplete, so PDFium may run different actions. Issues says why.';
  }

  if (pdfium) {
    const read = pdfium.alike ? `which ${pdfium.count === 1 ? 'leads' : 'lead'} to the same object` : 'and may run different actions';

    return `. PDFium uses another entry for ${objectNumbers(pdfium)}, ${read}. Issues compares the entries.`;
  }

  const sameSource = streamCount === 0 || streamCount === count;
  const reader = streamCount ? `the ${short}` : other;

  return sameSource
    ? `, as PDFium does. A reader that uses ${reader} may run different actions.`
    : ', as PDFium does. Issues names the source for each number. A reader that uses the other entry may run different actions.';
};

const conflictNote = (conflicts: XRefConflicts) => {
  const sources = conflictSources(conflicts);

  return `${sources.main} and the /XRefStm cross-reference stream give different objects for ${objectNumbers(conflicts)}. ${conflictSource(conflicts, sources)}${conflictPdfium(conflicts, sources)}`;
};

/** Why PDFium reads other objects, as the start of a sentence that ends with what it reads. */
const REBUILD_CAUSE: Record<PdfiumRebuild['reason'], string> = {
  'first-entry':
    "The first in-use entry of the oldest xref table doesn't lead to its object, so PDFium rebuilds the cross-references by scanning the file",
  'freed-root':
    "PDFium keeps an entry that marks the catalogue free, as it doesn't let an in-use entry replace a free one with a higher generation, so it rebuilds the cross-references by scanning the file",
  'generation-objects': 'PDFium keeps other entries than the ones the inspector uses',
  'generation-pages':
    'PDFium keeps entries it reads before the ones the inspector uses and finds no page through the entries it has, so it rebuilds the cross-references by scanning the file',
  'generation-rebuild':
    "PDFium keeps an in-use catalogue entry it reads before the one the inspector uses, and that entry doesn't lead to the catalogue, so it rebuilds the cross-references by scanning the file",
  'generation-root': 'PDFium keeps another in-use catalogue entry than the one the inspector uses',
  'missing-root': "The catalogue's cross-reference entry doesn't lead to it, so PDFium rebuilds the cross-references by scanning the file",
  'no-pages': 'PDFium counts no pages, so it rebuilds the cross-references by scanning the file',
  'older-root': "The cross-references give the catalogue no in-use entry, but PDFium doesn't apply the entry that marks it free",
  'page-limit': "PDFium's own count of the pages is too high for it to open them, so it rebuilds the cross-references by scanning the file",
  pages: "Without the /XRefStm entries it skips, PDFium can't find any page, so it rebuilds the cross-references by scanning the file",
  root: "Without the /XRefStm entries it skips, PDFium can't find the catalogue, so it rebuilds the cross-references by scanning the file",
  'unlisted-root': 'The cross-references give the catalogue no in-use entry, so PDFium rebuilds them by scanning the file',
  'unparsed-rebuild':
    "PDFium keeps the catalogue entry of an /XRefStm stream the inspector couldn't parse, and that entry doesn't lead to the catalogue, so it rebuilds the cross-references by scanning the file",
  'unparsed-root': "PDFium takes the catalogue entry from an /XRefStm stream the inspector couldn't parse",
  'unusable-root': "The catalogue copy PDFium keeps isn't a dictionary, so it rebuilds the cross-references by scanning the file",
  'xrefstm-rebuild': "PDFium can't load an /XRefStm stream, so it rebuilds the cross-references by scanning the file",
};

/** The catalogue PDFium reads when it isn't the one the cross-reference entries give. */
const rebuildCatalogue = (rebuild: PdfiumRebuild) => {
  if (!rebuild.catalogue) {
    return [];
  }

  return [
    `${rebuild.reason === 'older-root' ? 'an older' : 'an unindexed'} copy of object ${rebuild.catalogue.split(' ')[0]}${rebuild.withoutCatalogue ? ', or nothing,' : ''} as the catalogue`,
  ];
};

/** Why PDFium has no usable catalogue, as the start of a sentence. */
const unusableCause = ({ unusableAfterRebuild }: PdfiumRebuild) => {
  if (unusableAfterRebuild === 'trailer') {
    return "The /Root of the last trailer in the file doesn't lead to a dictionary";
  }

  if (unusableAfterRebuild === 'kept') {
    return 'It may keep another copy of the object the last trailer in the file names as the catalogue, or of one that object refers to';
  }

  return `${unusableAfterRebuild ? 'It then reads' : 'That entry leads to'} a copy that isn't a dictionary`;
};

/** What PDFium does when the catalogue it ends up with isn't a dictionary. */
const unusableNote = (rebuild: PdfiumRebuild) => {
  const { count, reason, unusableCatalogue } = rebuild;
  const others = count ? `read a different object for ${objectNumbers(rebuild)} and ` : '';
  const opens =
    unusableCatalogue === 'certain'
      ? "PDFium can't open the file"
      : `PDFium may not open the file. The check is incomplete, so PDFium may also ${others}run actions that are not listed. Issues says why`;

  return `${REBUILD_CAUSE[reason]}. ${unusableCause(rebuild)}, so ${opens}. Actions are read from the cross-reference entries.`;
};

/** Says that PDFium may have kept another copy from before the rebuild that changes the catalogue, as a sentence, or nothing. */
const keptNote = ({ keptCopy }: PdfiumRebuild) => {
  return keptCopy === undefined
    ? ''
    : ` PDFium may have read another copy of object ${keptCopy} before the rebuild, and it then keeps that one, so it may read a different catalogue, or have none if it finds no dictionary there.`;
};

const NO_PAGE_NOTE: Record<NonNullable<PdfiumRebuild['noPage']>, string> = {
  empty: ' It then finds no page, and opens the file without pages.',
  limit: ' Its count is still too high after that, so it opens the file without pages.',
  possible: ' It may then find no page, and open the file without pages or not at all.',
  unopened: " It then finds no page, so it can't open the file.",
};

/** Says that PDFium finds no page after the rebuild, as a sentence, or nothing. */
const noPageNote = ({ noPage }: PdfiumRebuild) => {
  return noPage ? NO_PAGE_NOTE[noPage] : '';
};

/** Says that other objects may differ when the check is incomplete. A copy PDFium may have kept leaves that open without stopping it. */
const limitedNote = ({ keptCopy, limited }: PdfiumRebuild) => {
  return limited ? ` The check ${keptCopy === undefined ? 'stopped early' : 'is incomplete'}, so other objects may differ too.` : '';
};

/** Points to Issues, unless PDFium may only have kept another copy, which Issues gives no offset for. */
const offsetsNote = ({ keptCopy, noPage }: PdfiumRebuild, read: string[]) => {
  return read.length || (keptCopy === undefined && !noPage) ? ' Issues gives their offsets.' : '';
};

/** What PDFium reads instead of the inspector's objects, as the items of a list. */
const rebuiltReads = (rebuild: PdfiumRebuild) => {
  return [
    ...rebuildCatalogue(rebuild),
    ...(rebuild.count ? [`a different object for ${objectNumbers(rebuild)}`] : []),
    ...(rebuild.root ? [`object ${rebuild.root.split(' ')[0]} as the catalogue`] : []),
    ...(rebuild.unread ? [`no object for ${objectNumbers(rebuild.unread)}`] : []),
  ];
};

/** What PDFium reads differently after rebuilding the cross-references. The copies it reads aren't indexed, so Actions can't list their actions. */
const rebuildNote = (rebuild: PdfiumRebuild) => {
  if (rebuild.withoutCatalogue === 'certain') {
    return `${REBUILD_CAUSE[rebuild.reason]}. It then finds no catalogue and can't open the file. Actions are read from the cross-reference entries.`;
  }

  if (rebuild.unusableCatalogue) {
    return unusableNote(rebuild);
  }

  const read = rebuiltReads(rebuild);
  const noPage = noPageNote(rebuild);
  const limited = limitedNote(rebuild);

  // Without other copies to read, or when PDFium can't open the file, it runs no actions the inspector doesn't list.
  if (rebuild.noPage === 'unopened' || (rebuild.noPage === 'empty' && !read.length && !limited)) {
    return `${REBUILD_CAUSE[rebuild.reason]}.${noPage} Actions are read from the cross-reference entries.`;
  }

  const found = read.length ? ` and reads ${NUMBER_LIST.format(read)}` : '';

  if (rebuild.unread && read.length === 1) {
    return `${REBUILD_CAUSE[rebuild.reason]}${found}.${noPage}${keptNote(rebuild)} Actions are read from the cross-reference entries, so PDFium may not run every action listed.${limited} Issues gives the entries PDFium uses.`;
  }

  return (
    `${REBUILD_CAUSE[rebuild.reason]}${found}.${noPage}${keptNote(rebuild)} Actions are read from the cross-reference entries, so PDFium may run actions that are not listed.${limited} ` +
    `The objects PDFium reads aren't indexed, so Keys search doesn't find them either.${offsetsNote(rebuild, read)}`
  );
};

/** Catalogues other than the one read. A file can hold decoys that no trailer names. */
const otherCatalogues = (document: PdfDocumentInfo, objects: Objects) => {
  if (!document.catalogId) {
    return [];
  }

  return [...objects.values()]
    .filter((object) => {
      return object.kind === 'Catalog' && object.id !== document.catalogId;
    })
    .map((object) => {
      return object.id;
    });
};

/** Which catalogue Actions reads, unless the recovery fallback note already says so. */
const catalogueRead = (document: PdfDocumentInfo, fallback: string | undefined) => {
  if (fallback) {
    return '';
  }

  const source = document.recovered ? 'the /Root of the last readable trailer, as PDFium does' : "the trailer's /Root";

  return ` Actions reads ${document.catalogId} obj, ${source}.`;
};

const cataloguesNote = (document: PdfDocumentInfo, others: string[], fallback: string | undefined) => {
  const list = numberList(others, others.length);
  const one = others.length === 1;
  const unread = one ? `The other catalogue, object ${list}, is not read` : `The other catalogues, objects ${list}, are not read`;
  // Readers follow the trailer's /Root in an intact file; only a rebuilt one leaves the choice to each reader.
  const risk = document.recovered
    ? `. A reader that rebuilds the file another way may use ${one ? 'it' : 'one of them'} and run different actions.`
    : '.';

  return `This file has ${others.length + 1} catalogues.${catalogueRead(document, fallback)} ${unread}${risk}`;
};

const hiddenCount = (count: number, about: string) => {
  return `${count.toLocaleString('en-US')} more ${count === 1 ? 'note' : 'notes'}${about} ${count === 1 ? 'is' : 'are'} not shown.`;
};

/**
 * Whether the list may miss actions: the walk skipped part of a source, cut an action short or stopped at a limit.
 * Limits on destinations and the named destination trees only affect destinations and pages, so they don't count.
 */
const partlyRead = (walk: Walk) => {
  const skipped = [...walk.partialKeys].some((key) => {
    return !key.startsWith('destinations:');
  });

  return walk.cut || skipped || walk.unread.length > 0 || walk.total >= MAX_ACTIONS || walk.steps > MAX_STEPS;
};

/** Partial-read notes and where the list stopped come first, so the notes about problems in the file can't bury them. */
const reportNotes = (walk: Walk) => {
  const notes = [...walk.partial];

  if (walk.total >= MAX_ACTIONS) {
    notes.push(`The list stops at ${plural(MAX_ACTIONS, 'action')}. Later actions and destinations are not listed.`);
  }

  if (walk.destinationsFull) {
    notes.push(`The list stops at ${plural(MAX_DESTINATIONS, 'destination')}. Later /Dest entries are not listed.`);
  }

  if (walk.steps > MAX_STEPS) {
    notes.push(`The list stops after ${plural(MAX_STEPS, 'step')}. Later actions and destinations are not listed.`);
  }

  if (walk.unread.length) {
    notes.push(`The list stopped before these sources were read, so any actions in them are not listed: ${walk.unread.join(', ')}.`);
  }

  notes.push(...walk.notes);

  if (walk.hiddenPartial) {
    notes.push(hiddenCount(walk.hiddenPartial, ' about unread parts of sources'));
  }

  if (walk.hiddenNotes) {
    notes.push(hiddenCount(walk.hiddenNotes, ''));
  }

  return notes;
};

/**
 * The listed pages by object number, as PDFium ignores a reference's generation. A page listed more than once keeps its first
 * number. A page written directly in a /Kids array has no object number, so its place is its key.
 */
const pagesByObject = (pages: string[]) => {
  const listed = new Map<string, PdfDestinationPage>();

  pages.forEach((id, index) => {
    const key = isDirectPage(id) ? id : objectNumberOf(id);

    if (!listed.has(key)) {
      listed.set(key, { id, number: index + 1 });
    }
  });

  return listed;
};

const newWalk = (file: Pick<Walk, 'objects' | 'pages' | 'pagesByObject'>): Walk => {
  return {
    ...file,
    bookmarks: [],
    cut: false,
    destinationRows: 0,
    destinationsFull: false,
    hiddenNotes: 0,
    hiddenPartial: 0,
    noted: new Set(),
    notes: [],
    partial: [],
    partialKeys: new Set(),
    rows: new Map(),
    steps: 0,
    total: 0,
    unread: [],
  };
};

const stoppedNote = (error: unknown) => {
  return `The action walk stopped early: ${error instanceof Error ? error.message : String(error)}`;
};

/** Walks the outline again on its own, because a file with thousands of links reaches the limits before its bookmarks. */
const documentBookmarks = (main: Walk): Pick<PdfActionReport, 'bookmarkNote' | 'bookmarks'> => {
  const { catalog } = main;
  const walk: Walk = { ...newWalk(main), catalog };

  try {
    if (!catalog) {
      addPartialNote(walk, 'catalogue:unreadable', 'The catalogue could not be read.');
    } else if (property(catalog.value, 'Outlines')) {
      // Read apart from the outline, as a name that can't be read leaves the list of bookmarks whole.
      walk.destinations = destinationIndex(main);
      addOutline(walk, catalog);
    }
  } catch (error) {
    addPartialNote(walk, 'walk:error', stoppedNote(error));
  }

  const [bookmarkNote] = reportNotes(walk);

  return { bookmarks: walk.bookmarks, ...(bookmarkNote && { bookmarkNote }) };
};

/**
 * Every action reachable from the catalogue and its document-level scripts, pages, annotations, form fields and outline,
 * and the `/Dest` destinations of links and outline items. Nothing is run.
 */
export const documentActions = function documentActions(document: PdfDocumentInfo, objects: Objects): PdfActionReport {
  const walk = newWalk({ objects, pages: document.pages, pagesByObject: pagesByObject(document.pages) });

  if (document.xrefConflicts) {
    addPartialNote(walk, 'xref:conflict', conflictNote(document.xrefConflicts));
  }

  if (document.pdfiumRebuild) {
    addPartialNote(walk, 'xref:rebuild', rebuildNote(document.pdfiumRebuild));
  }

  if (
    document.recovered &&
    document.warnings.some((warning) => {
      return warning.startsWith('Cross-reference sections: some offsets are wrong');
    })
  ) {
    addPartialNote(
      walk,
      'xref:rebuild',
      'Some offsets in the cross-references are wrong, and the inspector found objects by scanning the file. PDFium may read fewer objects or different copies of them, so it may run actions that are not listed, or not run some that are.'
    );
  }

  const fallback = recoveredCatalogFallback(document.recoveredCatalog, document.catalogId, 'Actions');

  if (fallback) {
    addPartialNote(walk, 'catalogue:fallback', fallback);
  }

  const others = otherCatalogues(document, objects);

  if (others.length) {
    addPartialNote(walk, 'catalogue:others', cataloguesNote(document, others, fallback));
  }

  try {
    walkSources(walk, document);
  } catch (error) {
    // Keep what was read: a failure here must not hide the rest of the inspection.
    addPartialNote(walk, 'walk:error', stoppedNote(error));
  }

  return {
    actions: [...walk.rows.values()],
    notes: reportNotes(walk),
    total: walk.total,
    ...(partlyRead(walk) ? { partial: true as const } : {}),
    ...(walk.destinationsFull && { destinationsFull: true as const }),
    ...documentBookmarks(walk),
  };
};

/** Every action, chained ones included, in list order. */
export const flattenActions = function flattenActions(actions: PdfAction[]): PdfAction[] {
  return actions.flatMap((action) => {
    return [action, ...flattenActions(action.next)];
  });
};

const BYTE_ORDER_MARKS: [number[], string, string][] = [
  [[0xfe, 0xff], 'utf-16be', 'UTF-16BE'],
  [[0xff, 0xfe], 'utf-16le', 'UTF-16LE'],
  [[0xef, 0xbb, 0xbf], 'utf-8', 'UTF-8'],
];

/**
 * Script text from a decoded stream preview. A byte order mark selects UTF-16 or UTF-8; other bytes stay one character per byte.
 * Hidden characters are shown as code points. The text is only displayed, never run.
 */
export const scriptText = function scriptText(result: StreamResult): { text: string; encoding: string } {
  const bytes = result.bytes;
  const mark = BYTE_ORDER_MARKS.find(([prefix]) => {
    return prefix.every((byte, index) => {
      return bytes[index] === byte;
    });
  });

  if (!mark) {
    return { encoding: 'one character per byte', text: visibleScript(result.text) };
  }

  const [prefix, label, name] = mark;

  return { encoding: name, text: visibleScript(new TextDecoder(label).decode(bytes.subarray(prefix.length))) };
};
