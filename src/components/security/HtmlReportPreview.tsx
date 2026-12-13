import { FileText, ExternalLink, Download, Printer } from 'lucide-react';
import styles from './ReportStudio.module.css';

interface HtmlReportPreviewProps {
  htmlTheme: 'dark' | 'light';
  onHtmlThemeChange: (theme: 'dark' | 'light') => void;
  htmlContent: string;
  reportTitle: string;
  onDownload: (content: string, filename: string, type: string) => void;
}

/**
 * Sandboxed HTML & Print-to-PDF preview panel extracted from ReportStudio.
 */
export default function HtmlReportPreview({
  htmlTheme,
  onHtmlThemeChange,
  htmlContent,
  reportTitle,
  onDownload,
}: HtmlReportPreviewProps) {
  return (
    <div className={styles.iframeContainer}>
      <div className={styles.copyRow}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <FileText size={14} color="#10b981" />
          <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-primary)' }}>
            Executive VAPT Audit Report
          </span>
          <span style={{ fontSize: '0.74rem', color: 'var(--text-muted, #94a3b8)' }}>
            (Self-contained HTML • Ready for A4 Print &amp; PDF)
          </span>
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <div className={styles.viewToggle} role="group" aria-label="HTML Report Theme">
            <button
              type="button"
              className={`${styles.toggleBtn} ${htmlTheme === 'dark' ? styles.toggleBtnActive : ''}`}
              onClick={() => onHtmlThemeChange('dark')}
              title="Obsidian Dark PDF"
            >
              Dark PDF
            </button>
            <button
              type="button"
              className={`${styles.toggleBtn} ${htmlTheme === 'light' ? styles.toggleBtnActive : ''}`}
              onClick={() => onHtmlThemeChange('light')}
              title="Light Paper PDF"
            >
              Light
            </button>
          </div>
          <button
            className={styles.btn}
            onClick={() => {
              const blobUrl = URL.createObjectURL(
                new Blob([htmlContent], { type: 'text/html;charset=utf-8' })
              );
              window.open(blobUrl, '_blank', 'noopener,noreferrer');
              setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
            }}
            title="Open in a dedicated browser window"
          >
            <ExternalLink size={12} /> Open Fullpage
          </button>
          <button
            className={styles.btn}
            onClick={() =>
              onDownload(
                htmlContent,
                `${(reportTitle || 'security_report').toLowerCase().replace(/\s+/g, '_')}.html`,
                'text/html'
              )
            }
            title="Download HTML file"
          >
            <Download size={12} /> Download HTML
          </button>
          <button
            className={`${styles.btn} ${styles.btnPrimary}`}
            onClick={() => {
              const blobUrl = URL.createObjectURL(
                new Blob([htmlContent], { type: 'text/html;charset=utf-8' })
              );
              const win = window.open(blobUrl, '_blank');
              if (win) {
                const triggerPrint = () => {
                  win.focus();
                  win.print();
                };
                win.addEventListener('load', triggerPrint, { once: true });
                setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
              } else {
                URL.revokeObjectURL(blobUrl);
              }
            }}
            title="Print or Save to PDF via system print dialog"
          >
            <Printer size={13} /> Print / Save PDF
          </button>
        </div>
      </div>
      <iframe
        srcDoc={htmlContent}
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        className={styles.reportIframe}
        style={{ background: htmlTheme === 'light' ? '#ffffff' : '#020617' }}
        title="HTML Report Preview"
      />
    </div>
  );
}
