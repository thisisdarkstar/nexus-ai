import { useEffect, useMemo, useRef, useState } from 'react';
import { Bug, Play, Square, Target, Copy } from 'lucide-react';
import CustomSelect from '../common/CustomSelect';
import { getActiveProjectId } from '../../core/storage/projectStorage';
import type { ExecutionRequest, HttpMethod } from '../../core/policy/ExecutionPolicyGuard';
import { replayService } from '../../services/ReplayService';
import {
  bountyDataService,
  extractTopPayloads,
  type PayloadBundleDataset,
  type PayloadManifestDataset,
  type PayloadTransformMode,
} from '../../services/bounty/BountyDataService';
import {
  applyMandatoryHeaders,
  type HuntingProfile,
} from '../../services/bounty/huntingProfileStore';
import { workbenchBridge } from '../../lib/security/workbenchBridge';
import { useToast } from '../../lib/toast';
import {
  clampFuzzBatch,
  detectFuzzSignals,
  ensureFuzzMarker,
  hasFuzzMarker,
  injectPayloadIntoRawHttp,
  MAX_FUZZ_BATCH,
  QUICK_FUZZ_PRESETS,
  type FuzzResultRow,
} from '../../lib/security/httpTestingEngines';
import { parseRawHttpRequest, type HttpResponseState } from '../../lib/security/httpHelpers';
import styles from './HttpStudio.module.css';

interface HttpFuzzMatrixTabProps {
  rawText: string;
  huntingProfile: HuntingProfile;
  mutateApproved: boolean;
  baselineResponse: HttpResponseState | null;
  onSetRawText: (raw: string) => void;
  onInspectResult: (row: FuzzResultRow) => void;
  onCopy: (text: string) => void;
}

const TRANSFORM_OPTIONS: Array<{ value: PayloadTransformMode; label: string }> = [
  { value: 'raw', label: 'Raw' },
  { value: 'url', label: 'URL Encode' },
  { value: 'double-url', label: 'Double URL' },
  { value: 'base64', label: 'Base64' },
  { value: 'json', label: 'JSON Escape' },
  { value: 'html', label: 'HTML Entities' },
];

const BATCH_OPTIONS = [
  { value: '5', label: 'Max 5' },
  { value: '10', label: 'Max 10' },
  { value: '25', label: 'Max 25' },
  { value: '50', label: `Max ${MAX_FUZZ_BATCH}` },
];

