const toolIcons = {
  back: 'M20 12H4m7-7-7 7 7 7',
  cube: 'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5m-9 5v10',
  plan: 'M3 3h18v18H3zM12 3v8m0 4v6m0-11h4m5 0h-1M3 14h5',
  labels: 'M3 4h9l10 10-8 8L3 11V4Zm5 3a1.3 1.3 0 1 0 0 2.6A1.3 1.3 0 1 0 8 7Z',
  add: 'M15 19h7m-3.5-3.5v7M19 10a7 7 0 1 0-14 0c0 4 7 11 7 11l2-2.3M15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  done: 'M4 12l5 5L20 6',
  controls: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z',
  settings:
    'M10 2h4l.7 2.4 2.2 1.3 2.5-.6 2 3.5-1.8 1.8v3.2l1.8 1.8-2 3.5-2.5-.6-2.2 1.3L14 22h-4l-.7-2.4-2.2-1.3-2.5.6-2-3.5 1.8-1.8v-3.2L2.6 8.6l2-3.5 2.5.6 2.2-1.3L10 2ZM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
};

export function SmartTool({
  icon,
  label,
  pressed,
  onClick,
}: {
  icon: keyof typeof toolIcons;
  label: string;
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={'smart-tool tool-' + icon}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={toolIcons[icon]} />
      </svg>
      {icon !== 'settings' && (
        <span>
          {icon === 'cube'
            ? '3D'
            : icon === 'plan'
              ? 'Top'
              : icon === 'back' && label === 'Both floors'
                ? 'Floors'
                : label}
        </span>
      )}
    </button>
  );
}
