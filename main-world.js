// Runs in the page's own JS world. Chrome won't run `javascript:` links when the
// extension's isolated content script clicks them, so content.js marks the target
// and asks this script to click it from here.
document.addEventListener('oracle-automator:click', () => {
  const el = document.querySelector('[data-oa-click]');
  if (!el) return;
  el.removeAttribute('data-oa-click');
  el.click();
});
