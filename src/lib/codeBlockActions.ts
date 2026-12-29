import { eventBus } from '../core/bus/EventBus';

const COPY_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
const CHECK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';

const SHELL_LANGS = new Set([
  'bash',
  'sh',
  'zsh',
  'shell',
  'console',
  'powershell',
  'ps1',
  'cmd',
  'bat',
]);

const SHELL_CMD_PREFIX =
  /^\s*(subfinder|httpx|nuclei|nmap|ffuf|gobuster|amass|katana|dnsx|naabu|dalfox|curl|wget|cat|echo|export|grep|awk|sed|docker|git|pip|npm|node)\b/i;

export function detectCodeLanguage(codeEl: HTMLElement | null): string {
  if (!codeEl) return '';
  const match = Array.from(codeEl.classList)
    .map((cls) => /^language-([a-z0-9_+-]+)$/i.exec(cls)?.[1])
    .find(Boolean);
  return (match || '').toLowerCase();
}

export function isShellSnippet(lang: string, code: string): boolean {
  if (SHELL_LANGS.has(lang)) return true;
  if (lang === 'python' || lang === 'py') return false;
  return !lang && SHELL_CMD_PREFIX.test(code);
}

/**
 * Wraps rendered `<pre>` code blocks in a static header bar (`.code-block-wrapper`)
 * with language badge, Copy button, and optional Bodkin workbench routing buttons.
 * Idempotent so it is safe to run inside MutationObserver callbacks.
 */
export function enhanceCodeBlocks(
  el: HTMLElement,
  options: { workbenchActions?: boolean } = {}
): void {
  const showWorkbenchActions = options.workbenchActions !== false;

  el.querySelectorAll('pre').forEach((pre) => {
    if (pre.parentElement?.classList.contains('code-block-wrapper')) return;
    if (pre.querySelector('.code-action-bar')) return;

    const codeEl = pre.querySelector('code');
    const lang = detectCodeLanguage(codeEl);
    const getCode = () =>
      pre.querySelector('code')?.innerText || pre.querySelector('code')?.textContent || '';
    const shellLike = isShellSnippet(lang, getCode());

    const wrapper = document.createElement('div');
    wrapper.className = 'code-block-wrapper';

    const bar = document.createElement('div');
    bar.className = 'code-action-bar';

    const langLabel = document.createElement('span');
    langLabel.className = 'code-lang-label';
    langLabel.textContent = lang || (shellLike ? 'shell' : 'code');
    bar.appendChild(langLabel);

    const actions = document.createElement('div');
    actions.className = 'code-action-group';

    if (shellLike) {
      const termBtn = document.createElement('button');
      termBtn.type = 'button';
      termBtn.className = 'code-action-btn';
      termBtn.textContent = '>_ Terminal';
      termBtn.title = 'Load command into Docker Pentest Terminal (waits for Enter)';
      termBtn.onclick = (e) => {
        e.stopPropagation();
        const cmd = getCode();
        void navigator.clipboard?.writeText(cmd);
        eventBus.publish('terminal:open', { command: cmd });
        termBtn.textContent = 'Loaded';
        setTimeout(() => {
          termBtn.textContent = '>_ Terminal';
        }, 1500);
      };
      actions.appendChild(termBtn);
    } else if (showWorkbenchActions) {
      const sandboxBtn = document.createElement('button');
      sandboxBtn.type = 'button';
      sandboxBtn.className = 'code-action-btn';
      sandboxBtn.textContent = '🐍 Sandbox';
      sandboxBtn.title = 'Execute in isolated Pyodide Wasm sandbox';
      sandboxBtn.onclick = (e) => {
        e.stopPropagation();
        eventBus.publish('open-security', { tab: 'sandbox', code: getCode() });
      };
      actions.appendChild(sandboxBtn);
    }

    if (showWorkbenchActions) {
      const auditBtn = document.createElement('button');
      auditBtn.type = 'button';
      auditBtn.className = 'code-action-btn';
      auditBtn.textContent = '🛡️ Audit';
      auditBtn.title = 'Inspect in SAST Code Auditor';
      auditBtn.onclick = (e) => {
        e.stopPropagation();
        eventBus.publish('open-security', { tab: 'auditor', code: getCode() });
      };
      actions.appendChild(auditBtn);

      const decBtn = document.createElement('button');
      decBtn.type = 'button';
      decBtn.className = 'code-action-btn';
      decBtn.textContent = '🔄 Decode';
      decBtn.title = 'Inspect in Decoders & JWT Hub';
      decBtn.onclick = (e) => {
        e.stopPropagation();
        eventBus.publish('open-security', { tab: 'decoders', input: getCode() });
      };
      actions.appendChild(decBtn);

      const repBtn = document.createElement('button');
      repBtn.type = 'button';
      repBtn.className = 'code-action-btn';
      repBtn.textContent = '📑 Report';
      repBtn.title = 'Open in VAPT Report Studio';
      repBtn.onclick = (e) => {
        e.stopPropagation();
        eventBus.publish('open-security', { tab: 'reports', code: getCode() });
      };
      actions.appendChild(repBtn);
    }

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'code-action-btn code-copy-btn';
    copyBtn.innerHTML = `${COPY_SVG} Copy`;
    copyBtn.onclick = (e) => {
      e.stopPropagation();
      void navigator.clipboard?.writeText(getCode());
      copyBtn.innerHTML = `${CHECK_SVG} Copied`;
      setTimeout(() => {
        copyBtn.innerHTML = `${COPY_SVG} Copy`;
      }, 2000);
    };
    actions.appendChild(copyBtn);

    bar.appendChild(actions);

    const parent = pre.parentNode;
    if (parent) {
      parent.insertBefore(wrapper, pre);
      wrapper.appendChild(bar);
      wrapper.appendChild(pre);
    }
  });
}
