import { getApiUrl } from "./runtime";
import { ApiError } from "./errors";
import type { ApiErrorResponse } from "../types/generatedApi";

export async function request<T>(
    endpoint: string,
    options: RequestInit = {},
    timeoutMs: number = 30_000,
    parseResponse?: (response: Response) => Promise<T>,
): Promise<T> {
  const url = getApiUrl(endpoint);

  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };

  // Only set JSON content-type if body is not FormData
  if (!(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }

  const controller = new AbortController();
  let didTimeout = false;
  const handleCallerAbort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) {
    handleCallerAbort();
  } else {
    options.signal?.addEventListener("abort", handleCallerAbort, { once: true });
  }
  const timeout = setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, timeoutMs);

  try {
    const res = await fetch(url, {
      ...options,
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      let errorMessage = `API request failed: ${res.status} ${res.statusText}`;
      let errorCode: string | undefined;
      let errorDetails: Record<string, unknown> = {};
      try {
        const errorText = await res.text();
        try {
          const errorJson = JSON.parse(errorText) as Partial<ApiErrorResponse> & {
            detail?: string;
          };
          if (errorJson.message) errorMessage = errorJson.message;
          else if (errorJson.detail) errorMessage = errorJson.detail;
          else errorMessage = errorText;
          errorCode = typeof errorJson.code === "string" ? errorJson.code : undefined;
          errorDetails =
            errorJson.details && typeof errorJson.details === "object"
              ? errorJson.details as Record<string, unknown>
              : {};
        } catch {
          if (errorText) errorMessage = errorText;
        }
      } catch {
        if (controller.signal.aborted) throw controller.signal.reason;
      }
      throw new ApiError(errorMessage, {
        endpoint,
        kind: "http",
        status: res.status,
        code: errorCode,
        details: errorDetails,
      });
    }

    if (parseResponse) {
      return await parseResponse(res);
    }

    // Check content type before parsing json
    const contentType = res.headers.get("content-type");
    if (contentType && contentType.indexOf("application/json") !== -1) {
      return (await res.json()) as T;
    }
    // For non-JSON responses (like void actions), return generic success if needed
    return {} as T;
  } catch (error: unknown) {
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted) {
      if (didTimeout) {
        throw new ApiError(`Request to ${endpoint} timed out after ${timeoutMs}ms`, {
          endpoint,
          kind: "timeout",
          cause: error,
        });
      }
      throw new ApiError(`Request to ${endpoint} was aborted`, {
        endpoint,
        kind: "aborted",
        cause: error,
      });
    }
    throw new ApiError(
      error instanceof Error ? error.message : "An unexpected network error occurred",
      {
        endpoint,
        kind: "network",
        cause: error,
      },
    );
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", handleCallerAbort);
  }
}
