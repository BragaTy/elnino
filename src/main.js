//#region Errors
window.onerror = function (message, source, line, column, error) {
  let msg = message;

  if (error && error.stack) {
    msg += `\n${error.stack}`;
  } else {
    msg += `\n@${source}:${line}:${column}`;
  }

  // logger only exists once src/core.js has run: an early failure (core.js
  // itself not loading) must still reach the auto-retry below.
  try {
    logger.error(msg);
  } catch (ignore_log) {}

  auto_retry('uncaught error');
  return true;
};

window.onunhandledrejection = function (event) {
  const err = event.reason;

  let msg = err && err.message ? err.message : String(err);

  if (err && err.stack) {
    msg += `\n${err.stack}`;
  }

  try {
    logger.error(msg);
  } catch (ignore_log) {}

  auto_retry('unhandled rejection');
};
//#endregion

//#region Auto-retry
// The chain is timing/heap sensitive: most failures are intermittent and a plain
// reload of the same page succeeds. sessionStorage holds the attempt counter so
// it survives the reload but resets when the User's Guide opens a fresh session
// (a new launch of the browser gets a full budget again).
const AUTO_RETRY_KEY = 'elnino_autoretry_v1';
const AUTO_RETRY_MAX = 2; // 2 reloads -> 3 attempts in total
const AUTO_RETRY_DELAY_MS = 2500;
const RESTART_BANNER_HTML =
  '&#9888; Something failed &mdash; please <strong>restart your PS5</strong> and reload this page to try again.';

let auto_retry_scheduled = false;

