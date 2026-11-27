import i18n from "../../i18n";
import { toast } from "../../utils/toast";
import {
  isAiTranslationSetupRequiredError,
  isCliTranscriptionSetupRequiredError,
} from "../domain/executionAccess";
import { NavigationService } from "./navigation";

// Only interactive entry points call this. Domain services just report the reason.
export function handleExecutionSetupError(error: unknown): boolean {
  if (isAiTranslationSetupRequiredError(error)) {
    toast.warning(i18n.t("setup.aiRequired", { ns: "common" }), 3500);
    NavigationService.navigate("settings", { settings_tab: "llm" });
    return true;
  }
  if (isCliTranscriptionSetupRequiredError(error)) {
    const path = error.path ?? "";
    toast.warning(i18n.t(path ? "setup.cliInvalid" : "setup.cliRequired", { ns: "common", path }), 5000);
    NavigationService.navigate("settings", { settings_tab: "general" });
    return true;
  }
  return false;
}
