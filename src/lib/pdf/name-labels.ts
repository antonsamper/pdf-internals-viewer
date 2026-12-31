import { visibleStoredName } from './downloads';

// Dictionary keys come from the document, so these tables are Maps: a plain object would answer `/__proto__` or `/toString`
// with an inherited property.

const KEY_EXPLANATIONS = new Map<string, string>([
  ['Contents', 'Drawing instructions used to construct this page. May point to one stream or an array of streams.'],
  ['Filter', 'The decoding filters applied to this stream, in the order needed to decode it.'],
  ['Font', 'Named font resources used by content streams.'],
  ['Kids', 'Child nodes in the page tree. References may lead to pages or intermediate nodes.'],
  ['Length', 'The stored length of the stream data, in bytes. May be an indirect reference.'],
  ['MediaBox', 'The page boundary rectangle, measured in PDF user-space units.'],
  ['Pages', 'The root of the page tree.'],
  ['Parent', 'The parent node in the page tree. Page attributes may be inherited from ancestors.'],
  ['Prev', 'The original byte offset of the preceding cross-reference section.'],
  ['Resources', 'Fonts, images, and other named resources available to this page or form.'],
  ['Root', 'The document catalogue: the starting point for exploring the logical document.'],
  ['Type', 'The kind of object this dictionary describes.'],
  ['XObject', 'Named external objects, such as images and reusable form content.'],
]);

const CONNECTION_LABELS = new Map<string, string>([
  ['Annots', 'Annotations'],
  ['ColorSpace', 'Colour spaces'],
  ['Contents', 'Content streams'],
  ['ExtGState', 'Graphics states'],
  ['Font', 'Fonts'],
  ['Pattern', 'Patterns'],
  ['Resources', 'Resources'],
  ['Shading', 'Shadings'],
  ['XObject', 'Images & forms'],
]);

/** The explanation of a common dictionary key, given without its slash. */
export const keyExplanation = (name: string): string | undefined => {
  return KEY_EXPLANATIONS.get(name);
};

/**
 * A page-tree row for the key `name`, given without its slash: a plain-language label first for the common ones. A `resource`, such as a
 * font, can have one of those keys as its own name.
 */
export const connectionLabel = (name: string, resource = false) => {
  const label = resource ? undefined : CONNECTION_LABELS.get(name);

  return label ? `${label} · /${name}` : `/${visibleStoredName(name)}`;
};