export default function HttpFuzzMatrixTab({
  rawText,
  huntingProfile,
  mutateApproved,
  baselineResponse,
  onSetRawText,
  onInspectResult,
  onCopy,
}: HttpFuzzMatrixTabProps) {
  const { toast } = useToast();
  const [source, setSource] = useState<'preset' | 'bounty' | 'custom'>('preset');
  const [presetKey, setPresetKey] = useState<string>('sqli');
  const [bountyCategory, setBountyCategory] = useState<string>('xss');
  const [customInput, setCustomInput] = useState<string>('1\n2\n3\nadmin\ntest');
  const [transform, setTransform] = useState<PayloadTransformMode>('raw');
  const [batchSize, setBatchSize] = useState<string>('10');
  const [delayMs, setDelayMs] = useState<number>(250);

  const [manifest, setManifest] = useState<PayloadManifestDataset | null>(null);
  const [bundle, setBundle] = useState<PayloadBundleDataset | null>(null);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [rows, setRows] = useState<FuzzResultRow[]>([]);
  const abortRef = useRef(false);

  useEffect(() => {
    if (source !== 'bounty' || (manifest && bundle)) return;
    let active = true;
    void Promise.all([
      bountyDataService.loadPayloadManifest(),
      bountyDataService.loadPayloadBundle(),
    ])
      .then(([m, b]) => {
        if (!active) return;
        setManifest(m);
        setBundle(b);
        if (m.files.length > 0 && !m.files.some((f) => f.category === bountyCategory)) {
          setBountyCategory(m.files[0].category);
        }
      })
      .catch((err) => {
        console.error('Failed to load Bounty payloads for Fuzz Matrix:', err);
      });
    return () => {
      active = false;
    };
  }, [source, manifest, bundle, bountyCategory]);

  const bountyCategoryOptions = useMemo(
    () =>
      (manifest?.files || []).map((f) => ({
        value: f.category,
        label: `${f.name} (${f.count.toLocaleString()})`,
      })),
    [manifest]
  );

  const candidatePayloads = useMemo(() => {
    if (source === 'preset') {
      return QUICK_FUZZ_PRESETS[presetKey]?.payloads || [];
    }
    if (source === 'custom') {
      return customInput.split(/\r?\n/);
    }
    if (manifest && bundle) {
      const meta = manifest.files.find((f) => f.category === bountyCategory);
      const rawList = bundle.payloads[bountyCategory] || [];
      if (meta) {
        return extractTopPayloads(meta, rawList).topPayloads;
      }
      return rawList;
    }
    return [];
  }, [source, presetKey, customInput, manifest, bundle, bountyCategory]);

  const activeBatch = useMemo(
    () => clampFuzzBatch(candidatePayloads, Number(batchSize) || 10),
    [candidatePayloads, batchSize]
  );

  const markerPresent = hasFuzzMarker(rawText);

  const handleRunBatch = async () => {
    if (activeBatch.length === 0) return;
    abortRef.current = false;
    setRunning(true);
    setRows([]);
    setProgress({ done: 0, total: activeBatch.length });

    const projectId = getActiveProjectId();
    const collected: FuzzResultRow[] = [];

    try {
      for (let i = 0; i < activeBatch.length; i += 1) {
        if (abortRef.current) break;
        const payload = activeBatch[i];
        const injected = injectPayloadIntoRawHttp(rawText, payload, transform);
        const parsedReq = parseRawHttpRequest(injected.rawHttp);
        const baseHeadersObj: Record<string, string> = {};
        parsedReq.headers.forEach((h) => {
          if (h.key.toLowerCase() !== 'host') baseHeadersObj[h.key] = h.value;
        });
        const { headers } = applyMandatoryHeaders(baseHeadersObj, huntingProfile);
        const method = parsedReq.method as HttpMethod;

        const execReq: ExecutionRequest = {
          id: `fuzz-${i}-${Date.now()}`,
          url: parsedReq.fullUrl,
          method,
          headers,
          body: ['GET', 'HEAD'].includes(method) ? undefined : parsedReq.body || undefined,
          isMutatingApproved: mutateApproved,
          initiator: 'HttpStudio.FuzzMatrix',
        };

        const res = await replayService.dispatchAuthorizedRequest(execReq, projectId, 8000);
        const sizeBytes = (res.body || '').length;
        const signals = res.validation.allowed
          ? detectFuzzSignals({
              payload,
              transformed: injected.transformed,
              status: res.status || 0,
              sizeBytes,
              timeMs: res.timingMs || 0,
              body: res.body || '',
              baselineStatus: baselineResponse?.status,
              baselineSizeBytes: baselineResponse?.sizeBytes,
              baselineTimeMs: baselineResponse?.timeMs,
            })
          : ['BLOCKED'];

        const row: FuzzResultRow = {
          id: `row-${i}-${Date.now()}`,
          payload,
          transformed: injected.transformed,
          allowed: res.validation.allowed,
          status: res.status || 0,
          statusText: res.statusText || (res.validation.allowed ? 'Error' : `Blocked: ${res.validation.rejectionCode}`),
          sizeBytes,
          sizeDelta:
            baselineResponse && baselineResponse.sizeBytes > 0
              ? sizeBytes - baselineResponse.sizeBytes
              : 0,
          timeMs: res.timingMs || 0,
          signals,
          body: res.body || '',
          headers: res.headers || {},
          responseHash: res.responseHash,
          requestRaw: injected.rawHttp,
          error: res.error || (!res.validation.allowed ? res.validation.reason : undefined),
        };
        collected.push(row);
        setRows([...collected]);
        setProgress({ done: i + 1, total: activeBatch.length });

        // Halt immediately if Policy Guard rejects scope/budget/mutation
        if (!res.validation.allowed) {
          toast('warning', `Fuzz batch stopped by Policy Guard (${res.validation.rejectionCode}).`);
          break;
        }

        if (i < activeBatch.length - 1 && !abortRef.current && delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, Math.max(200, delayMs)));
        }
      }
    } finally {
      setRunning(false);
    }
  };

  const handleFileFuzzCandidate = (row: FuzzResultRow) => {
    workbenchBridge.addFinding({
      title: `Fuzz Signal (${row.signals.join(', ') || 'Review'}): ${parseRawHttpRequest(row.requestRaw).path.split('?')[0] || '/'}`,
      severity: row.signals.includes('SQL_ERR') ? 'high' : 'medium',
      targetEndpoint: parseRawHttpRequest(row.requestRaw).fullUrl,
      description: `Bounded Fuzz Matrix probe returned notable signal(s): ${row.signals.join(', ') || 'manual review'}.\n\nPayload: \`${row.payload}\`\nTransformed: \`${row.transformed}\`\nResponse: HTTP ${row.status} (${row.sizeBytes} B, ${row.timeMs} ms)`,
      remediation: 'Validate and sanitize user input contextually and eliminate verbose error leaks.',
      pocSteps: [
        `Payload: ${row.payload}`,
        `Transformed: ${row.transformed}`,
        `Status: HTTP ${row.status} (${row.sizeBytes} B, ${row.timeMs} ms)`,
      ],
      evidenceHashes: row.responseHash ? [row.responseHash] : undefined,
      verificationStatus: 'candidate',
      sourceTool: 'HTTP Studio Fuzz Matrix',
      status: 'triaged',
    });
    toast('success', 'Filed Fuzz Matrix row as a Candidate Finding in Report Studio.');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', fontSize: '0.75rem' }}>
      {/* Marker & Controls */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '0.45rem',
          padding: '0.55rem 0.65rem',
          borderRadius: '7px',
          background: 'rgba(15, 23, 42, 0.58)',
          border: '1px solid rgba(148, 163, 184, 0.18)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
            <Target size={12} color={markerPresent ? '#34d399' : '#fbbf24'} />
            <span style={{ color: markerPresent ? '#6ee7b7' : '#fcd34d', fontSize: '0.71rem', fontWeight: 600 }}>
              {markerPresent ? '§marker§ active' : 'No §marker§ (will inject into 1st query param)'}
            </span>
          </div>
          {!markerPresent && (
            <button
              type="button"
              className={styles.btn}
              style={{ padding: '0.18rem 0.45rem', fontSize: '0.69rem' }}
              onClick={() => onSetRawText(ensureFuzzMarker(rawText))}
            >
              Insert §marker§
            </button>
          )}
        </div>

        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <div className={styles.subTabs}>
            {(['preset', 'bounty', 'custom'] as const).map((s) => (
              <button
                key={s}
                type="button"
                className={`${styles.subTabBtn} ${source === s ? styles.active : ''}`}
                onClick={() => setSource(s)}
              >
                {s === 'preset' ? 'Presets' : s === 'bounty' ? 'Bounty Library' : 'Custom'}
              </button>
            ))}
          </div>

          {source === 'preset' && (
            <CustomSelect
              value={presetKey}
              onChange={setPresetKey}
              options={Object.entries(QUICK_FUZZ_PRESETS).map(([value, p]) => ({
                value,
                label: p.label,
              }))}
              style={{ minWidth: '175px' }}
            />
          )}

          {source === 'bounty' && (
            <CustomSelect
              value={bountyCategory}
              onChange={setBountyCategory}
              options={
                bountyCategoryOptions.length > 0
                  ? bountyCategoryOptions
                  : [{ value: 'xss', label: 'Loading library...' }]
              }
              style={{ minWidth: '185px' }}
            />
          )}

          <CustomSelect<PayloadTransformMode>
            value={transform}
            onChange={setTransform}
            options={TRANSFORM_OPTIONS}
            style={{ minWidth: '115px' }}
          />

          <CustomSelect
            value={batchSize}
            onChange={setBatchSize}
            options={BATCH_OPTIONS}
            style={{ minWidth: '90px' }}
          />

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.69rem', color: '#94a3b8' }}>
            Delay
            <input
              type="number"
              min={200}
              max={5000}
              step={50}
              value={delayMs}
              onChange={(e) => setDelayMs(Math.max(200, Number(e.target.value) || 250))}
              style={{
                width: '58px',
                padding: '2px 5px',
                borderRadius: '4px',
                background: 'rgba(2, 6, 23, 0.7)',
                border: '1px solid rgba(148, 163, 184, 0.25)',
                color: '#e2e8f0',
                fontSize: '0.7rem',
              }}
            />
            ms
          </label>
        </div>

        {source === 'custom' && (
          <textarea
            value={customInput}
            onChange={(e) => setCustomInput(e.target.value)}
            placeholder="One payload per line (hard capped at 50 per run)..."
            rows={3}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              borderRadius: '6px',
              padding: '0.35rem 0.5rem',
              background: 'rgba(2, 6, 23, 0.68)',
              border: '1px solid rgba(148, 163, 184, 0.22)',
              color: '#e2e8f0',
              fontFamily: 'monospace',
              fontSize: '0.72rem',
            }}
          />
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
          <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>
            {activeBatch.length} payload(s) queued (cap {MAX_FUZZ_BATCH}, Policy Guard enforced)
            {running && ` · ${progress.done}/${progress.total}`}
          </span>
          <div style={{ display: 'flex', gap: '0.35rem' }}>
            {running ? (
              <button
                type="button"
                className={styles.btn}
                style={{ borderColor: 'rgba(239, 68, 68, 0.45)', color: '#fca5a5' }}
                onClick={() => {
                  abortRef.current = true;
                }}
              >
                <Square size={11} /> Stop
              </button>
            ) : (
              <button
                type="button"
                className={`${styles.btn} ${styles.btnSend}`}
                disabled={activeBatch.length === 0}
                onClick={() => void handleRunBatch()}
              >
                <Play size={12} fill="currentColor" /> Run Fuzz Batch
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Preview / Quick Copy List before running */}
      {rows.length === 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.32rem' }}>
          {activeBatch.slice(0, 6).map((p, i) => (
            <div key={i} className={styles.fuzzItem}>
              <code>{p}</code>
              <button type="button" className={styles.btn} onClick={() => onCopy(p)}>
                <Copy size={11} /> Copy
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className={styles.tableWrapper}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Payload</th>
                <th>Status</th>
                <th>Size</th>
                <th>Time</th>
                <th>Signals</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td style={{ maxWidth: '180px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <code title={row.payload}>{row.payload}</code>
                  </td>
                  <td>{row.status || 'ERR'}</td>
                  <td>
                    {row.sizeBytes} B
                    {row.sizeDelta !== 0 && (
                      <span style={{ color: '#94a3b8', marginLeft: '4px' }}>
                        ({row.sizeDelta > 0 ? `+${row.sizeDelta}` : row.sizeDelta})
                      </span>
                    )}
                  </td>
                  <td>{row.timeMs} ms</td>
                  <td>
                    <div style={{ display: 'flex', gap: '3px', flexWrap: 'wrap' }}>
                      {row.signals.map((sig) => (
                        <span
                          key={sig}
                          style={{
                            fontSize: '0.62rem',
                            padding: '1px 5px',
                            borderRadius: '4px',
                            fontWeight: 700,
                            background:
                              sig === 'SQL_ERR' || sig === 'STACK_TRACE' || sig === 'REFLECTED'
                                ? 'rgba(239, 68, 68, 0.2)'
                                : sig === 'BLOCKED'
                                ? 'rgba(245, 158, 11, 0.2)'
                                : 'rgba(56, 189, 248, 0.16)',
                            color:
                              sig === 'SQL_ERR' || sig === 'STACK_TRACE' || sig === 'REFLECTED'
                                ? '#fca5a5'
                                : sig === 'BLOCKED'
                                ? '#fcd34d'
                                : '#7dd3fc',
                          }}
                        >
                          {sig}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: '4px' }}>
                      <button
                        type="button"
                        className={styles.btn}
                        style={{ padding: '2px 6px', fontSize: '0.66rem' }}
                        onClick={() => onInspectResult(row)}
                      >
                        Inspect
                      </button>
                      {row.signals.length > 0 && row.allowed && (
                        <button
                          type="button"
                          className={styles.btn}
                          style={{ padding: '2px 6px', fontSize: '0.66rem' }}
                          onClick={() => handleFileFuzzCandidate(row)}
                          title="File as Candidate Finding"
                        >
                          <Bug size={10} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
