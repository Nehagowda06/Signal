/**
 * Copies text. Some browsers and embedded views refuse the clipboard API, so this falls back to copying a selection.
 * Resolves true only when a copy was accepted; the caller tells the user either way.
 */
export async function copyText(text, { nav = globalThis.navigator, doc = globalThis.document } = {}) {
  const written = await Promise.resolve().then(() => nav.clipboard.writeText(text)).then(() => true, () => false);
  return written || selectionCopy(text, doc);
}

function selectionCopy(text, doc) {
  let field;
  try {
    field = doc.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.style.position = 'fixed';
    field.style.opacity = '0';
    (doc.querySelector('[role="dialog"]') ?? doc.body).appendChild(field); // inside an open dialog, if any
    field.select();
    return doc.execCommand('copy') === true;
  } catch {
    return false;
  } finally {
    field?.remove(); // the text (it can be an API key) never stays in the page
  }
}
