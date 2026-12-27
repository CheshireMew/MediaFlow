import { useCallback, useRef, useState, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";

export function ActionMenu({ items, label, children, disabled, className = "" }: {
  items: ContextMenuItem[];
  label?: string;
  children?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("common");
  const trigger = useRef<HTMLButtonElement>(null);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const close = useCallback(() => setPoint(null), []);
  const name = label ?? t("moreActions");
  const open = () => {
    const rect = trigger.current?.getBoundingClientRect();
    if (rect) setPoint({ x: rect.left, y: rect.bottom + 6 });
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`action-menu-trigger ${className}`}
        title={name}
        aria-label={name}
        aria-haspopup="menu"
        aria-expanded={Boolean(point)}
        disabled={disabled}
        onClick={point ? close : open}
        onKeyDown={event => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            open();
          }
        }}
      >
        {children ?? <Ellipsis size={18} />}
      </button>
      {point && <ContextMenu items={items} position={point} onClose={close} ariaLabel={name} anchor={trigger} />}
    </>
  );
}
