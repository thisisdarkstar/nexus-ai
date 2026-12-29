import { describe, it, expect, beforeEach, vi } from 'vitest';
import React from 'react';
import { act, render, screen, fireEvent } from '@testing-library/react';
import NoteEditor from '../components/notemap/NoteEditor';
import NoteMapStudio from '../components/notemap/NoteMapStudio';
import FloatingDock from '../components/workbench/FloatingDock';
import { eventBus } from '../core/bus/EventBus';

describe('NoteMapStudio floating access and persistence', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('opens Notes studio from the two-icon floating dock, switches modes without losing drafts, and persists across close/reopen', async () => {
    const onSendToAI = vi.fn();
    render(
      <>
        <FloatingDock onSendToAI={onSendToAI} />
        <NoteMapStudio projectId="default" onSendToAI={onSendToAI} />
      </>
    );

    // Single icon-only launcher (no text label)
    const fab = screen.getByRole('button', { name: /Open quick tools/i });
    expect(fab).toBeTruthy();
    expect(fab.textContent).toBe('');
    expect(screen.queryByText(/Notes & Map/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Open Notes & Mindmap/i })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    // Expanding slides up Notes & Terminal icons; clicking Notes opens the studio
    fireEvent.click(fab);
    expect(screen.getByRole('button', { name: /Open Terminal/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Open Notes & Mindmap/i }));
    expect(await screen.findByRole('dialog', { name: /Bodkin Notes and Mindmap Studio/i })).toBeTruthy();

    // Switch to Notepad tab and type a note (lazy chunk)
    fireEvent.click(screen.getByRole('tab', { name: /Notepad/i }));
    const noteArea = (await screen.findByLabelText(
      /Security note markdown content/i,
      {},
      { timeout: 10000 }
    )) as HTMLTextAreaElement;
    fireEvent.change(noteArea, { target: { value: '# Persistent Field Note\n## IDOR Check' } });

    // Switch to Mindmap tab, then back to Split - both must stay mounted with draft preserved
    fireEvent.click(screen.getByRole('tab', { name: /Mindmap/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Split/i }));
    expect(
      (screen.getByLabelText(/Security note markdown content/i) as HTMLTextAreaElement).value
    ).toContain('Persistent Field Note');

    // Sync headings to mindmap
    fireEvent.click(screen.getByRole('button', { name: /Sync Headings/i }));
    expect(screen.getAllByText('Persistent Field Note').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('IDOR Check').length).toBeGreaterThanOrEqual(2);

    // Close and reopen via floating dock - edits & undoable mindmap remain preserved
    fireEvent.click(screen.getByRole('button', { name: /Close studio/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open quick tools/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open Notes & Mindmap/i }));
    expect(
      (screen.getByLabelText(/Security note markdown content/i) as HTMLTextAreaElement).value
    ).toContain('Persistent Field Note');
  }, 15000);

  it('adds Copy and >_ Terminal buttons to fenced code blocks in Notes preview and routes updated edits', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const terminalOpens: unknown[] = [];
    const unsubscribe = eventBus.subscribe('terminal:open', (payload) => terminalOpens.push(payload));

    try {
      const { rerender } = render(
        <NoteEditor
          title="Recon Plan"
          content={'```bash\nsubfinder -d a.example -silent\n```'}
          onChangeTitle={vi.fn()}
          onChangeContent={vi.fn()}
          onSyncToMindmap={vi.fn()}
        />
      );

      expect(screen.getByText('bash')).toBeTruthy();
      expect(screen.getByRole('button', { name: /Copy/i })).toBeTruthy();
      expect(screen.getByRole('button', { name: />_ Terminal/i })).toBeTruthy();

      rerender(
        <NoteEditor
          title="Recon Plan"
          content={'```bash\nsubfinder -d b.example -silent\n```'}
          onChangeTitle={vi.fn()}
          onChangeContent={vi.fn()}
          onSyncToMindmap={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Copy/i }));
      expect(writeText).toHaveBeenCalledWith('subfinder -d b.example -silent');

      fireEvent.click(screen.getByRole('button', { name: />_ Terminal/i }));
      expect(terminalOpens).toEqual([{ command: 'subfinder -d b.example -silent' }]);
    } finally {
      unsubscribe();
    }
  });

  it('saves Copilot Markdown responses as new persisted notes via notemap:save-note', async () => {
    render(<NoteMapStudio projectId="default" />);

    const markdown = '## Phase 1: Recon\n\n```bash\nsubfinder -d target.example -silent\n```';
    act(() => {
      eventBus.publish('notemap:save-note', { content: markdown, open: true });
    });

    expect(await screen.findByRole('dialog', { name: /Bodkin Notes and Mindmap Studio/i })).toBeTruthy();
    const titleInput = (await screen.findByLabelText(/Note title/i)) as HTMLInputElement;
    const area = screen.getByLabelText(/Security note markdown content/i) as HTMLTextAreaElement;
    expect(titleInput.value).toBe('Phase 1: Recon');
    expect(area.value).toBe(markdown);

    const raw = localStorage.getItem('nexus_security_notemap_v1');
    expect(raw).toContain('Phase 1: Recon');
    expect(raw).toContain('subfinder -d target.example -silent');
  });
});
