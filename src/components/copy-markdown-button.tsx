import { Check, ClipboardCopy, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import type { ObjectMarkdownInput, StreamCopy } from '@/lib/pdf/object-markdown';
import type { PdfObjectRecord, StreamResult } from '@/lib/pdf/types';

import { Button } from '@/components/ui/button';
import { objectMarkdown } from '@/lib/pdf/object-markdown';
import { cn } from '@/lib/utils';

type ReadStream = (id: string, mode: 'raw' | 'decoded') => Promise<StreamResult>;

const readCopy = async (object: PdfObjectRecord, mode: StreamCopy['mode'], readStream: ReadStream): Promise<StreamCopy> => {
  try {
    return { mode, result: await readStream(object.id, mode) };
  } catch (reason) {
    return { error: reason instanceof Error ? reason.message : 'Could not read stream.', mode };
  }
};

/** The decoded data, plus the raw data when decoding fails, so the copy always holds the stream in some form. */
const streamCopies = async (object: PdfObjectRecord, readStream: ReadStream) => {
  if (!object.stream) {
    return [];
  }

  const decoded = await readCopy(object, 'decoded', readStream);

  return decoded.error || decoded.result?.error ? [decoded, await readCopy(object, 'raw', readStream)] : [decoded];
};

/**
 * Safari drops the click's permission to write once the handler awaits the worker, so the text goes in as a promise that the
 * clipboard waits for. Browsers without promise support in `ClipboardItem` fall back to `writeText`.
 */
const writeClipboard = async (text: Promise<string>) => {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
    try {
      const blob = text.then((value) => {
        return new Blob([value], { type: 'text/plain' });
      });

      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);

      return;
    } catch {
      // A browser may have ClipboardItem without promise values, and writeText can still work there.
    }
  }

  await navigator.clipboard.writeText(await text);
};

type CopyState = 'idle' | 'copying' | 'copied';

/** Copies the object, its relationships and its stream as Markdown. Nothing leaves the browser until the user pastes it. */
export const CopyMarkdownButton = ({ readStream, ...input }: Omit<ObjectMarkdownInput, 'streams'> & { readStream: ReadStream }) => {
  const [state, setState] = useState<CopyState>('idle');
  const [message, setMessage] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    return () => {
      clearTimeout(timer.current);
    };
  }, []);

  const copy = async () => {
    if (state === 'copying') {
      return;
    }

    clearTimeout(timer.current);
    setState('copying');
    setMessage('');

    try {
      await writeClipboard(
        streamCopies(input.object, readStream).then((streams) => {
          return objectMarkdown({ ...input, streams });
        })
      );
      setState('copied');
      setMessage('Copied as Markdown.');

      timer.current = setTimeout(() => {
        setState('idle');
        setMessage('');
      }, 1800);
    } catch {
      setState('idle');
      setMessage('Clipboard unavailable. Check browser clipboard permissions and try again.');
    }
  };

  return (
    <div className="ml-auto flex items-center gap-2">
      {/* On a narrow pane the check icon shows success, so the title row doesn't wrap and jump back. */}
      <span
        role="status"
        className={cn('text-caption text-muted-foreground', state === 'copied' && 'narrow:sr-only')}
        data-copy-markdown-status
      >
        {message}
      </span>
      <Button variant="outline" size="sm" className="text-detail narrow:min-h-11" onClick={copy}>
        {state === 'copying' && <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}
        {state === 'copied' && <Check aria-hidden="true" />}
        {state === 'idle' && <ClipboardCopy aria-hidden="true" />}
        Copy as Markdown
      </Button>
    </div>
  );
};
