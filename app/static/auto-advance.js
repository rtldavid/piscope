/* Auto-advance timer that cycles the single view through the cameras.
 * setupAutoAdvance is idempotent and keeps a running countdown; resetAutoAdvance restarts it. */
let advanceTimer = null;

function stopAutoAdvance() {
  if (advanceTimer) { clearInterval(advanceTimer); advanceTimer = null; }
}

function setupAutoAdvance() {
  const want = effAdvance() && !effGrid() && cameras.length > 1;
  if (!want) { stopAutoAdvance(); return; }
  if (!advanceTimer) {
    const ms = Math.max(5, Math.min(60, display.interval || 10)) * 1000;
    advanceTimer = setInterval(() => show(current + 1), ms);
  }
}

function resetAutoAdvance() {
  stopAutoAdvance();
  setupAutoAdvance();
}
