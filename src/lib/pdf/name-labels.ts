import { visibleStoredName } from './downloads';

// Dictionary keys come from the document, so these tables are Maps: a plain object would answer `/__proto__` or `/toString`
// with an inherited property.

const KEY_EXPLANATIONS = new Map<string, string>([
  ['BaseFont', 'The name of the font. Six capital letters and a plus sign before it mean that only the characters used are embedded.'],
  ['Contents', 'Drawing instructions used to construct this page. May point to one stream or an array of streams.'],
  ['Count', 'In the page tree, how many pages are below this node. In bookmarks, how many entries show when it is open.'],
  ['FT', 'The kind of form field: /Tx is text, /Btn a button or tick box, /Ch a choice or list, and /Sig a signature.'],
  ['Ff', 'Settings of a form field, added up into one number. An odd number means that the field is read-only.'],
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
  ['Subtype', 'A narrower kind within the type, such as /Image, /TrueType or /Widget.'],
  ['Type', 'The kind of object this dictionary describes.'],
  ['V', 'In a form field, what it contains. Signatures and encryption settings use it for a version number.'],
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
