import { useEffect, useEffectEvent, useMemo, useState } from 'react';

import type { InspectorTab } from '@/components/object-inspector';
import type { ActionFilter } from '@/lib/pdf/action-kinds';
import type { EmbeddedDownload } from '@/lib/pdf/downloads';
import type { ExplorationStep } from '@/lib/pdf/exploration-trail';
import type { PdfIssue } from '@/lib/pdf/issues';
import type { ReferenceSource } from '@/lib/pdf/page-listing';
import type { ByteRange, PdfDocumentInfo, PdfObjectRecord } from '@/lib/pdf/types';

import { connectBrowserSteps, setStep } from '@/lib/browser-steps';
import { namedStep, openedName } from '@/lib/object-names';
import { directPageOwner } from '@/lib/pdf/direct-page';
import { extendExplorationTrail, pageNumberOf, referencePathOwners } from '@/lib/pdf/exploration-trail';
import { referencedPage } from '@/lib/pdf/page-listing';

import type { Section, Selection } from './types';

import { releaseOpenedView, scrollOpenedView } from './focus-targets';
import { newViewports } from './types';

const initialHistory = (): Selection[] => {
  return [{ id: null, section: 'overview', tab: 'properties' }];
};

const sameSelection = (a: Selection, b: Selection) => {
  return (
    a.id === b.id &&
    a.tab === b.tab &&
    a.section === b.section &&
    a.range?.start === b.range?.start &&
    a.range?.end === b.range?.end &&
    JSON.stringify(a.trail) === JSON.stringify(b.trail)
  );
};

interface ExplorationDeps {
  /** The attachments each object is listed for in Resources. */
  attachments: Map<string, EmbeddedDownload[]>;
  document: PdfDocumentInfo | null;
  objectMap: Map<string, PdfObjectRecord>;
  objects: PdfObjectRecord[];
  /** Reset per-visit view state; receives the section being left. */
  onArrive: (next: Selection, previousSection: Section) => void;
  setMobilePane: (pane: string) => void;
  setNotice: (notice: string | null) => void;
}

/** Issues stays beside the bytes one of its buttons selects, so its open lists and scroll position stay too. */
const keptIssues = (next: Selection, { id, section }: Selection, viewports: ReturnType<typeof newViewports>) => {
  const { inspector, issueCoverageOpen, issueDetailsOpen, issueLimit, issueListLimits } = viewports;

  return (
    !id &&
    !next.id &&
    section === 'issues' &&
    next.section === section && { inspector: { ...inspector }, issueCoverageOpen, issueDetailsOpen, issueLimit, issueListLimits }
  );
};

