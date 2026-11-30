import { describe, expect, it } from "vitest";
import { withoutUnsetPricing } from "./modelPricingInfo";

describe("withoutUnsetPricing", () => {
  it.each([
    "input_cost_per_token",
    "output_cost_per_token",
    "input_cost_per_character",
    "output_cost_per_character",
    "cache_read_input_token_cost",
    "explicit_cache_read_input_token_cost",
    "cache_creation_input_token_cost",
    "cache_creation_input_token_cost_above_1hr",
    "cache_creation_input_token_cost_above_12hr_above_272k_tokens_flex",
    "tiered_pricing",
  ])("drops an unset %s", (key) => {
    expect(withoutUnsetPricing({ id: "m1", [key]: null })).toEqual({ id: "m1" });
  });

  it("keeps set prices, including zero", () => {
    const info = { input_cost_per_token: 0, cache_read_input_token_cost: 4e-7 };
    expect(withoutUnsetPricing(info)).toEqual(info);
  });

  it("keeps null outside pricing, where it clears a setting", () => {
    const info = { subscription_assignment: null, cost_per_ptu_per_hour: null, ptu_count: null, team_id: null };
    expect(withoutUnsetPricing(info)).toEqual(info);
  });
});
