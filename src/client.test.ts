import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KrakenError, krakenGetAll, sortByIntervalStart } from "./client.js";

const BASE = "https://api.oegb-kraken.energy/v1";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("krakenGetAll", () => {
  beforeEach(() => vi.stubEnv("OCTOPUS_API_KEY", "sk_test"));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("follows next across 3 pages with auth on each", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ count: 5, next: `${BASE}/x/?page=2`, results: [1, 2] }))
      .mockResolvedValueOnce(json({ count: 5, next: `${BASE}/x/?page=3`, results: [3, 4] }))
      .mockResolvedValueOnce(json({ count: 5, next: null, results: [5] }));
    vi.stubGlobal("fetch", fetchMock);

    expect(await krakenGetAll("/x/", { page_size: 2 }, { auth: true })).toEqual([1, 2, 3, 4, 5]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${BASE}/x/?page_size=2`);
    expect(String(fetchMock.mock.calls[2][0])).toBe(`${BASE}/x/?page=3`);
    const auth = "Basic " + Buffer.from("sk_test:").toString("base64");
    for (const [, init] of fetchMock.mock.calls) expect(init.headers.Authorization).toBe(auth);
  });

  it("throws KrakenError with the rate-limit hint on a 429 mid-way", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(json({ next: `${BASE}/x/?page=2`, results: [1] }))
        .mockResolvedValueOnce(new Response("slow down", { status: 429 })),
    );

    const err = await krakenGetAll("/x/").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KrakenError);
    expect((err as Error).message).toContain("Rate limited by the Kraken API: wait and retry.");
    expect((err as Error).message).toContain("GET /v1/x/?page=2");
  });
});

describe("sortByIntervalStart", () => {
  it("orders results by instant across Z and +01:00 offsets", () => {
    const rows = [
      { consumption: 3, interval_start: "2026-10-25T02:00:00Z" },
      { consumption: 1, interval_start: "2026-10-25T00:30:00+01:00" }, // 23:30Z the day before
      { consumption: 2, interval_start: "2026-10-25T00:00:00Z" },
    ];
    const sorted = sortByIntervalStart({ count: 3, next_page: null, results: rows }) as { results: typeof rows };
    expect(sorted.results.map((r) => r.consumption)).toEqual([1, 2, 3]);
  });

  it("returns a non-consumption payload unchanged", () => {
    const account = { number: "A-1", properties: [] };
    expect(sortByIntervalStart(account)).toBe(account);
    const rates = { count: 1, next_page: null, results: [{ value_exc_vat: 1 }] };
    expect(sortByIntervalStart(rates)).toBe(rates);
  });
});
