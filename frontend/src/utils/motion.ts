/**
 * Canonical Samina Studio MD3 motion tokens for Framer Motion.
 * Mirrors the CSS custom properties defined in `frontend/src/index.css`.
 */

/** MD3 emphasized decelerate — crisp, authoritative, zero bounce. */
export const MD3_EASE_STANDARD = [0.2, 0, 0, 1] as const;

/** Shared sliding-pill spring for nav tabs, segmented switches, and filter bars. */
export const MD3_PILL_SPRING = {
  type: "spring",
  stiffness: 560,
  damping: 38,
  mass: 0.55,
} as const;

/** Snappy popover / dropdown / tooltip entrance & exit (130ms). */
export const MD3_POPOVER_TRANSITION = {
  duration: 0.13,
  ease: MD3_EASE_STANDARD,
} as const;

/** Subtle drawer / sidebar / panel slide-in (160ms). */
export const MD3_PANEL_TRANSITION = {
  duration: 0.16,
  ease: MD3_EASE_STANDARD,
} as const;
