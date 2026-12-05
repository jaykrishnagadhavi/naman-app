import DOMPurify from 'dompurify';

/**
 * Sanitizes rich text HTML with DOMPurify.
 * Strips script tags, event handler attributes (onerror, onload, onclick, javascript:),
 * and only permits safe YouTube/Vimeo iframes.
 */
export function sanitizeRichText(html: string): string {
  if (!html) return '';

  // Detect DOMPurify in browser and ESM/CJS environments
  const purify =
    typeof (DOMPurify as { sanitize?: unknown })?.sanitize === 'function'
      ? DOMPurify
      : typeof (DOMPurify as { default?: { sanitize?: unknown } })?.default?.sanitize === 'function'
      ? (DOMPurify as unknown as { default: typeof DOMPurify }).default
      : null;

  let sanitized = html;

  if (purify && typeof window !== 'undefined' && typeof window.DOMParser !== 'undefined') {
    sanitized = purify.sanitize(html, {
      ALLOWED_TAGS: [
        'p',
        'b',
        'i',
        'em',
        'strong',
        'h2',
        'h3',
        'ul',
        'ol',
        'li',
        'blockquote',
        'a',
        'br',
        'iframe',
      ],
      ALLOWED_ATTR: ['href', 'target', 'rel', 'class', 'src', 'allow', 'allowfullscreen', 'frameborder'],
    });
  } else {
    // Robust Node / Vitest SSR fallback
    sanitized = html
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/\s*on\w+=(?:'[^']*'|"[^"]*"|[^\s>]+)/gi, '')
      .replace(/href=["']?\s*javascript:[^"'>]*["']?/gi, 'href="#"');
  }

  // Filter iframes: only allow YouTube or Vimeo embeds
  return sanitized.replace(/<iframe\b[^>]*>(.*?)<\/iframe>/gi, (match) => {
    const isYouTube =
      match.includes('src="https://www.youtube.com/') ||
      match.includes('src="https://www.youtube-nocookie.com/');
    const isVimeo = match.includes('src="https://player.vimeo.com/');
    return isYouTube || isVimeo ? match : '';
  });
}

/**
 * Validates anchor href URLs rendered from database records to block
 * javascript:, data:, vbscript:, and protocol-relative open redirects.
 */
export function sanitizeHref(rawUrl?: string | null): string {
  const url = (rawUrl || '').trim();
  if (!url) return '#';
  if (url.startsWith('#')) return url;
  if (url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/\\')) {
    return url;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '#';
  }
  return '#';
}
