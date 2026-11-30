const MIRRORED_PRICING_KEY = /^(input|output)_cost_per_(token|character)$|cache_(read|creation)_input_token_cost|^tiered_pricing$/;

/**
 * Drop unset prices from the model_info a form is about to save.
 *
 * /model/info lists prices a deployment does not have as null. The proxy reads a null price in
 * model_info as "remove this price", so echoing the loaded blob back deletes prices that were
 * stored in the meantime. An operator clears a price through litellm_params, which is unaffected.
 */
export const withoutUnsetPricing = (modelInfo: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(modelInfo).filter(([key, value]) => value !== null || !MIRRORED_PRICING_KEY.test(key)),
  );
