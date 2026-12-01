import type { ModelData } from "@/components/model_dashboard/types";
import { formatPerSecondCost } from "@/utils/dataUtils";

export type PriceFields = Pick<
  ModelData,
  | "input_cost"
  | "output_cost"
  | "input_cost_per_second"
  | "output_cost_per_second"
  | "input_cost_per_audio_token"
  | "output_cost_per_audio_token"
>;

type PriceLabel = "Input" | "Output" | "Audio input" | "Audio output";

export interface PriceLine {
  label: PriceLabel;
  /** Short form for the model table. */
  value: string;
  /** Full form with the unit, for the model page and the tooltip. */
  detail: string;
}

const dollars = (amount: number): string =>
  `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

const perHour = (cost: number): string => `${dollars(cost * 3600)}/h`;

const isPositive = (cost: number | string | null | undefined): boolean => cost != null && Number(cost) > 0;

const tokenLine = (label: PriceLabel, cost: string | null): PriceLine => ({
  label,
  value: `$${cost}`,
  detail: `${label}: $${cost}/1M tokens`,
});

const audioLine = (label: PriceLabel, cost: number): PriceLine => ({
  label,
  value: dollars(cost * 1_000_000),
  detail: `${label}: ${dollars(cost * 1_000_000)}/1M tokens`,
});

const inputSecondLine = (cost: number): PriceLine => ({
  label: "Input",
  value: perHour(cost),
  detail: `Input: ${perHour(cost)} (${formatPerSecondCost(cost)})`,
});

const outputSecondLine = (cost: number): PriceLine => ({
  label: "Output",
  value: formatPerSecondCost(cost),
  detail: `Output: ${formatPerSecondCost(cost)}`,
});

/**
 * The prices to show for a model. A price of 0 is left out when the model is priced in another unit,
 * so a speech model billed by the second does not also claim to cost $0.00 per token.
 */
export const modelPriceLines = (model: PriceFields): PriceLine[] => {
  const {
    input_cost_per_second: inputSecond,
    output_cost_per_second: outputSecond,
    input_cost_per_audio_token: audioInput,
    output_cost_per_audio_token: audioOutput,
  } = model;
  const pricedBySecond = inputSecond != null || outputSecond != null;
  const showToken = (cost: string | null): boolean => cost != null && (!pricedBySecond || isPositive(cost));
  const hasOtherPrice = [model.input_cost, model.output_cost, outputSecond].some(isPositive);

  return [
    ...(showToken(model.input_cost) ? [tokenLine("Input", model.input_cost)] : []),
    ...(showToken(model.output_cost) ? [tokenLine("Output", model.output_cost)] : []),
    ...(audioInput != null && audioInput > 0 ? [audioLine("Audio input", audioInput)] : []),
    ...(audioOutput != null && audioOutput > 0 ? [audioLine("Audio output", audioOutput)] : []),
    ...(inputSecond != null && (inputSecond > 0 || !hasOtherPrice) ? [inputSecondLine(inputSecond)] : []),
    ...(outputSecond != null && (outputSecond > 0 || !isPositive(inputSecond)) ? [outputSecondLine(outputSecond)] : []),
  ];
};
