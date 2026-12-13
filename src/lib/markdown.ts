import { marked } from 'marked';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import { sanitizeMarkdownHref } from './security/urlSanitizer';

let hookRegistered = false;
function ensurePurifyHooks(): void {
  if (hookRegistered || typeof DOMPurify.addHook !== 'function') return;
  hookRegistered = true;

  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      const rawHref = node.getAttribute('href');
      if (rawHref !== null) {
        const safeHref = sanitizeMarkdownHref(rawHref);
        if (!safeHref) {
          node.removeAttribute('href');
        } else {
          node.setAttribute('href', safeHref);
          if (!safeHref.startsWith('#')) {
            node.setAttribute('target', '_blank');
            node.setAttribute('rel', 'noopener noreferrer');
          }
        }
      }
    }
  });
}

marked.use({
  breaks: true,
  renderer: {
    code({ text, lang }: { text: string; lang?: string }) {
      const validLang = lang && hljs.getLanguage(lang) ? lang : null;
      const highlighted = validLang
        ? hljs.highlight(text, { language: validLang }).value
        : hljs.highlightAuto(text).value;
      return `<pre><code class="hljs${validLang ? ` language-${validLang}` : ''}">${highlighted}</code></pre>`;
    },
  },
});

export function renderMarkdown(text: string): string {
  ensurePurifyHooks();
  return DOMPurify.sanitize(marked.parse(text) as string, {
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form'],
  });
}
