import type { ContentfulStatusCode } from 'hono/utils/http-status';

/** Erro com status HTTP. Na v1 sai como { data: null, error }; na v2 como { data: null, success: false, error }. */
export class HttpError extends Error {
  constructor(public status: ContentfulStatusCode, msg: string) { super(msg); }
}
