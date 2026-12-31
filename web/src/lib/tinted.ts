/** Text in a calendar's own color, darkened in the light theme so it can be read. */
export const tinted = (color: string) => `color-mix(in srgb, ${color} var(--tint), var(--color-ink))`;