/** Back/forward history of what the user has inspected, plus per-visit scroll positions. */
export const useExploration = ({ attachments, document, objectMap, objects, onArrive, setMobilePane, setNotice }: ExplorationDeps) => {
  const [history, setHistory] = useState<Selection[]>(initialHistory);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [viewportHistory, setViewportHistory] = useState(() => {
    return [newViewports()];
  });
  const viewports = viewportHistory[historyIndex];
  const selection = history[historyIndex];
  const section = selection.section;
  const selected = selection.id ? objectMap.get(selection.id) : undefined;
  const selectedRange = useMemo(() => {
    return (
      selection.range ??
      (selected?.provenance.type === 'file'
        ? selected.provenance.range
        : selected?.provenance.type === 'decoded'
          ? selected.provenance.containerRange
          : undefined)
    );
  }, [selection.range, selected]);
  // The object those bytes hold. For an object inside an object stream that is the stream, since the range is the stream's.
  const rangeObject = selection.range
    ? undefined
    : selected?.provenance.type === 'decoded'
      ? selected.provenance.containerId
      : selected?.id;

  const { title, trail: shownTrail } = useMemo(() => {
    const lookup = { attachments, objects: objectMap, pages: document?.pages ?? [] };

    return {
      title: selection.id === null ? undefined : openedName(selection.id, { ...lookup, trail: selection.trail }),
      trail: selection.trail?.map((step) => {
        return namedStep(step, lookup);
      }),
    };
  }, [attachments, document, objectMap, selection.id, selection.trail]);

  /** A trail step for an object. A page listed more than once takes the number it has on `trail`. */
  const objectStep = (id: string, trail?: Pick<ExplorationStep, 'id' | 'page'>[]): ExplorationStep => {
    const page = pageNumberOf(id, document?.pages ?? [], trail);

    return page ? { id, label: `Page ${page}`, page } : { id, label: `${id} obj` };
  };

  /** The number a reference at `path` in `source` opens a page under. */
  const pageOf = (id: string, source: ReferenceSource, path: string[] = []) => {
    return referencedPage(id, source, path, {
      objects: objectMap,
      pages: document?.pages ?? [],
      repeatedKids: document?.repeatedKids,
      trail: selection.trail,
    });
  };

  /** `actionFilter` is what a visit to Actions starts narrowed to. Another choice than the one showing is a step of its own. */
  const visit = (next: Selection, actionFilter?: ActionFilter) => {
    onArrive(next, section);
    const filter = actionFilter ?? viewports.actionFilter;

    if (sameSelection(selection, next) && filter === viewports.actionFilter) {
      return;
    }

    const entry = { ...newViewports(), ...keptIssues(next, selection, viewports), ...(actionFilter && { actionFilter }) };

    // Changing section or byte range keeps the same object in the inspector, so its expanded lists and scroll position carry over.
    if (next.id && next.id === selection.id) {
      const lists = viewports.inspectorLists;

      entry.inspectorLists = {
        arrays: new Map(lists.arrays),
        downloads: new Map(lists.downloads),
        objectViewScroll: { ...lists.objectViewScroll },
        pages: new Map(lists.pages),
        warnings: lists.warnings,
        warningsScroll: { ...lists.warningsScroll },
      };
    }

    // The same view stays on the page, so its download notices do too. Without an object, that is the section's own view.
    if (next.id === selection.id && (next.id || next.section === section)) {
      entry.downloadNotices = viewports.downloadNotices;
      entry.actionFilter = filter;
    }

    setViewportHistory(viewportHistory.slice(0, historyIndex + 1).concat(entry));
    setHistory(history.slice(0, historyIndex + 1).concat(next));
    setHistoryIndex(historyIndex + 1);
    setStep(historyIndex + 1, true);
  };

  const followReference = (id: string, referencePath?: string[]) => {
    if (!objectMap.has(id)) {
      setNotice(`Reference ${id} R has no available object in the current object set.`);

      return;
    }

    const source = selected ? objectStep(selected.id) : { id: null, label: section === 'structure' ? 'Trailer' : 'Document' };
    const value = selected?.value ?? document!.trailer;
    const trail = extendExplorationTrail(
      selection.trail ?? [],
      source,
      objectStep(id, [{ id, page: pageOf(id, { id: source.id, value }, referencePath) }]),
      referencePath,
      referencePathOwners(value, referencePath ?? [], objectMap, source.id)
    );

    visit({ id, section, tab: 'properties', trail });
    setMobilePane('inspector');
  };

  /** The object already open keeps its trail, unless it's a page opened under another number. */
  const navigationTrail = (id: string, page?: number) => {
    const samePage = page === undefined || page === objectStep(id, selection.trail).page;

    return id === selected?.id && samePage && selection.trail ? selection.trail : [objectStep(id, [{ id, page }])];
  };

  /** `page` is the number to open a page under, for one the page tree lists more than once. */
  const navigate = (id: string | null, tab: InspectorTab = 'properties', nextSection: Section = section, page?: number) => {
    if (id && !objectMap.has(id)) {
      const owner = directPageOwner(id);

      setNotice(
        owner
          ? `This page is written directly in ${owner} obj, so it has no object of its own to open.`
          : `Reference ${id} R has no available object in the current object set.`
      );

      return;
    }

    visit({
      id,
      section: nextSection,
      tab,
      trail: id ? navigationTrail(id, page) : undefined,
    });
    setMobilePane('inspector');
  };

  const selectRange = (range: ByteRange, message?: string) => {
    visit({ ...selection, notice: message, range });
    setMobilePane('bytes');
  };

  const travelTo = (index: number) => {
    const next = history[index];

    onArrive(next, section);
    setHistoryIndex(index);
    setMobilePane(next.range ? 'bytes' : 'inspector');
    setStep(index);
  };

  const onBrowserTravel = useEffectEvent(travelTo);

  useEffect(() => {
    connectBrowserSteps((index) => {
      releaseOpenedView();
      onBrowserTravel(index);

      // The step can remove the control that had focus, and Page Down would then have nothing to scroll. React renders it first.
      queueMicrotask(() => {
        scrollOpenedView(false);
      });
    });
  }, []);

  const selectByte = (offset: number) => {
    const object = objects.find((candidate) => {
      return candidate.provenance.type === 'file' && offset >= candidate.provenance.range.start && offset < candidate.provenance.range.end;
    });

    if (object) {
      navigate(object.id);
    } else {
      selectRange({ end: offset + 1, start: offset }, `Byte 0x${offset.toString(16).toUpperCase()} has no known containing object.`);
    }
  };

  const showActions = (filter: ActionFilter) => {
    visit({ id: null, section: 'actions', tab: 'properties' }, filter);
    setMobilePane('inspector');
  };

  const chooseSection = (next: Section) => {
    if (next === 'pages' || next === 'objects') {
      // The explorer lists these, so a small screen stays on it. The inspector has the summary.
      visit({ id: null, section: next, tab: 'properties' });
    } else if (next === 'actions') {
      showActions('all');
    } else if (next !== 'catalog') {
      navigate(null, 'properties', next);
    } else if (document?.catalogId) {
      navigate(document.catalogId, 'properties', next);
    } else {
      visit({ ...selection, section: next });
    }
  };

  const selectTrailStep = (index: number) => {
    const trail = selection.trail!;

    visit({
      id: trail[index].id,
      section,
      tab: 'properties',
      trail: trail.slice(0, index + 1),
    });
    setMobilePane('inspector');
  };

  return {
    canGoBack: historyIndex > 0,
    canGoForward: historyIndex < history.length - 1,
    chooseSection,
    followReference,
    navigate,
    objectStep,
    pageOf,
    rangeObject,
    reset: () => {
      setHistory(initialHistory());
      setHistoryIndex(0);
      setViewportHistory([newViewports()]);
      setStep(0, true);
    },
    section,
    selectByte,
    selectRange,
    selectTrailStep,
    selected,
    selectedRange,
    selection,
    showActions,
    /** Shows the place in the file where an object should be, or the file structure when it isn't known. */
    showIssuePlace: (place: PdfIssue['place']) => {
      if (place) {
        selectRange({ end: place.offset + 1, start: place.offset }, `Object ${place.id} should be here. It couldn’t be read.`);
      } else {
        chooseSection('structure');
      }
    },
    /** What the selected object is headed with. */
    title,
    /** The selection's trail, with the names to show. */
    trail: shownTrail,
    travel: (direction: number) => {
      travelTo(Math.max(0, Math.min(history.length - 1, historyIndex + direction)));
    },
    updateViewports: (patch: Partial<ReturnType<typeof newViewports>>) => {
      return setViewportHistory((entries) => {
        return entries.map((entry, index) => {
          return index === historyIndex ? { ...entry, ...patch } : entry;
        });
      });
    },
    viewports,
    visit,
  };
};
