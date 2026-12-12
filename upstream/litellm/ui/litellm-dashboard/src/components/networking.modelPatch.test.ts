import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { modelPatchUpdateCall } from "./networking";

describe("modelPatchUpdateCall", () => {
  const originalFetch = global.fetch;
  const mockFetch = vi.fn<typeof fetch>();

  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockImplementation(async () => new Response("{}", { status: 200 }));
    global.fetch = mockFetch;
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  const sentBody = () => JSON.parse(String(mockFetch.mock.calls[0][1]?.body));

  it("preserves the holder and suggested action on a subscription name conflict", async () => {
    const body = {
      error: {
        type: "subscription_name_conflict",
        message: "Add the subscription to the existing model.",
        provider_specific_fields: { model_id: "m2", model_name: "shared" },
      },
    };
    mockFetch.mockResolvedValueOnce(Response.json(body, { status: 409 }));
    await expect(modelPatchUpdateCall("token", { model_name: "shared" }, "m1")).rejects.toMatchObject({
      status: 409,
      message: body.error.message,
      body,
    });
  });

  it("does not echo unset prices from the loaded model_info, which the proxy would delete", async () => {
    await modelPatchUpdateCall(
      "token",
      {
        litellm_params: { tpm: 100, cache_read_input_token_cost: 4e-7 },
        model_info: { id: "m1", input_cost_per_token: 0, cache_read_input_token_cost: null, team_id: null },
      },
      "m1",
    );
    expect(sentBody().litellm_params).toEqual({ tpm: 100, cache_read_input_token_cost: 4e-7 });
    expect(sentBody().model_info).toEqual({ id: "m1", input_cost_per_token: 0, team_id: null });
  });

  it("still clears a price that the operator emptied in the form", async () => {
    await modelPatchUpdateCall(
      "token",
      { litellm_params: { cache_read_input_token_cost: null }, model_info: { id: "m1" } },
      "m1",
    );
    expect(sentBody().litellm_params).toEqual({ cache_read_input_token_cost: null });
  });

  it("leaves a body without model_info alone", async () => {
    await modelPatchUpdateCall("token", { blocked: true }, "m1");
    expect(sentBody()).toEqual({ blocked: true });
  });
});
