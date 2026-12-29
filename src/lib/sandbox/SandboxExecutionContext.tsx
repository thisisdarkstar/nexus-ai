import { createContext, useContext, type ReactNode } from 'react';
import {
  useSandboxShellController,
  type SandboxShellController,
} from './useSandboxShell';
import {
  useReconPipelineRunnerController,
  type ReconPipelineRunnerController,
} from './useReconPipelineRunner';

const SandboxShellContext = createContext<SandboxShellController | null>(null);
const ReconPipelineRunnerContext = createContext<ReconPipelineRunnerController | null>(null);

function ReconPipelineRunnerProvider({ children }: { children: ReactNode }) {
  const pipelines = useReconPipelineRunnerController();
  return (
    <ReconPipelineRunnerContext.Provider value={pipelines}>
      {children}
    </ReconPipelineRunnerContext.Provider>
  );
}

/**
 * Owns sandbox execution at the application root. Terminal windows and Recon
 * Hub can unmount/remount freely during navigation; their streams, controllers,
 * transcripts and run state stay alive here instead of being aborted by a
 * component cleanup. Changing engagements intentionally replaces only the
 * pipeline controller, preserving the old per-project cleanup/isolation while
 * leaving the user's shell session untouched.
 */
export function SandboxExecutionProvider({
  children,
  projectId,
}: {
  children: ReactNode;
  projectId?: string;
}) {
  const shell = useSandboxShellController();
  return (
    <SandboxShellContext.Provider value={shell}>
      <ReconPipelineRunnerProvider key={projectId || 'default'}>
        {children}
      </ReconPipelineRunnerProvider>
    </SandboxShellContext.Provider>
  );
}

/**
 * Uses the app-owned shell when available. The local controller fallback keeps
 * isolated tests and standalone component usage self-contained.
 */
export function useSandboxShell(): SandboxShellController {
  const shared = useContext(SandboxShellContext);
  const local = useSandboxShellController();
  return shared ?? local;
}

/** Uses the app-owned pipeline runner when available (see useSandboxShell). */
export function useReconPipelineRunner(): ReconPipelineRunnerController {
  const shared = useContext(ReconPipelineRunnerContext);
  const local = useReconPipelineRunnerController();
  return shared ?? local;
}
