import DOMPurify from 'dompurify';

const ALLOWED_EMBED_HOSTS = new Set([
  'www.youtube.com',
  'youtube.com',
  'www.youtube-nocookie.com',
  'player.vimeo.com',
]);

function isSafeEmbedUrl(rawSrc: string | null | undefined): string | null {
  if (!rawSrc) return null;
  const trimmed = rawSrc.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (!ALLOWED_EMBED_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    if (
      (parsed.hostname.includes('youtube') && !parsed.pathname.startsWith('/embed/')) ||
      (parsed.hostname === 'player.vimeo.com' && !parsed.pathname.startsWith('/video/'))
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Sanitizes rich text HTML with DOMPurify.
 * Strips script tags, event handler attributes (onerror, onload, onclick, javascript:),
 * validates links cleanly, and strictly permits safe HTTPS YouTube/Vimeo embed iframes via DOM parsing.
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

  if (purify && typeof window !== 'undefined' && typeof window.DOMParser !== 'undefined') {
    const cleanHtml = purify.sanitize(html, {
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
      ALLOWED_ATTR: ['href', 'target', 'rel', 'class', 'src', 'allow', 'allowfullscreen', 'frameborder', 'title'],
    });

    const parser = new window.DOMParser();
    const doc = parser.parseFromString(`<div>${cleanHtml}</div>`, 'text/html');
    const container = doc.body.firstElementChild;
    if (!container) return '';

    container.querySelectorAll('iframe').forEach((iframe) => {
      const safeSrc = isSafeEmbedUrl(iframe.getAttribute('src'));
      if (!safeSrc) {
        iframe.remove();
        return;
      }
      iframe.setAttribute('src', safeSrc);
      iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
      iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      if (!iframe.getAttribute('title')) {
        iframe.setAttribute('title', 'Embedded video player');
      }
    });

    container.querySelectorAll('a').forEach((anchor) => {
      const safeHref = sanitizeHref(anchor.getAttribute('href'));
      anchor.setAttribute('href', safeHref);
      if (anchor.getAttribute('target') === '_blank') {
        anchor.setAttribute('rel', 'noopener noreferrer');
      }
    });

    return container.innerHTML;
  }

  // Conservative Node / SSR fallback: strip scripts, plugin tags, svg/form elements, handlers, and unsafe URIs
  let stripped = html
    .replace(/<(script|svg|math|object|embed|applet|style|form|textarea|select|button)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(?:script|svg|math|object|embed|applet|style|link|meta|base|form|input|textarea|select|button)\b[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:'[^']*'|"[^"]*"|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*(?:javascript|data|vbscript):[\s\S]*?\2/gi, '$1="#"')
    .replace(/(href|src)\s*=\s*(?:javascript|data|vbscript):[^\s>]+/gi, '$1="#"');

  stripped = stripped.replace(/<iframe\b([^>]*)>[\s\S]*?<\/iframe\s*>/gi, (match, attrs) => {
    const srcMatch = String(attrs || '').match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const candidate = srcMatch?.[1] || srcMatch?.[2] || '';
    const safeUrl = isSafeEmbedUrl(candidate);
    if (!safeUrl) return '';
    if (/\bsandbox\s*=/i.test(String(attrs || ''))) return match;
    return `<iframe src="${safeUrl}" sandbox="allow-scripts allow-same-origin allow-presentation" referrerpolicy="strict-origin-when-cross-origin" loading="lazy"></iframe>`;
  });

  return stripped;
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
    if (parsed.protocol === 'tel:' && /^\+?[0-9-]{3,20}$/.test(parsed.pathname)) {
      return `tel:${parsed.pathname}`;
    }
    if (parsed.protocol === 'mailto:' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parsed.pathname)) {
      return `mailto:${parsed.pathname}`;
    }
  } catch {
    return '#';
  }
  return '#';
}
