import React, { useState, useRef } from 'react';
import {
  UploadCloud,
  X,
  Target,
  FileText,
  Globe,
  AlertTriangle,
  CheckCircle,
  Radar,
  Loader2,
  CheckSquare,
  Download,
} from 'lucide-react';
import type { ParsedArtifactResult } from '../../lib/security/artifactParsers';
import { ingestionService } from '../../services/IngestionService';
import { syncExtensionBridgeOnce } from '../../lib/security/useExtensionBridgeSync';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import styles from './ArtifactIngestModal.module.css';

interface ArtifactIngestModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (summary: string) => void;
}

export default function ArtifactIngestModal({ isOpen, onClose, onSuccess }: ArtifactIngestModalProps) {
  const [parsedResult, setParsedResult] = useState<ParsedArtifactResult | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressMessage, setProgressMessage] = useState('');
  const [isPullingExtension, setIsPullingExtension] = useState(false);
  const [pullError, setPullError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const handleResetAndClose = () => {
    setParsedResult(null);
    setFileName('');
    setProgressMessage('');
    setPullError(null);
    onClose();
  };

  const handlePullFromExtension = async () => {
    setPullError(null);
    setIsPullingExtension(true);
    try {
      const res = await syncExtensionBridgeOnce();
      if (!res.ok) {
        setPullError(
          res.error ||
            'Companion Runner offline. Start companion/nexus-runner or drop exported JSON below.'
        );
        return;
      }
      if (res.syncedCount === 0) {
        setPullError(
          'No queued extension pushes found. Click "Push to Nexus AI" inside BountyChecklist first, or drop your exported file below.'
        );
        return;
      }
      if (onSuccess) {
        onSuccess(res.summaries.join(' | '));
      }
      handleResetAndClose();
    } finally {
      setIsPullingExtension(false);
    }
  };

  const handleFileProcess = (file: File) => {
    setFileName(file.name);
    setIsProcessing(true);
    setProgressMessage(`Reading ${file.name}...`);
    const reader = new FileReader();
    reader.onload = async (e) => {
      const text = e.target?.result as string;
      if (text) {
        try {
          // Parse only during preview so cancelling never pollutes the 'default' or active engagement.
          const result = await ingestionService.parseFile(text, file.name, {
            onProgress: (p) => setProgressMessage(p.message),
          });
          setParsedResult(result);
        } catch (err) {
          console.error('Ingestion failed:', err);
          setProgressMessage('Failed to parse artifact file.');
        } finally {
          setIsProcessing(false);
        }
      } else {
        setIsProcessing(false);
      }
    };
    reader.onerror = () => {
      setIsProcessing(false);
      setProgressMessage('Failed to read file.');
    };
    reader.readAsText(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileProcess(e.dataTransfer.files[0]);
    }
  };

  const handleConfirmImport = () => {
    if (!parsedResult) return;

    workbenchBridge.ingestParsedArtifact(parsedResult, { switchToHttpTab: true });

    if (onSuccess) {
      onSuccess(parsedResult.summary);
    }

    handleResetAndClose();
  };

  return (
    <div className={styles.overlay} onClick={handleResetAndClose}>
      <div className={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div className={styles.header}>
          <div className={styles.title}>
            <UploadCloud size={20} color="#38bdf8" />
            <span>Ingest Security Scan Artifact</span>
          </div>
          <button className={styles.closeBtn} onClick={handleResetAndClose}>
            <X size={18} />
          </button>
        </div>

        <div className={styles.body}>
          {isProcessing ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '2.5rem 1rem',
                gap: '0.75rem',
                color: '#cbd5e1',
              }}
            >
              <Loader2 size={28} className="animate-spin" color="#38bdf8" />
              <div style={{ fontSize: '0.88rem', fontWeight: 600 }}>
                {progressMessage || `Analyzing ${fileName}...`}
              </div>
            </div>
          ) : !parsedResult ? (
            <div
              className={`${styles.dropzone} ${isDragging ? styles.active : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
            >
              <input
                type="file"
                ref={fileInputRef}
                style={{ display: 'none' }}
                accept=".har,.xml,.json,.jsonl,.txt,.nmap,.sarif,.yaml,.yml"
                onChange={(e) => {
                  if (e.target.files && e.target.files[0]) {
                    handleFileProcess(e.target.files[0]);
                  }
                }}
              />
              <UploadCloud size={40} className={styles.dropzoneIcon} />
              <div style={{ fontWeight: 600, fontSize: '0.95rem', color: '#f8fafc' }}>
                Drop security report, or click to browse
              </div>
              <div className={styles.supportedFormats}>
                Supported formats: <strong>Burp Suite XML</strong>, <strong>HAR 1.2</strong>,{' '}
                <strong>BountyChecklist Workspace JSON</strong>, <strong>Nmap XML (-oX)</strong>,{' '}
                <strong>Nuclei JSONL</strong>, <strong>Httpx (JSON/CLI)</strong>,{' '}
                <strong>Subdomains &amp; Endpoints (.txt)</strong>, <strong>SARIF 2.1</strong>,{' '}
                <strong>OpenAPI</strong>
              </div>
              <button
                type="button"
                className={styles.btn}
                disabled={isPullingExtension}
                style={{
                  marginTop: '0.85rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  borderColor: 'rgba(16, 185, 129, 0.4)',
                  color: '#34d399',
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  void handlePullFromExtension();
                }}
              >
                <Download size={14} />
                {isPullingExtension
                  ? 'Pulling from Extension...'
                  : 'Pull Live Push from BountyChecklist Extension'}
              </button>
              {pullError && (
                <div
                  style={{
                    color: '#fbbf24',
                    fontSize: '0.78rem',
                    marginTop: '0.55rem',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                  }}
                >
                  <AlertTriangle size={13} /> {pullError}
                </div>
              )}
            </div>
          ) : (
            <div className={styles.previewCard}>
              <div className={styles.previewHeader}>
                <span style={{ fontWeight: 600, fontSize: '0.9rem', color: '#f8fafc' }}>
                  {fileName}
                </span>
                <span className={styles.badge}>{parsedResult.sourceType}</span>
              </div>

              <div className={styles.summaryText}>{parsedResult.summary}</div>

              <div className={styles.statsRow}>
                {parsedResult.reconAssets && parsedResult.reconAssets.length > 0 && (
                  <div className={styles.statBadge}>
                    <Radar size={14} color="#a855f7" />
                    <span>{parsedResult.reconAssets.length} Recon Assets</span>
                  </div>
                )}
                {parsedResult.scopeItems.length > 0 && (
                  <div className={styles.statBadge}>
                    <Target size={14} color="#38bdf8" />
                    <span>{parsedResult.scopeItems.length} Targets</span>
                  </div>
                )}
                {parsedResult.findings.length > 0 && (
                  <div className={styles.statBadge}>
                    <FileText size={14} color="#f87171" />
                    <span>{parsedResult.findings.length} Findings</span>
                  </div>
                )}
                {(parsedResult.httpExchanges?.length || parsedResult.rawRequests.length) > 0 && (
                  <div className={styles.statBadge}>
                    <Globe size={14} color="#34d399" />
                    <span>
                      {parsedResult.httpExchanges?.length
                        ? `${parsedResult.httpExchanges.length} HTTP Exchanges`
                        : `${parsedResult.rawRequests.length} HTTP Requests`}
                    </span>
                  </div>
                )}
                {parsedResult.checklists && parsedResult.checklists.length > 0 && (
                  <div className={styles.statBadge}>
                    <CheckSquare size={14} color="#60a5fa" />
                    <span>{parsedResult.checklists.length} Checklist Checks</span>
                  </div>
                )}
              </div>

              {parsedResult.sourceType === 'unknown' && (
                <div style={{ color: '#f87171', fontSize: '0.8rem', marginTop: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <AlertTriangle size={14} /> Format not recognized. Please provide a standard tool output.
                </div>
              )}
            </div>
          )}
        </div>

        <div className={styles.footer}>
          <button className={styles.btn} onClick={handleResetAndClose}>
            Cancel
          </button>
          {parsedResult && parsedResult.sourceType !== 'unknown' && (
            <button className={`${styles.btn} ${styles.btnPrimary}`} onClick={handleConfirmImport}>
              <CheckCircle size={14} style={{ marginRight: '0.4rem' }} /> Import to Active Engagement
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
