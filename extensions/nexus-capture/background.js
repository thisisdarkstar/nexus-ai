/* global chrome */
const MAX_CAPTURED_ENTRIES = 400;
const SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
]);

let captureEnabled = false;
let hostFilter = '';
let entries = [];
const pending = new Map();

function hostMatchesFilter(rawUrl) {
  if (!hostFilter.trim()) return true;
  try {
    const u = new URL(rawUrl);
    return u.hostname.toLowerCase().includes(hostFilter.trim().toLowerCase());
  } catch {
    return false;
  }
}

function serializeHeaders(headers, redactSecrets) {
  return (headers || []).map((h) => {
    const name = String(h.name || '');
    const lower = name.toLowerCase();
    const val = String(h.value || '');
    if (redactSecrets && SENSITIVE_HEADERS.has(lower) && val) {
      return { name, value: '[REDACTED_BY_NEXUS_CAPTURE]' };
    }
    return { name, value: val };
  });
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (!captureEnabled) return;
    if (
      details.url.startsWith('chrome-extension://') ||
      details.url.startsWith('moz-extension://')
    ) {
      return;
    }
    if (!hostMatchesFilter(details.url)) return;

    let postDataText;
    if (details.requestBody?.raw?.length) {
      try {
        const dec = new TextDecoder();
        postDataText = details.requestBody.raw
          .map((part) => (part.bytes ? dec.decode(part.bytes) : ''))
          .join('');
      } catch {
        postDataText = undefined;
      }
    } else if (details.requestBody?.formData) {
      postDataText = JSON.stringify(details.requestBody.formData);
    }

    pending.set(details.requestId, {
      startedDateTime: new Date(details.timeStamp || Date.now()).toISOString(),
      startMs: details.timeStamp || Date.now(),
      method: details.method || 'GET',
      url: details.url,
      requestHeaders: [],
      postDataText,
    });
  },
  { urls: ['<all_urls>'] },
  ['requestBody']
);

function addListenerWithOptionalExtraHeaders(eventTarget, handler, filter, baseOpts) {
  try {
    eventTarget.addListener(handler, filter, [...baseOpts, 'extraHeaders']);
  } catch {
    // Firefox WebExtensions rejects Chrome-only 'extraHeaders'; fall back cleanly to standard options
    eventTarget.addListener(handler, filter, baseOpts);
  }
}

addListenerWithOptionalExtraHeaders(
  chrome.webRequest.onBeforeSendHeaders,
  (details) => {
    const rec = pending.get(details.requestId);
    if (!rec) return;
    rec.requestHeaders = details.requestHeaders || [];
  },
  { urls: ['<all_urls>'] },
  ['requestHeaders']
);

addListenerWithOptionalExtraHeaders(
  chrome.webRequest.onCompleted,
  (details) => {
    const rec = pending.get(details.requestId);
    if (!rec) return;
    pending.delete(details.requestId);

    const time = Math.max(0, Math.round((details.timeStamp || Date.now()) - rec.startMs));
    entries.push({
      startedDateTime: rec.startedDateTime,
      time,
      request: {
        method: rec.method,
        url: rec.url,
        httpVersion: 'HTTP/1.1',
        headers: rec.requestHeaders,
        queryString: [],
        headersSize: -1,
        bodySize: rec.postDataText ? rec.postDataText.length : 0,
        ...(rec.postDataText ? { postData: { mimeType: 'text/plain', text: rec.postDataText } } : {}),
      },
      response: {
        status: details.statusCode || 200,
        statusText: details.statusLine || '',
        httpVersion: 'HTTP/1.1',
        headers: details.responseHeaders || [],
        content: { size: 0, mimeType: 'application/octet-stream', text: '' },
        redirectURL: '',
        headersSize: -1,
        bodySize: -1,
      },
    });
    if (entries.length > MAX_CAPTURED_ENTRIES) {
      entries = entries.slice(-MAX_CAPTURED_ENTRIES);
    }
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    pending.delete(details.requestId);
  },
  { urls: ['<all_urls>'] }
);

function buildHarPayload(redactSecrets) {
  return {
    log: {
      version: '1.2',
      creator: { name: 'Nexus Capture Extension', version: '1.0.0' },
      entries: entries.map((e) => ({
        ...e,
        request: {
          ...e.request,
          headers: serializeHeaders(e.request.headers, redactSecrets),
        },
        response: {
          ...e.response,
          headers: serializeHeaders(e.response.headers, redactSecrets),
        },
      })),
    },
  };
}

function jsonToBase64DataUrl(jsonStr) {
  const bytes = new TextEncoder().encode(jsonStr);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return `data:application/json;charset=utf-8;base64,${btoa(bin)}`;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'GET_STATE') {
    sendResponse({ captureEnabled, hostFilter, count: entries.length });
    return true;
  }
  if (msg?.type === 'SET_CAPTURE') {
    captureEnabled = Boolean(msg.captureEnabled);
    if (typeof msg.hostFilter === 'string') {
      hostFilter = msg.hostFilter;
    }
    sendResponse({ captureEnabled, hostFilter, count: entries.length });
    return true;
  }
  if (msg?.type === 'CLEAR') {
    entries = [];
    pending.clear();
    sendResponse({ captureEnabled, hostFilter, count: 0 });
    return true;
  }
  if (msg?.type === 'EXPORT_HAR') {
    const har = buildHarPayload(msg.redactSecrets !== false);
    sendResponse({ har, count: entries.length });
    return true;
  }
  if (msg?.type === 'DOWNLOAD_HAR') {
    const har = buildHarPayload(msg.redactSecrets !== false);
    const json = JSON.stringify(har, null, 2);
    const filename = `nexus-capture-${Date.now()}.har`;
    const canUseBlobUrl =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
    const downloadUrl = canUseBlobUrl
      ? URL.createObjectURL(new Blob([json], { type: 'application/json' }))
      : jsonToBase64DataUrl(json);

    chrome.downloads.download(
      {
        url: downloadUrl,
        filename,
        saveAs: true,
      },
      (downloadId) => {
        const errMsg = chrome.runtime.lastError?.message;
        if (canUseBlobUrl) {
          setTimeout(() => URL.revokeObjectURL(downloadUrl), 60_000);
        }
        sendResponse({
          ok: Boolean(downloadId) && !errMsg,
          error: errMsg,
          count: entries.length,
          filename,
        });
      }
    );
    return true;
  }
  return false;
});
