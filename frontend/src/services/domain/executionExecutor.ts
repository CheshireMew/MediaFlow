import {
  createTaskExecutionOutcome,
  type ExecutionOutcome,
} from "./taskSubmission";
import type { PipelineRequest } from "../../types/api";
import { apiClient } from "../../api/client";

export async function executeTaskSubmission(request: PipelineRequest): Promise<ExecutionOutcome> {
  const response = await apiClient.runPipeline(request);
  return { ...createTaskExecutionOutcome(response), request };
}

export async function executeBackendDirectCall<TInput, TResult, TPayload = TInput>(args: {
  payload: TInput;
  normalizePayload?: (payload: TInput) => TPayload;
  backendCall: (payload: TPayload) => Promise<TResult>;
  normalizeResult?: (result: TResult, payload: TPayload) => TResult;
}): Promise<TResult> {
  const normalizedPayload = args.normalizePayload
    ? args.normalizePayload(args.payload)
    : (args.payload as unknown as TPayload);

  const result = await args.backendCall(normalizedPayload);

  return args.normalizeResult ? args.normalizeResult(result, normalizedPayload) : result;
}
