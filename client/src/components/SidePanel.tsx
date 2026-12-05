import { CloseIcon } from "./Icons";

/**
 * Slide-out panel on the right. Pushes the stage aside on wide screens, overlays it on narrow ones.
 * Stays mounted while closed (so chat keeps its scroll position) but is inert.
 */
export default function SidePanel({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <aside
      aria-label={title}
      inert={!open}
      className={`fixed inset-y-0 right-0 z-30 flex w-full max-w-sm flex-col overflow-hidden border-l border-border bg-surface-raised shadow-2xl transition-transform duration-200 md:static md:z-auto md:max-w-none md:shadow-none md:transition-[width] ${
        open ? "translate-x-0 md:w-80 lg:w-96" : "translate-x-full md:w-0 md:translate-x-0 md:border-l-0"
      }`}
    >
      <div className="flex h-full w-full flex-col md:w-80 lg:w-96">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="font-semibold">{title}</h2>
          <button
            onClick={onClose}
            aria-label={`Close ${title.toLowerCase()}`}
            className="rounded-full p-1.5 text-text-muted transition hover:bg-surface-overlay hover:text-text"
          >
            <CloseIcon />
          </button>
        </div>
        {children}
      </div>
    </aside>
  );
}
