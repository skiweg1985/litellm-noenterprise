import { describe, expect, it } from "vitest";
import { modelPriceLines, type PriceFields } from "./modelPriceLines";

const NO_PRICE: PriceFields = { input_cost: null, output_cost: null };

const rows = (fields: Partial<PriceFields>) =>
  modelPriceLines({ ...NO_PRICE, ...fields }).map(({ label, value }) => `${label} ${value}`);

const details = (fields: Partial<PriceFields>) =>
  modelPriceLines({ ...NO_PRICE, ...fields }).map(({ detail }) => detail);

describe("modelPriceLines", () => {
  it("returns nothing for a model without a price", () => {
    expect(rows({})).toEqual([]);
  });

  it("keeps token prices, including an explicit 0", () => {
    expect(rows({ input_cost: "1.50", output_cost: "0.00" })).toEqual(["Input $1.50", "Output $0.00"]);
  });

  it("shows an input price per second as price per hour and keeps the exact rate", () => {
    expect(rows({ input_cost_per_second: 0.000833333333333 })).toEqual(["Input $3.00/h"]);
    expect(details({ input_cost_per_second: 0.000833333333333 })).toEqual(["Input: $3.00/h ($0.000833/s)"]);
    expect(rows({ input_cost_per_second: 0.000566666666667 })).toEqual(["Input $2.04/h"]);
    expect(rows({ input_cost_per_second: 0.000283333333333 })).toEqual(["Input $1.02/h"]);
  });

  it("adds audio token prices to text token prices", () => {
    const realtime = {
      input_cost: "4.00",
      output_cost: "24.00",
      input_cost_per_audio_token: 0.000032,
      output_cost_per_audio_token: 0.000064,
    };
    expect(rows(realtime)).toEqual(["Input $4.00", "Output $24.00", "Audio input $32.00", "Audio output $64.00"]);
    expect(details(realtime)[2]).toBe("Audio input: $32.00/1M tokens");
  });

  it("leaves out audio prices of 0", () => {
    const fields = { input_cost: "1.00", input_cost_per_audio_token: 0, output_cost_per_audio_token: 0 };
    expect(rows(fields)).toEqual(["Input $1.00"]);
  });

  it("leaves out token prices of 0 for a model priced per second", () => {
    const fields = { input_cost: "0.00", output_cost: "0.00", input_cost_per_second: 0.001 };
    expect(rows(fields)).toEqual(["Input $3.60/h"]);
  });

  it("leaves out an output price of 0 per second next to an input price per second", () => {
    expect(rows({ input_cost_per_second: 0.0001, output_cost_per_second: 0 })).toEqual(["Input $0.36/h"]);
  });

  it("leaves out an input price of 0 per second next to another price", () => {
    expect(rows({ input_cost: "1.50", input_cost_per_second: 0 })).toEqual(["Input $1.50"]);
    expect(rows({ input_cost_per_second: 0, output_cost_per_second: 0.4 })).toEqual(["Output $0.40/s"]);
  });

  it("shows an explicit 0 per second when it is the only price", () => {
    expect(rows({ input_cost_per_second: 0 })).toEqual(["Input $0.00/h"]);
  });

  it("keeps video prices per second of output", () => {
    expect(rows({ input_cost: "0.60", output_cost: "0.00", output_cost_per_second: 0.015 })).toEqual([
      "Input $0.60",
      "Output $0.015/s",
    ]);
  });
});
