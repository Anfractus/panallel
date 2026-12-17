// Small line icons, drawn in the text color.
const common = { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export function FolderIcon() {
  return (
    <svg {...common} aria-hidden="true">
      <path d="M1.75 4.25a1 1 0 0 1 1-1h3.1l1.4 1.5h5.999a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z" />
    </svg>
  );
}

export function ChangesIcon() {
  return (
    <svg {...common} aria-hidden="true">
      <path d="M4.5 2.5v6M1.5 5.5h6M9 11h5.5" />
      <rect x="1.25" y="1.25" width="13.5" height="13.5" rx="2" strokeWidth="1.1" opacity="0.55" />
    </svg>
  );
}
