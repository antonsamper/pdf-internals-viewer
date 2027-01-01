import type { MouseEvent } from 'react';

import type { InspectorTab } from '@/components/object-inspector';
import type { ObjectTitle } from '@/lib/object-names';
import type { EmbeddedDownload } from '@/lib/pdf/downloads';
import type { ExplorationStep } from '@/lib/pdf/exploration-trail';
import type { TextSource } from '@/lib/pdf/page-text';
import type { ResourceEntry } from '@/lib/pdf/resource-catalog';
import type { ExtractStream, PdfObjectRecord, StreamResult } from '@/lib/pdf/types';
import type { ScrollPosition } from '@/lib/scroll-restoration';
import type { ListExpansion } from '@/lib/use-list-expansion';

import { ObjectInspector } from '@/components/object-inspector';
import { pageNumberOf } from '@/lib/pdf/exploration-trail';
import { effectiveResources } from '@/lib/pdf/navigation';

/** Inspector for the selected object, aware of the page the user came from. */
export const SelectedObjectPane = ({
  attachmentGaps,
  downloadIndex,
  downloadsTruncated,
  listExpansion,
  objectMap,
  pages,
  repeatedKids,
  resourceEntries,
  scrollPositionRef,
  selected,
  tab,
  textSource,
  title,
  trail,
  extractImage,
  extractStream,
  readStream,
  onFollowLink,
  onFollowReference,
  onNavigate,
  onTabChange,
}: {
  attachmentGaps: string[];
  downloadIndex: Map<string, EmbeddedDownload[]>;
  downloadsTruncated: boolean;
  listExpansion: ListExpansion;
  objectMap: Map<string, PdfObjectRecord>;
  pages: string[] | undefined;
  repeatedKids: Int32Array | undefined;
  resourceEntries: ResourceEntry[];
  scrollPositionRef: ScrollPosition;
  selected: PdfObjectRecord;
  tab: InspectorTab;
  textSource: TextSource | null;
  title: ObjectTitle | undefined;
  trail: ExplorationStep[] | undefined;
  extractImage: (id: string) => Promise<StreamResult>;
  extractStream: ExtractStream;
  readStream: (id: string, mode: 'raw' | 'decoded') => Promise<StreamResult>;
  onFollowLink: (event: MouseEvent<HTMLElement>) => boolean;
  onFollowReference: (id: string, path?: string[]) => void;
  onNavigate: (id: string, tab?: InspectorTab, section?: undefined, page?: number) => void;
  onTabChange: (tab: InspectorTab) => void;
}) => {
  // A page in the page tree can lack /Type /Page.
  const isPage = selected.kind === 'Page' || pageNumberOf(selected.id, pages ?? []) !== undefined;

  return (
    <ObjectInspector
      onFollowLink={onFollowLink}
      object={selected}
      textMatchRanges={textSource?.id === selected.id ? textSource.ranges : undefined}
      scrollPositionRef={scrollPositionRef}
      listExpansion={listExpansion}
      tab={tab}
      title={title}
      resources={isPage ? effectiveResources(selected, objectMap) : undefined}
      onTabChange={onTabChange}
      onNavigate={onFollowReference}
      onInspect={(id) => {
        return onNavigate(id, undefined, undefined, pageNumberOf(id, pages ?? [], trail));
      }}
      objects={objectMap}
      downloadIndex={downloadIndex}
      attachmentGaps={attachmentGaps}
      downloadsTruncated={downloadsTruncated}
      pages={pages}
      repeatedKids={repeatedKids}
      resourceEntries={resourceEntries}
      trail={trail}
      readStream={readStream}
      extractStream={extractStream}
      extractImage={extractImage}
    />
  );
};
