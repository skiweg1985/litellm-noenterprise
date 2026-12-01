import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Pencil } from "lucide-react";
import { Field, FieldLabel } from "@/components/ui/field";
import { StatusBadge } from "@/components/shared/table_cells/status_badge";
import { ErrorMessage, LoadingCard } from "../SubscriptionPage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  getModelWeights,
  saveModelWeights,
  type ModelWeights,
  type ModelWeightsStatus,
} from "@/lib/http/subscriptionFairUse";
import { fairUseKey, polling, type Session, useSaveSetting } from "./queries";
import { buildOverrides, formatWeight, overrideDraft, type OverrideDraft } from "./presentation";
import { FairUseTable, NameCell, NumberCell } from "./FairUseTable";

const pricingLabels = {
  list: "List price",
  factor: "Custom factor",
  prices: "Custom prices",
  like: "Matched price",
  unpriced: "No price",
};
const modes = { default: "Use list price", like: "Same as model…", factor: "Factor", prices: "Set prices" };
function OverrideEditor({
  session,
  data,
  model,
  close,
}: {
  session: Session;
  data: ModelWeightsStatus;
  model: string;
  close: () => void;
}) {
  const [draft, setDraft] = useState(() => overrideDraft(data.overrides[model]));
  const save = useSaveSetting(
    session,
    ["model-weights"],
    (overrides: ModelWeights) => saveModelWeights(session.accessToken, overrides),
    close,
  );
  const id = useId();
  const list = id + "-models";
  const likeTarget = draft.like.trim();
  const targetRule = data.overrides[likeTarget];
  const inheritsPrices = targetRule && "like" in targetRule;
  const usedAsTarget = Object.values(data.overrides).some((rule) => "like" in rule && rule.like === model);
  const wouldChain = likeTarget === model || inheritsPrices || usedAsTarget;
  const invalidTarget = draft.mode === "like" && wouldChain;
  const related = [...new Set([data.reference_model, ...data.models.map((row) => row.model)])].filter(
    (name) => name !== model && !(data.overrides[name] && "like" in data.overrides[name]),
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) close();
      }}
    >
      <DialogContent
        showCloseButton={!save.isPending}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle className="leading-snug break-all">Edit weight for {model}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate(buildOverrides(data.overrides, model, draft));
          }}
        >
          <fieldset disabled={save.isPending} className="space-y-6">
            <RadioGroup
              aria-label="Weight setting"
              value={draft.mode}
              onValueChange={(mode) => setDraft({ ...draft, mode: mode as OverrideDraft["mode"] })}
            >
              {(Object.keys(modes) as OverrideDraft["mode"][]).map((mode) => (
                <label className="flex items-center gap-2" key={mode}>
                  <RadioGroupItem value={mode} />
                  {modes[mode]}
                </label>
              ))}
            </RadioGroup>
            {draft.mode === "like" && (
              <Field>
                <FieldLabel htmlFor={id + "-like"}>Model</FieldLabel>
                <Input
                  id={id + "-like"}
                  required
                  value={draft.like}
                  list={list}
                  onChange={(event) => setDraft({ ...draft, like: event.target.value })}
                />
                <datalist id={list}>
                  {related.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </Field>
            )}
            {invalidTarget && (
              <ErrorMessage>Choose a model with its own prices, or set a factor or prices directly.</ErrorMessage>
            )}
            {draft.mode === "factor" && (
              <Field>
                <FieldLabel htmlFor={id + "-factor"}>Weight factor</FieldLabel>
                <Input
                  id={id + "-factor"}
                  required
                  type="number"
                  min={0}
                  max={100}
                  step="any"
                  value={draft.factor}
                  onChange={(event) => setDraft({ ...draft, factor: event.target.value })}
                />
              </Field>
            )}
            {draft.mode === "prices" && (
              <fieldset className="space-y-4">
                <legend className="font-medium">Prices per 1M tokens</legend>
                {(["input", "output", "cache"] as const).map((key) => (
                  <Field key={key}>
                    <FieldLabel htmlFor={id + key}>
                      {{ input: "Input price", output: "Output price", cache: "Cache read price (optional)" }[key]}
                    </FieldLabel>
                    <Input
                      id={id + key}
                      type="number"
                      min={0}
                      step="any"
                      required={key !== "cache"}
                      value={draft[key]}
                      onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                    />
                  </Field>
                ))}
              </fieldset>
            )}
            {save.isError && <ErrorMessage>Could not save this weight. Check the settings and try again.</ErrorMessage>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={Boolean(invalidTarget) || (draft.mode === "like" && !likeTarget)}>
                {save.isPending ? "Saving…" : "Save weight"}
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ModelWeightsEditor({ session }: { session: Session }) {
  const query = useQuery({
    queryKey: [...fairUseKey(session), "model-weights"],
    queryFn: ({ signal }) => getModelWeights(session.accessToken, signal),
    ...polling,
  });
  const [model, setModel] = useState<string | null>(null);
  const data = query.data;
  return (
    <section className="min-w-0 space-y-3" aria-labelledby="weights-heading">
      <h2 id="weights-heading" className="text-lg font-semibold">
        Model weights
      </h2>
      {query.isPending && <LoadingCard label="Loading model weights…" />}
      {query.isError ? (
        <ErrorMessage>Could not load model weights.</ErrorMessage>
      ) : (
        data && (
          <>
            <p className="text-sm break-words text-muted-foreground">Reference model: {data.reference_model}</p>
            {data.models.length ? (
              <FairUseTable
                name="Model weights"
                columns={["Model", { label: "Weight", align: "right" }, "Pricing", { label: "Actions", hidden: true }]}
              >
                {data.models.map((row) => {
                  const rule = data.overrides[row.model];
                  const pricing = rule && "like" in rule ? "Same as " + rule.like : pricingLabels[row.source];
                  return (
                    <TableRow key={row.model}>
                      <NameCell>{row.model}</NameCell>
                      <NumberCell>{formatWeight(row.weight)}</NumberCell>
                      <TableCell className="px-3">
                        {row.unpriced ? (
                          <StatusBadge tone="warning" label={"No price – counts like " + data.reference_model} />
                        ) : (
                          pricing
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          title="Edit"
                          aria-label={"Edit weight for " + row.model}
                          onClick={() => setModel(row.model)}
                        >
                          <Pencil />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </FairUseTable>
            ) : (
              <p className="text-sm text-muted-foreground">No models yet.</p>
            )}
            {model && <OverrideEditor session={session} model={model} data={data} close={() => setModel(null)} />}
          </>
        )
      )}
    </section>
  );
}
