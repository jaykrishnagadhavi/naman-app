import { describe, it, expect } from 'vitest';
import { sanitizeHref, sanitizeRichText } from '../lib/sanitizeRichText';

describe('Step 14 XSS & URL Sanitization Helpers', () => {
  it('blocks javascript:, data:, vbscript:, and protocol-relative open redirects', () => {
    expect(sanitizeHref('javascript:alert(1)')).toBe('#');
    expect(sanitizeHref('data:text/html,<script>alert(1)</script>')).toBe('#');
    expect(sanitizeHref('vbscript:msgbox(1)')).toBe('#');
    expect(sanitizeHref('//evil.example.com/phish')).toBe('#');
    expect(sanitizeHref('/\\evil.example.com')).toBe('#');
    expect(sanitizeHref('https://zoom.us/j/123456')).toBe('https://zoom.us/j/123456');
    expect(sanitizeHref('/my-programs')).toBe('/my-programs');
  });

  it('strips scripts, event handlers, and non-approved iframes while preserving safe HTML', () => {
    const dirty =
      '<p>Hello <b>Learner</b></p><script>alert(1)</script><img src=x onerror="alert(2)"><a href="javascript:alert(3)">click</a><iframe src="https://evil.com/x"></iframe>';
    const cleaned = sanitizeRichText(dirty);
    expect(cleaned).not.toContain('<script');
    expect(cleaned).not.toContain('onerror');
    expect(cleaned).not.toContain('javascript:');
    expect(cleaned).not.toContain('evil.com');
    expect(cleaned).toContain('<p>Hello <b>Learner</b></p>');
  });

  it('allows tel: links and youtube-nocookie embeds with sandbox while blocking suffix bypasses', () => {
    expect(sanitizeHref('tel:+9118008914416')).toBe('tel:+9118008914416');
    expect(sanitizeHref('tel:14416')).toBe('tel:14416');

    const safeEmbed = sanitizeRichText(
      '<p>Watch preview:</p><iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe>'
    );
    expect(safeEmbed).toContain('youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(safeEmbed).toContain('sandbox=');

    const suffixSpoof = sanitizeRichText(
      '<iframe src="https://www.youtube-nocookie.com.evil.example/embed/dQw4w9WgXcQ"></iframe><object data="https://evil.example/x"></object>'
    );
    expect(suffixSpoof).not.toContain('<iframe');
    expect(suffixSpoof).not.toContain('<object');
  });
});
