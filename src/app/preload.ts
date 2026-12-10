// Route-level split: the library must not download MapLibre and the editor until a film is opened.
export const loadEditor = () => import('./editor/Editor');

/** Warms the editor chunk (MapLibre included) once the user shows intent to open a film. */
export function preloadEditor(): void {
  void loadEditor();
}
