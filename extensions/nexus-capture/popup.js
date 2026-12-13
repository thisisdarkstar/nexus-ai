/* global chrome */
const statusEl = document.getElementById('status');
const feedbackEl = document.getElementById('feedback');
const hostInput = document.getElementById('hostFilter');
const redactBox = document.getElementById('redactSecrets');
const toggleBtn = document.getElementById('toggleBtn');
const clearBtn = document.getElementById('clearBtn');
const exportBtn = document.getElementById('exportBtn');
const copyBtn = document.getElementById('copyBtn');

function setFeedback(text, isError = false) {
  if (!feedbackEl) return;
  feedbackEl.textContent = text;
  feedbackEl.style.color = isError ? '#f87171' : '#34d399';
}

function renderState(state) {
  statusEl.textContent = `${state.captureEnabled ? 'Capturing' : 'Paused'} • ${state.count} exchanges`;
  toggleBtn.textContent = state.captureEnabled ? 'Pause Capture' : 'Start Capture';
  if (typeof state.hostFilter === 'string' && document.activeElement !== hostInput) {
    hostInput.value = state.hostFilter;
  }
}

chrome.runtime.sendMessage({ type: 'GET_STATE' }, (state) => {
  if (state) renderState(state);
});

toggleBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'GET_STATE' }, (cur) => {
    const nextEnabled = !(cur && cur.captureEnabled);
    chrome.runtime.sendMessage(
      { type: 'SET_CAPTURE', captureEnabled: nextEnabled, hostFilter: hostInput.value },
      (nextState) => {
        if (nextState) {
          renderState(nextState);
          if (nextEnabled && nextState.count === 0) {
            setFeedback('Firefox MV3: ensure site permission is allowed on target tabs.', false);
          } else {
            setFeedback('');
          }
        }
      }
    );
  });
});

clearBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'CLEAR' }, (state) => {
    if (state) {
      renderState(state);
      setFeedback('Cleared captured exchanges.');
    }
  });
});

exportBtn.addEventListener('click', () => {
  setFeedback('Preparing HAR download...');
  chrome.runtime.sendMessage(
    { type: 'DOWNLOAD_HAR', redactSecrets: redactBox.checked },
    (res) => {
      const runtimeErr = chrome.runtime.lastError?.message;
      if (runtimeErr || !res?.ok) {
        setFeedback(`Download failed: ${runtimeErr || res?.error || 'unknown error'}`, true);
        return;
      }
      setFeedback(`Started download (${res.count} exchanges) -> ${res.filename}`);
    }
  );
});

copyBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage(
    { type: 'EXPORT_HAR', redactSecrets: redactBox.checked },
    async (res) => {
      if (!res?.har) {
        setFeedback('Nothing captured to copy yet.', true);
        return;
      }
      try {
        await navigator.clipboard.writeText(JSON.stringify(res.har, null, 2));
        setFeedback(`Copied HAR 1.2 (${res.count} exchanges) to clipboard.`);
      } catch (err) {
        setFeedback(`Clipboard failed: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    }
  );
});
