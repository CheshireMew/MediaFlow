import type { ButtonHTMLAttributes } from "react";

type SwitchProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> & {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  size?: "sm" | "md";
};

export function Switch({ checked, onCheckedChange, size = "md", className = "", ...props }: SwitchProps) {
  return (
    <button
      {...props}
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      className={`relative shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        size === "sm" ? "h-5 w-9" : "h-6 w-11"
      } ${checked ? "bg-indigo-500" : "bg-white/10"} ${className}`}
    >
      <span aria-hidden="true" className={`absolute left-0 h-4 w-4 rounded-full bg-white shadow transition-transform ${
        size === "sm"
          ? `top-0.5 ${checked ? "translate-x-[18px]" : "translate-x-0.5"}`
          : `top-1 ${checked ? "translate-x-6" : "translate-x-1"}`
      }`} />
    </button>
  );
}
