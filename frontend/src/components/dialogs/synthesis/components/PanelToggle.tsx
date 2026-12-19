import { Switch } from "../../../ui/Switch";

type PanelToggleProps = {
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  enableTitle: string;
  disableTitle: string;
  disabled?: boolean;
};

export function PanelToggle({
  enabled,
  onToggle,
  enableTitle,
  disableTitle,
  disabled = false,
}: PanelToggleProps) {
  return (
    <Switch
      size="sm"
      checked={enabled}
      aria-label={enabled ? disableTitle : enableTitle}
      onCheckedChange={onToggle}
      disabled={disabled}
      title={enabled ? disableTitle : enableTitle}
    />
  );
}
