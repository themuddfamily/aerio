/**
 * Class names the main-process message sanitizer puts on blocked-image placeholders. They are the only
 * classes message markup may carry into the app document: the sanitizer emits them and the renderer keeps
 * nothing else, so both sides read this one list.
 */
export const MESSAGE_PLACEHOLDER_CLASSES: readonly string[] = ['remote-image-blocked', 'remote-image-compact', 'remote-image-tracker', 'remote-image-proportional']
