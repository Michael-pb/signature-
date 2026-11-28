/**
 * SIGNATURE — Create Vault modal mobile usability
 *
 * Regression protection for the iPhone bug: the modal opened partly
 * off-screen, could not scroll, and its actions were cut off.
 * Root causes covered here:
 * 1. The modal is portaled to document.body, escaping the transformed
 *    .sig-reveal ancestor that hijacked position:fixed positioning.
 * 2. The card/backdrop size against the dynamic viewport (vh fallback +
 *    dvh) with safe-area insets, so the modal stays inside the visible
 *    screen in portrait and landscape.
 * 3. .sig-modal-body remains the independent vertical scroller
 *    (flex child with min-height: 0 and overflow-y: auto).
 * 4. Cancel / Authorize & Deploy live in a persistent action bar outside
 *    the scrollable body; the submit button stays bound to the form via
 *    the HTML form attribute.
 * 5. Background scrolling is locked while open and restored on close.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const modal = readFileSync(join(here, "../app/components/create-vault-modal.tsx"), "utf8");
const css = readFileSync(join(here, "../app/globals.css"), "utf8");

const cssBlock = (selector) => {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `${selector} not found in globals.css`);
  return css.slice(start, css.indexOf("}", start));
};

test("create vault modal: mobile viewport, scrolling, and actions", async (t) => {
  await t.test("modal renders through a portal to document.body (escapes transformed ancestors)", () => {
    assert.match(modal, /import \{ createPortal \} from "react-dom";/);
    assert.match(modal, /return createPortal\(/);
    assert.match(modal, /document\.body\s*\n?\s*\);/);
  });

  await t.test("backdrop sizes to the dynamic viewport with safe-area insets", () => {
    const backdrop = cssBlock(".sig-modal-backdrop {");
    assert.match(backdrop, /height: 100vh;/);
    assert.match(backdrop, /height: 100dvh;/);
    assert.match(backdrop, /env\(safe-area-inset-bottom\)/);
    assert.match(backdrop, /env\(safe-area-inset-top\)/);
    assert.match(backdrop, /position: fixed;/);
  });

  await t.test("card height is bounded with a vh fallback before dvh (portrait and landscape)", () => {
    const card = cssBlock(".sig-modal-card {");
    assert.match(card, /max-height: calc\(100vh - 2rem\);/);
    assert.match(card, /max-height: calc\(100dvh - 2rem\);/);
    const create = cssBlock(".sig-modal-create-card {");
    assert.match(create, /max-height: calc\(100vh - 2rem\);/);
    assert.match(create, /max-height: calc\(100dvh - 2rem\);/);
  });

  await t.test("modal body is the independent vertical scroller", () => {
    const body = cssBlock(".sig-modal-body {");
    assert.match(body, /overflow-y: auto;/);
    assert.match(body, /min-height: 0;/);
    assert.match(body, /flex: 1 1 auto;/);
    assert.match(body, /overscroll-behavior: contain;/);
  });

  await t.test("actions live in a persistent bar outside the form and scrollable body", () => {
    // The form carries the id the external submit button binds to.
    assert.match(modal, /<form id="create-vault-form" onSubmit=\{handleSubmit\}/);
    assert.match(modal, /form="create-vault-form"/);
    // The action bar renders after the form has closed (i.e. it is not
    // inside the form or the scrollable body).
    const formClose = modal.indexOf("</form>");
    const actionsBar = modal.indexOf('className="sig-modal-actions"');
    assert.ok(formClose !== -1 && actionsBar > formClose, "action bar must follow the closing </form>");
    // The bar is a non-shrinking sibling pinned in the card's flex column.
    const bar = cssBlock(".sig-modal-actions {");
    assert.match(bar, /flex-shrink: 0;/);
    assert.match(bar, /env\(safe-area-inset-bottom\)/);
  });

  await t.test("short/landscape viewports tighten modal spacing", () => {
    assert.match(css, /@media \(max-width: 560px\), \(max-height: 480px\)/);
  });

  await t.test("portal is guarded by a mounted state so prerendering never touches document", () => {
    assert.match(modal, /const \[mounted, setMounted\] = useState\(false\);/);
    assert.match(modal, /useEffect\(\(\) => \{\s*setMounted\(true\);\s*\}, \[\]\);/);
    assert.match(modal, /if \(!isOpen \|\| !mounted\) return null;/);
    // The guard must be declared before the portal call.
    assert.ok(modal.indexOf("!mounted") < modal.indexOf("return createPortal("));
  });

  await t.test("background scroll is locked while open and restored on close", () => {
    assert.match(modal, /const originalOverflow = document\.body\.style\.overflow;/);
    assert.match(modal, /document\.body\.style\.overflow = "hidden";/);
    assert.match(modal, /document\.body\.style\.overflow = originalOverflow;/);
  });
});
