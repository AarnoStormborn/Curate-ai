const STATUS = { invalid: 400, not_found: 404, conflict: 409, limit: 429 } as const;
const CODE = { invalid: "invalid_request", not_found: "not_found", conflict: "conflict", limit: "limit_reached" } as const;

/** A rule the caller broke; the app turns it into a response. */
export class RuleError extends Error {
  readonly status: (typeof STATUS)[keyof typeof STATUS];
  readonly error: string;
  constructor(code: keyof typeof STATUS, message: string, error: string = CODE[code]) {
    super(message);
    this.status = STATUS[code];
    this.error = error;
  }
}

/** A job failure whose message is safe to show the user. Anything else is replaced by a generic one. */
export class UserFacingError extends Error {}
