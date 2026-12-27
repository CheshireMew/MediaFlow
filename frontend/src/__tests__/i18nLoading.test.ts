import { afterAll, describe, expect, it } from "vitest";
import i18n, {
  getStartupStatusFallback,
  initI18nWithNamespaces,
} from "../i18n";
import { translateMediaError, translateTaskMessage } from "../services/ui/taskMessage";

describe("i18n loading paths", () => {
  afterAll(async () => {
    await initI18nWithNamespaces("zh", ["common"]);
  });

  it("sources startup fallbacks from the eager Chinese common resource", () => {
    expect(getStartupStatusFallback("checkingHealth")).toBe(
      "已发现后端，正在检查服务健康状态...",
    );
    expect(getStartupStatusFallback("ready")).toBe("后端已就绪。");
  });

  it.each([
    [
      "zh",
      "后端已就绪。",
      "启用",
      "停用",
      "正在执行步骤：下载",
    ],
    [
      "en",
      "Backend is ready.",
      "Enable",
      "Disable",
      "Running step: Download",
    ],
    [
      "ja",
      "バックエンドの準備ができました。",
      "有効にする",
      "無効にする",
      "ステップを実行中：ダウンロード",
    ],
  ] as const)(
    "loads localized UI resources for %s",
    async (
      language,
      readyText,
      enableText,
      disableText,
      taskMessageText,
    ) => {
      await initI18nWithNamespaces(language, [
        "common",
        "taskmonitor",
      ]);
      expect(i18n.t("startup.status.ready")).toBe(readyText);
      expect(i18n.t("common:enable")).toBe(enableText);
      expect(i18n.t("common:disable")).toBe(disableText);
      expect(
        translateTaskMessage(i18n.t, {
          message_code: "pipeline_step_running",
          message_params: { step: "download" },
        }),
      ).toBe(taskMessageText);
      expect(translateMediaError(i18n.t, "access_denied", "raw")).toBe(({
        zh: "平台拒绝访问，请检查链接和访问权限。",
        en: "The site denied access. Check the link and permissions.",
        ja: "アクセスが拒否されました。リンクとアクセス権を確認してください。",
      })[language]);
      expect(translateMediaError(i18n.t, "new_error", "diagnostic")).toBe("diagnostic");
    },
  );

  it("loads the English fallback before initialization returns", async () => {
    await initI18nWithNamespaces("ja", ["common"]);

    expect(i18n.hasResourceBundle("en", "common")).toBe(true);
    expect(i18n.options.fallbackLng).toBe("en");
  });
});
