import { describe, it, expect, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import FloatingDock from '../components/workbench/FloatingDock';
import NoteMapStudio from '../components/notemap/NoteMapStudio';
import { workbenchBridge } from '../lib/security/workbenchBridge';
import { eventBus } from '../core/bus/EventBus';

describe('FloatingDock quick launcher', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('shows a single icon-only trigger that expands upward into Notes and Terminal icons', () => {
    render(<FloatingDock />);

    const trigger = screen.getByRole('button', { name: /Open quick tools/i });
    expect(trigger.textContent).toBe('');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: /Open Notes & Mindmap/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Open Terminal/i })).toBeNull();

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: /Open Notes & Mindmap/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Open Terminal/i })).toBeTruthy();

    // Escape collapses the stack
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: /Open Terminal/i })).toBeNull();
  });

  it('opens a floating terminal window and keeps it mounted (hidden) across close/reopen', async () => {
    render(<FloatingDock />);
    expect(screen.queryByRole('dialog', { name: /Floating sandbox terminal/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Open quick tools/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open Terminal/i }));

    const win = screen.getByRole('dialog', { name: /Floating sandbox terminal/i });
    expect(win).toBeTruthy();
    expect(screen.getByText('Sandbox')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Outbound network: isolated/i })).toBeTruthy();
    expect(await screen.findByText(/Isolated Docker\/Podman Shell/i)).toBeTruthy();
    expect(await screen.findByRole('textbox', { name: /Sandbox command input/i })).toBeTruthy();

    // Close hides the window so the shell transcript/session can resume later
    fireEvent.click(screen.getByRole('button', { name: /Close terminal/i }));
    expect(screen.queryByRole('dialog', { name: /Floating sandbox terminal/i })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /Sandbox command input/i })).toBeNull();

    // Reopen from the dock
    fireEvent.click(screen.getByRole('button', { name: /Open quick tools/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open Terminal/i }));
    expect(screen.getByRole('dialog', { name: /Floating sandbox terminal/i })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: /Sandbox command input/i })).toBeTruthy();
  });

  it('opens the floating terminal when the workbench requests it (Recon Hub / Sandbox tab)', async () => {
    render(<FloatingDock />);
    act(() => {
      workbenchBridge.openTerminal();
    });
    expect(screen.getByRole('dialog', { name: /Floating sandbox terminal/i })).toBeTruthy();
    expect(await screen.findByRole('textbox', { name: /Sandbox command input/i })).toBeTruthy();
  });

  it('opens the Notes & Mindmap studio from the notes icon', async () => {
    render(
      <>
        <FloatingDock />
        <NoteMapStudio projectId="default" />
      </>
    );

    fireEvent.click(screen.getByRole('button', { name: /Open quick tools/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open Notes & Mindmap/i }));
    expect(
      await screen.findByRole('dialog', { name: /Bodkin Notes and Mindmap Studio/i })
    ).toBeTruthy();
  });

  it('maximizes and restores the floating terminal window', () => {
    render(<FloatingDock />);
    fireEvent.click(screen.getByRole('button', { name: /Open quick tools/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open Terminal/i }));

    fireEvent.click(screen.getByRole('button', { name: /Maximize terminal/i }));
    expect(screen.getByRole('button', { name: /Restore terminal/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Restore terminal/i }));
    expect(screen.getByRole('button', { name: /Maximize terminal/i })).toBeTruthy();
  });

  it('prefills multi-line commands into the terminal prompt without auto-executing on terminal:open', async () => {
    render(<FloatingDock />);
    act(() => {
      eventBus.publish('terminal:open', {
        command: 'subfinder -d a.example -silent\nsubfinder -d b.example -silent',
      });
    });

    const prompt = (await screen.findByRole('textbox', {
      name: /Sandbox command input/i,
    })) as HTMLTextAreaElement;
    expect(prompt.value).toBe('subfinder -d a.example -silent\nsubfinder -d b.example -silent');
  });
});