// Attempts already spent in this session. Anything unreadable/unparseable is
// treated as zero so a broken storage never blocks the retry.
function auto_retry_state() {
  try {
    const raw = sessionStorage.getItem(AUTO_RETRY_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    const n = parsed && Number.isFinite(parsed.n) && parsed.n > 0 ? Math.floor(parsed.n) : 0;
    return { n };
  } catch (ignore_state) {
    return { n: 0 };
  }
}

// Called once the chain succeeded: the next run starts with a clean budget.
function auto_retry_clear() {
  try {
    sessionStorage.removeItem(AUTO_RETRY_KEY);
  } catch (ignore_clear) {}
}

function retry_banner(html) {
  try {
    const el = document.getElementById('restart-banner');
    if (!el) return;
    el.innerHTML = html;
    el.hidden = false;
  } catch (ignore_banner) {}
}

// Schedules at most one reload per page load. Returns true when a reload was
// armed, false when the budget is spent (the original banner text then stays).
function auto_retry(reason) {
  if (auto_retry_scheduled) return false;

  const next = auto_retry_state().n + 1;

  if (next > AUTO_RETRY_MAX) {
    retry_banner(RESTART_BANNER_HTML);
    try {
      logger.info(
        `auto-retry budget spent (${AUTO_RETRY_MAX}/${AUTO_RETRY_MAX}); ` +
          'clear cache from the PS5 recovery menu and power off for a few minutes'
      );
    } catch (ignore_log) {}
    return false;
  }

  auto_retry_scheduled = true;
  try {
    sessionStorage.setItem(AUTO_RETRY_KEY, JSON.stringify({ n: next }));
  } catch (ignore_set) {}

  set_status(`Retry ${next}/${AUTO_RETRY_MAX}\u2026`);
  retry_banner(`\u21BB Retrying automatically (${next}/${AUTO_RETRY_MAX})\u2026`);
  try {
    logger.info(
      `auto-retry ${next}/${AUTO_RETRY_MAX} in ${AUTO_RETRY_DELAY_MS} ms` +
        (reason ? ` \u2014 ${reason}` : '')
    );
  } catch (ignore_log) {}

  setTimeout(() => {
    try {
      window.location.reload();
    } catch (ignore_reload) {}
  }, AUTO_RETRY_DELAY_MS);
  return true;
}

// Short, actionable explanation for a failed verdict. The author's guidance is
// "just try again", so the hint says so first and only then names the harder
// remedies; the exact wording must stay short -- it is printed in the Logs panel.
function verdict_hint(verdict) {
  const v = String(verdict == null ? '' : verdict);

  if (
    /P12FD_ENTRY_MISS|SET_CLIENT_NOT_FOUND|NO_MPROTECT_ENTRY|no-observer-client|no-client|HANDOFF_WRAPPER_MISS|no-leak|no-OOB/i.test(
      v
    )
  ) {
    return 'intermittent timing/heap failure \u2014 retrying usually works; if it keeps failing clear cache from the PS5 recovery menu and power off for a few minutes';
  }

  if (/INCONCLUSIVE_TIMEOUT/i.test(v)) {
    return 'the chain stalled; retrying';
  }

  return 'try again; if it persists clear cache in the recovery menu and power off for a few minutes';
}
//#endregion

//#region Loader
const LOAD_TIMEOUT_MS = 15000;
const CACHE_TAG = String(Date.now());

// Base URL for the rest of the src/ chain. Derived from where main.js itself
// was loaded from, so if index.html fell back to the GitHub Pages copy of
// main.js, its dependencies are pulled from the same origin rather than from
// the (possibly broken) host the page is served on.
const CHAIN_BASE = (function () {
  const self = document.currentScript && document.currentScript.src;
  // Strip the trailing "src/main.js" (and any query string) to get the root
  // that contains the src/ directory.
  const m = self && self.match(/^(.*\/)src\/main\.js(?:\?.*)?$/);
  return m ? m[1] : '';
})();

function load_script(src) {
  if (CHAIN_BASE && src.indexOf('://') === -1) {
    src = CHAIN_BASE + src;
  }
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timeout loading script: ${src}`));
    }, LOAD_TIMEOUT_MS);

    function cleanup() {
      clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      script.remove();
    }

    script.src = src.includes('?') ? src : `${src}?v=${CACHE_TAG}`;
    script.onload = () => {
      cleanup();
      resolve();
    };
    script.onerror = () => {
      cleanup();
      reject(new Error(`Failed to load script: ${src}`));
    };

    document.head.appendChild(script);
  });
}
//#endregion

//#region Bootstrap
async function main() {
  await load_script('src/core.js');
  logger.init();

  version.init();

  await load_script('src/firmware/supported.js');

  if (version.console !== 5) throw new Error(`Unsupported console ${version.console}`);

  // Autodetect firmware, show it under the brand, and gate on the supported list.
  const fw_supported =
    typeof SUPPORTED_FIRMWARES !== 'undefined' && SUPPORTED_FIRMWARES.indexOf(FW_VERSION) !== -1;
  show_firmware(FW_VERSION, fw_supported);

  if (!fw_supported) {
    const list =
      typeof SUPPORTED_FIRMWARES !== 'undefined' ? SUPPORTED_FIRMWARES.join(', ') : '(none)';
    logger.info(`Firmware ${FW_VERSION} is not supported by ElNino.`);
    logger.info(`Supported firmwares: ${list}.`);
    set_status('Unsupported firmware');
    return;
  }

  logger.info(`Detected PS5 firmware ${FW_VERSION} — supported.`);

  await load_script(`src/firmware/offsets/${FW_VERSION}.js`);
  if (typeof OFFSETS === 'undefined' || OFFSETS.firmware !== FW_VERSION) {
    throw new Error(`Offsets do not match firmware ${FW_VERSION}`);
  }
  if (OFFSETS.calibrated === false) {
    logger.info(`offsets: placeholder values for ${FW_VERSION}`);
  }
  await load_script(`src/firmware/calibration/${FW_VERSION}.js`);
  if (typeof GEOMETRY === 'undefined' || GEOMETRY.firmware !== FW_VERSION) {
    throw new Error(`Calibration does not match firmware ${FW_VERSION}`);
  }
  if (!GEOMETRY.calibrated) {
    logger.info(`geometry: placeholder values for ${FW_VERSION}`);
  }
  await load_script('src/firmware/impl.js');
  await load_script('src/webkit/arw.js');
  const bootScript = /(?:\?|&)(?:full|debug|slow)=1\b/.test(window.location.search)
 ? 'src/native/boot.original.js'
 : 'src/native/boot.fast.js';
 await load_script(bootScript);
  await load_script('src/native/rop.js');
  await load_script('src/native/call.js');
  await load_script('src/native/arena.js');
  await load_script('src/userland.js');
  await load_script('src/webkit/fontranges-entry.js');

  const result = await fontranges_main();

  if (!result.ok) {
    logger.error(`verdict: ${result.verdict}`);
    logger.info(`hint: ${verdict_hint(result.verdict)}`);
    // Most of these verdicts are intermittent: reload the page automatically
    // (bounded by AUTO_RETRY_MAX) instead of asking the user to do it by hand.
    auto_retry(result.verdict);
    return;
  }

  show_success();
  auto_retry_clear();
  logger.info(`pid = ${result.verdict}`);

  // Chain is done and elfldr is up on 127.0.0.1:9021. Auto-load the Payload
  // Manager the same way the working button does: a TOP-LEVEL NAVIGATION to
  // elfldr's ?uri endpoint (NOT XHR -- a navigation to http://127.0.0.1 is not
  // mixed-content-blocked, so this works from https/GitHub too). elfldr
  // downloads + spawns pldmgr itself. We wait a moment so elfldr has bound 9021.
  try {
    // NOTE: must be an UNCOMPRESSED host. GitHub Pages (and many CDNs) gzip
    // this .elf (Content-Encoding: gzip), which elfldr's sceHttp fetch cannot
    // handle -- it mallocs Content-Length (the COMPRESSED size) and reads gzip
    // bytes, so the ELF is corrupt/truncated. raw.githubusercontent.com serves
    // it raw: application/octet-stream, real Content-Length, no gzip, 200 direct
    // (no redirect). Change the owner/repo/branch here if you fork or rename.
    const pmUrl = 'https://raw.githubusercontent.com/BreadJS/elnino/main/payloads/pldmgr_v0.6.6.elf';
    const dest = 'http://127.0.0.1:9021/?uri=' + encodeURIComponent(pmUrl);
    logger.info('');
    logger.info('=== Jailbreak complete — loading PS5 Payload Manager v0.6.6 now… ===');
    logger.info(`via elfldr: ${dest}`);
    setTimeout(() => { try { window.location.href = dest; } catch (e) {} }, 3000);
  } catch (e) {
    logger.error(`pldmgr autoload: ${(e && e.message) || e}`);
  }
}
//#endregion

//#region Firmware UI
// Shows the autodetected firmware under the brand line and colours it by support.
function show_firmware(fw, supported) {
  try {
    const el = document.getElementById('fw-detect');
    if (!el) return;
    el.textContent = `PS5 firmware ${fw} — ${supported ? 'supported' : 'not supported'}`;
    el.classList.remove('fw-ok', 'fw-bad');
    el.classList.add(supported ? 'fw-ok' : 'fw-bad');
    el.hidden = false;
  } catch (ignore) {}
}

// Updates the console status pill (e.g. "Ready" -> "Unsupported firmware").
function set_status(text) {
  try {
    const t = document.getElementById('status-text');
    if (t) t.textContent = text;
  } catch (ignore) {}
}

// Shown once when the chain succeeds: a success banner at the bottom (the green
// twin of the red restart banner) telling the user the jailbreak is done.
function show_success() {
  try {
    const el = document.getElementById('success-banner');
    if (el) {
      el.innerHTML =
        '\uD83C\uDFC4 <strong>Jailbreak complete!</strong> ElNino rode the wave all the way in &mdash; your PS5 is yours now. Go have some fun. \uD83E\uDD19';
      el.hidden = false;
    }
    set_status('Jailbroken');
  } catch (ignore) {}
}
//#endregion

main().catch((error) => {
  // core.js may itself have failed to load, so never assume logger exists here:
  // a throw in this handler would hide the auto-retry.
  try {
    logger.error((error && error.stack) || error);
    logger.info(`hint: ${verdict_hint(error && error.message)}`);
  } catch (ignore_log) {}
  auto_retry('bootstrap error');
});
