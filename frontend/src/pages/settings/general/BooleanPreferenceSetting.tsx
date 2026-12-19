import type { ReactNode } from "react";

import type { SettingsController } from "../settingsTypes";
import { SettingCard } from "./SettingCard";
import { Switch } from "../../../components/ui/Switch";

type BooleanPreferenceKey = "auto_execute_flow" | "auto_trim_silence";

type BooleanPreferenceSettingProps = {
  controller: SettingsController;
  preferenceKey: BooleanPreferenceKey;
  icon: ReactNode;
  title: string;
  description: string;
  enabledMessage: string;
  disabledMessage: string;
};

export function BooleanPreferenceSetting({
  controller,
  preferenceKey,
  icon,
  title,
  description,
  enabledMessage,
  disabledMessage,
}: BooleanPreferenceSettingProps) {
  const { settings, updatePreferences } = controller;
  const enabled = settings?.[preferenceKey] ?? false;

  return (
    <SettingCard
      icon={icon}
      title={title}
      description={description}
      actions={
        <Switch
          checked={enabled}
          aria-label={title}
          onCheckedChange={async (nextValue) => {
            if (!settings) return;
            const patch = preferenceKey === "auto_execute_flow"
              ? { auto_execute_flow: nextValue }
              : { auto_trim_silence: nextValue };
            await updatePreferences(
              patch,
              nextValue ? enabledMessage : disabledMessage,
            );
          }}
        />
      }
    />
  );
}
