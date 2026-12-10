const FITTED_PROPERTIES = ['top', 'left', 'width', 'height'] as const;

/** Keeps a `position: fixed` element on exactly the part of the page that is visible, which an on-screen keyboard
 *  shrinks and scrolls without changing the layout viewport (iOS, and Android by default). Returns the undo. */
export function fitToVisualViewport(element: HTMLElement): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => undefined;
  const fit = () => {
    element.style.top = `${viewport.offsetTop}px`;
    element.style.left = `${viewport.offsetLeft}px`;
    element.style.width = `${viewport.width}px`;
    element.style.height = `${viewport.height}px`;
  };
  fit();
  viewport.addEventListener('resize', fit);
  viewport.addEventListener('scroll', fit);
  return () => {
    viewport.removeEventListener('resize', fit);
    viewport.removeEventListener('scroll', fit);
    for (const property of FITTED_PROPERTIES) element.style.removeProperty(property);
  };
}
