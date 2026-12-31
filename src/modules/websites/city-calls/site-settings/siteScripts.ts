// The tags Google, Meta and others ask to paste into a page.
const TAG = /<!--[\s\S]*?-->|<(script|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>|<(?:meta|link)\b[^>]*>/gi;

/** Whatever is left when all the complete tags are taken out: text, or a tag that was cut off. */
export const outsideTags = (value: string) => value.replace(TAG, '').trim();
