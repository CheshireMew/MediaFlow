import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { isKeyboardEventComposing } from '../../utils/keyboardShortcuts';

export interface ContextMenuItem {
  label: string;
  onClick: () => void;
  shortcut?: string;
  title?: string;
  icon?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
}

interface ContextMenuProps {
  items: ContextMenuItem[];
  position: { x: number; y: number } | null;
  onClose: () => void;
  ariaLabel?: string;
  anchor?: React.RefObject<HTMLButtonElement | null>;
}

export function ContextMenu({ items, position, onClose, ariaLabel, anchor }: ContextMenuProps) {
  const { t } = useTranslation('common');
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const restoreFocusRef = useRef(true);

  // Position the portal before paint, including menus opened near the window edges.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!position || !menu) return;
    const rect = menu.getBoundingClientRect();
    const trigger = anchor?.current?.getBoundingClientRect();
    const right = window.innerWidth - rect.width - 8;
    const bottom = window.innerHeight - rect.height - 8;
    let { x, y } = position;
    if (trigger && x > right) x = trigger.right - rect.width;
    if (trigger && y > bottom) y = trigger.top - rect.height - 6;
    menu.style.left = `${Math.max(8, Math.min(x, right))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, bottom))}px`;
  }, [anchor, position, items]);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node) && !anchor?.current?.contains(event.target as Node)) {
        restoreFocusRef.current = false;
        onClose();
      }
    };
    
    // Handle Esc key
    const handleKeyDown = (event: KeyboardEvent) => {
        if (isKeyboardEventComposing(event)) {
          return;
        }

        if(event.key === 'Escape') onClose();
    }

    const dismiss = (event: Event) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    };
    if (position) {
      restoreFocusRef.current = true;
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("keydown", handleKeyDown);
      if (anchor) {
        window.addEventListener("resize", onClose);
        document.addEventListener("scroll", dismiss, true);
      }
      const timer = window.setTimeout(() => {
        (itemRefs.current.find((item) => item && !item.disabled) ?? menuRef.current)?.focus();
      }, 0);
      return () => {
        window.clearTimeout(timer);
        window.removeEventListener("resize", onClose);
        document.removeEventListener("scroll", dismiss, true);
        document.removeEventListener("mousedown", handleClickOutside);
        document.removeEventListener("keydown", handleKeyDown);
        if (restoreFocusRef.current && previouslyFocused?.isConnected) previouslyFocused.focus();
      };
    }

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [position, onClose, anchor]);

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isKeyboardEventComposing(event.nativeEvent)) return;
    const enabledItems = itemRefs.current.filter(
      (item): item is HTMLButtonElement => Boolean(item && !item.disabled),
    );
    if (enabledItems.length === 0) return;

    const currentIndex = enabledItems.indexOf(document.activeElement as HTMLButtonElement);
    let targetIndex: number | null = null;
    if (event.key === 'ArrowDown') targetIndex = (currentIndex + 1) % enabledItems.length;
    if (event.key === 'ArrowUp') targetIndex = (currentIndex - 1 + enabledItems.length) % enabledItems.length;
    if (event.key === 'Home') targetIndex = 0;
    if (event.key === 'End') targetIndex = enabledItems.length - 1;

    if (targetIndex !== null) {
      event.preventDefault();
      event.stopPropagation();
      enabledItems[targetIndex].focus();
      return;
    }

    if (event.key === 'Tab') {
      restoreFocusRef.current = false;
      onClose();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  if (!position) return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      aria-label={ariaLabel ?? t('contextMenu')}
      onKeyDown={handleMenuKeyDown}
      className="fixed w-max z-[120] bg-[var(--surface-raised)] border border-white/10 rounded-xl shadow-2xl p-1 min-w-[174px] max-h-[80vh] max-w-[calc(100vw-16px)] overflow-y-auto text-slate-100 select-none"
    >
      {items.map((item, index) => (
        item.separator ? (
            <div key={index} role="separator" className="h-[1px] bg-slate-700 my-1 mx-2" />
        ) : (
            <button
            key={index}
            ref={(node) => { itemRefs.current[index] = node; }}
            type="button"
            role="menuitem"
            title={item.title}
            onClick={() => {
                if(!item.disabled) {
                    item.onClick();
                    onClose();
                }
            }}
            disabled={item.disabled}
            className={`
                w-full rounded-lg text-left px-3 py-2 text-sm flex items-center gap-2.5
                ${item.danger ? 'text-red-400 hover:bg-red-900/20' : 'text-slate-200 hover:bg-slate-700'}
                ${item.disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}
                transition-colors focus-visible:outline-none focus-visible:bg-slate-700 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-400
            `}
            >
            {item.icon}
            <span className="flex-1">{item.label}</span>
            {item.shortcut && (
                <span className="text-xs text-slate-400 ml-4 font-mono">{item.shortcut}</span>
            )}
            </button>
        )
      ))}
    </div>,
    document.body
  );
}
