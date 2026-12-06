/** The admin's few icons: 16px, 1.5px stroke, currentColor, hidden from screen readers. */
function Icon({ d }: { d: string }) {
  return (
    <svg
      className="icon"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={d} />
    </svg>
  );
}

export const ChevronRight = () => <Icon d="M6 3.5 10.5 8 6 12.5" />;
export const ChevronLeft = () => <Icon d="M10 3.5 5.5 8l4.5 4.5" />;
export const Plus = () => <Icon d="M8 3v10M3 8h10" />;
export const OpenNew = () => <Icon d="M9 3h4v4M13 3 7.5 8.5M11.5 9.5V13H3V4.5h3.5" />;
export const Key = () => <Icon d="M10 2.75a3.25 3.25 0 1 1-2.9 4.72L2.75 11.8v1.45h1.5v-1.2h1.3v-1.3h1.3l1.2-1.2A3.25 3.25 0 0 1 10 2.75Zm.6 2.1h.01" />;
export const Warning = () => <Icon d="M8 2.5 14 13H2L8 2.5Zm0 4v3m0 1.75h.01" />;
