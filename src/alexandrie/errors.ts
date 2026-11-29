/** Error returned by the Alexandrie backend (non-2xx or `status: "error"`). */
export class AlexandrieApiError extends Error {
  override readonly name = 'AlexandrieApiError';
  constructor(
    readonly status: number,
    message: string,
    readonly method?: string,
    readonly path?: string,
  ) {
    super(message);
  }

  /** Human/agent friendly message including a hint on how to proceed. */
  toAgentMessage(): string {
    const hint = hintForStatus(this.status);
    return `Alexandrie API error ${this.status}${this.method ? ` on ${this.method} ${this.path}` : ''}: ${this.message}${hint ? ` – ${hint}` : ''}`;
  }
}

/** Authentication against Alexandrie failed (bad credentials, 2FA, disabled login …). */
export class AlexandrieAuthError extends Error {
  override readonly name = 'AlexandrieAuthError';
}

/** Input that passed schema validation but is semantically invalid. */
export class ToolInputError extends Error {
  override readonly name = 'ToolInputError';
}

/** Raised when an optimistic-concurrency check fails. */
export class ConflictError extends Error {
  override readonly name = 'ConflictError';
}

function hintForStatus(status: number): string | undefined {
  switch (status) {
    case 400:
      return 'the request was rejected as invalid; check the arguments.';
    case 401:
      return 'the service account session is not valid.';
    case 403:
      return 'the service account lacks permission for this node or action.';
    case 404:
      return 'the node/resource does not exist or is not visible to the service account.';
    case 409:
      return 'conflict with the current state; reload and retry.';
    case 413:
      return 'payload too large.';
    case 429:
      return 'rate limited; wait before retrying.';
    default:
      return status >= 500 ? 'server-side error in Alexandrie; retry later.' : undefined;
  }
}

export function errorToAgentMessage(err: unknown): string {
  if (err instanceof AlexandrieApiError) return err.toAgentMessage();
  if (err instanceof AlexandrieAuthError) return `Authentication with Alexandrie failed: ${err.message}`;
  if (err instanceof ToolInputError) return `Invalid input: ${err.message}`;
  if (err instanceof ConflictError) return `Conflict: ${err.message}`;
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return 'The request to Alexandrie timed out or was cancelled.';
  }
  if (err instanceof Error) return `Unexpected error: ${err.message}`;
  return 'Unexpected error.';
}
