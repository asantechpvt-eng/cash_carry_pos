// Minimal next/server stand-in for unit tests (see test-loader.mjs).
// Only NextResponse.json is ever called by the code under test, and
// only inside route helpers the store tests never invoke — this
// exists so importing lib/api.ts does not fail on `next/server`.
export class NextResponse {
  constructor(body, init) {
    this.body = body ?? null;
    this.status = init?.status ?? 200;
    this.headers = new Map(Object.entries(init?.headers ?? {}));
  }

  static json(data, init) {
    return new NextResponse(JSON.stringify(data), {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
  }
}
