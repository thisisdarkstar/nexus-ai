import { parseSecurityArtifactAsync } from '../../lib/security/artifactParsers';

self.onmessage = async (e: MessageEvent) => {
  const { id, content, fileName, projectId } = (e.data || {}) as {
    id?: string;
    content?: string;
    fileName?: string;
    projectId?: string;
  };

  try {
    const result = await parseSecurityArtifactAsync(content || '', fileName || '', projectId || 'default');
    self.postMessage({
      id,
      type: 'COMPLETE',
      result,
    });
  } catch (err) {
    self.postMessage({
      id,
      type: 'ERROR',
      error: err instanceof Error ? err.message : 'Failed to parse security artifact in worker',
    });
  }
};
