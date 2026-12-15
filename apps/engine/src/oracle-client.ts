/**
 * HTTP client for `services/oracle-modal` (specs/02_CONTRACTS.md §2).
 */
import {
  EvaluateBatchResponseSchema,
  InspectResponseSchema,
  type EvaluateBatchRequest,
  type EvaluateBatchResponse,
  type InspectResponse,
} from "@cellproof/contracts";

export class OracleError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "OracleError";
  }
}

/** Oracle interface used by the engine (mockable in tests). */
export interface OracleClient {
  inspect(filename: string, bytes: Uint8Array): Promise<InspectResponse>;
  /**
   * Evaluates a batch. `workbookBytes` is used to retry with `workbookBase64` when the oracle
   * answers 409 (cache miss / cold start).
   */
  evaluateBatch(request: EvaluateBatchRequest, workbookBytes?: Uint8Array | null): Promise<EvaluateBatchResponse>;
}

export class HttpOracleClient implements OracleClient {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 300_000,
  ) {}

  private async postJson(path: string, body: unknown): Promise<{ status: number; json: unknown; text: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* non-JSON error body */
      }
      return { status: res.status, json, text };
    } catch (err) {
      throw new OracleError(`Oracle request to ${path} failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async inspect(filename: string, bytes: Uint8Array): Promise<InspectResponse> {
    const { status, json, text } = await this.postJson("/inspect", {
      filename,
      workbookBase64: Buffer.from(bytes).toString("base64"),
    });
    if (status < 200 || status >= 300) {
      throw new OracleError(`Oracle /inspect returned HTTP ${status}: ${text.slice(0, 500)}`, status);
    }
    const parsed = InspectResponseSchema.safeParse(json);
    if (!parsed.success) throw new OracleError(`Oracle /inspect returned an invalid InspectResponse: ${parsed.error.message.slice(0, 500)}`);
    return parsed.data;
  }

  async evaluateBatch(request: EvaluateBatchRequest, workbookBytes?: Uint8Array | null): Promise<EvaluateBatchResponse> {
    let { status, json, text } = await this.postJson("/evaluate-batch", request);
    if (status === 409 && workbookBytes && !request.workbookBase64) {
      ({ status, json, text } = await this.postJson("/evaluate-batch", {
        ...request,
        workbookBase64: Buffer.from(workbookBytes).toString("base64"),
      }));
    }
    if (status < 200 || status >= 300) {
      throw new OracleError(`Oracle /evaluate-batch returned HTTP ${status}: ${text.slice(0, 500)}`, status);
    }
    const parsed = EvaluateBatchResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OracleError(`Oracle /evaluate-batch returned an invalid response: ${parsed.error.message.slice(0, 500)}`);
    }
    return parsed.data;
  }
}

/** Placeholder used when `ORACLE_MODAL_URL` is not configured. */
export class UnconfiguredOracleClient implements OracleClient {
  async inspect(): Promise<InspectResponse> {
    throw new OracleError("ORACLE_MODAL_URL is not configured", 503);
  }
  async evaluateBatch(): Promise<EvaluateBatchResponse> {
    throw new OracleError("ORACLE_MODAL_URL is not configured", 503);
  }
}
