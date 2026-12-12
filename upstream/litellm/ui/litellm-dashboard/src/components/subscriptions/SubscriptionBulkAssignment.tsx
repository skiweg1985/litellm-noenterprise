"use client";

import { useId, useState } from "react";
import { useMutation, useQuery, type UseQueryOptions } from "@tanstack/react-query";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StatusBadge } from "@/components/shared/table_cells/status_badge";
import { RefreshCw } from "lucide-react";
import { ErrorMessage, LoadingCard } from "./SubscriptionPage";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ApiError } from "@/lib/http/client";
import {
  getBulkAssignments,
  saveBulkAssignments,
  type AssignmentPreview,
  type BulkChoice,
  type BulkResults,
  type BulkPreview,
} from "@/lib/http/subscriptionBulk";

const modeNames = {
  fixed: "Fixed subscription",
  priority: "Preferred subscription with reserves",
  distribution: "Distribute requests",
};
const actionNames = {
  "": "Choose a change",
  append: "Keep current order and add as reserve",
  replace: "Replace the fixed subscription",
  priority: "Keep current first and add as reserve",
  distribution: "Distribute across current and new",
};
type ChoiceState = { selected: boolean; action: BulkChoice["action"] | "" };

function Membership({ assignment }: { assignment: AssignmentPreview }) {
  return (
    <>
      <span className="block font-medium">{modeNames[assignment.mode]}</span>
      <span className="break-words text-muted-foreground">
        {assignment.names.join(assignment.mode === "priority" ? " → " : ", ")}
      </span>
    </>
  );
}

export function SubscriptionBulkAssignment({
  accessToken,
  account,
  modelId,
  onClose,
  onSaved,
}: {
  accessToken: string;
  account: string;
  modelId?: string;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [choices, setChoices] = useState<Record<string, ChoiceState>>({});
  const [outcomes, setOutcomes] = useState<Record<string, BulkResults["results"][number]>>({});
  const queryOptions: UseQueryOptions<BulkPreview, Error> = {
    queryKey: ["subscription-bulk", accessToken, account],
    queryFn: ({ signal }) => getBulkAssignments(accessToken, account, signal),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  };
  const query = useQuery(queryOptions);
  const choiceFor = (row: BulkPreview["models"][number]): ChoiceState =>
    choices[row.model_id] ?? {
      selected: modelId ? row.eligible : row.selected ?? false,
      action:
        modelId && row.current?.mode !== "distribution"
          ? "distribution"
          : row.current?.mode === "fixed"
            ? ""
            : "append",
    };
  const save = useMutation({
    mutationFn: (models: BulkChoice[]) => saveBulkAssignments(accessToken, account, models),
    onSuccess: (data) => {
      setOutcomes((previous) => ({
        ...previous,
        ...Object.fromEntries(data.results.map((result) => [result.model_id, result])),
      }));
      setChoices((previous) => {
        const next = { ...previous };
        for (const result of data.results)
          if (result.status === "saved")
            next[result.model_id] = { action: next[result.model_id]?.action ?? "append", selected: false };
        return next;
      });
      onSaved?.();
      if (modelId && data.results.some((result) => result.model_id === modelId && result.status === "saved")) onClose();
    },
  });
  const results = new Map(Object.values(outcomes).map((result) => [result.model_id, result]));
  const authError = [query.error, save.error].some(
    (error) => error instanceof ApiError && [401, 403].includes(error.status),
  );
  const available = query.isError || authError ? [] : query.data?.models ?? [];
  const rows = modelId ? available.filter((row) => row.model_id === modelId) : available;
  const selected = rows.filter((row) => choiceFor(row).selected && row.eligible);
  const valid =
    !save.isError &&
    selected.length > 0 &&
    selected.every((row) => row.version && choiceFor(row).action && results.get(row.model_id)?.status !== "conflict");
  const pending = query.isFetching || save.isPending;
  const emptyReview = !query.isPending && !query.isError && rows.length === 0;
  const refreshReview = () => {
    save.reset();
    setOutcomes({});
    setChoices({});
    void query.refetch();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl"
        showCloseButton={!save.isPending}
      >
        <DialogHeader>
          <DialogTitle className="pr-8 leading-snug break-words">
            Assign {!query.isError && !authError ? query.data?.display_name ?? "subscription" : "subscription"} to{" "}
            {modelId ? rows[0]?.model_name ?? "model" : "models"}
          </DialogTitle>
          <DialogDescription>
            {modelId
              ? "Review the assignment before saving."
              : "Review optional changes before saving. Signing in alone does not change any model. Your subscription stays connected if a change fails."}
          </DialogDescription>
        </DialogHeader>
        {query.isPending && <LoadingCard label="Loading compatible models…" />}
        {query.isError && (
          <ErrorMessage>
            The model review or subscription catalog is unavailable. Refresh the review to retry.
          </ErrorMessage>
        )}
        {save.isError && (
          <ErrorMessage>Changes could not be confirmed. Refresh the review before retrying.</ErrorMessage>
        )}
        {emptyReview && (
          <p className="py-6 text-center text-muted-foreground">No ChatGPT models are available for this review.</p>
        )}
        <div className="space-y-3">
          {rows.map((row) => (
            <AssignmentRow
              key={row.model_id}
              row={row}
              choice={choiceFor(row)}
              result={results.get(row.model_id)}
              pending={pending}
              plan={query.data}
              single={Boolean(modelId)}
              onChange={(choice) => setChoices((previous) => ({ ...previous, [row.model_id]: choice }))}
            />
          ))}
        </div>
        <DialogFooter>
          <Button variant="ghost" className="sm:mr-auto" disabled={pending} onClick={refreshReview}>
            <RefreshCw />
            Refresh review
          </Button>
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>
            Done
          </Button>
          <Button
            disabled={!valid || pending || query.isError}
            onClick={() =>
              save.mutate(
                selected.map((row) => ({
                  model_id: row.model_id,
                  version: row.version!,
                  action: choiceFor(row).action as BulkChoice["action"],
                })),
              )
            }
          >
            {modelId ? "Save assignment" : "Save selected models"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function proposedAssignment(row: BulkPreview["models"][number], action: ChoiceState["action"], plan?: BulkPreview) {
  if (!row.current || !plan) return row.proposed;
  if (!action || action === "append") return row.proposed;
  const replacing = action === "replace";
  return {
    mode: replacing ? ("fixed" as const) : action,
    subscription_ids: replacing ? [plan.subscription_id] : [...row.current.subscription_ids, plan.subscription_id],
    names: replacing ? [plan.display_name] : [...row.current.names, plan.display_name],
  };
}

function AssignmentRow({
  row,
  choice,
  result,
  pending,
  plan,
  single,
  onChange,
}: {
  row: BulkPreview["models"][number];
  choice: ChoiceState;
  result?: BulkResults["results"][number];
  pending: boolean;
  plan?: BulkPreview;
  single: boolean;
  onChange: (choice: ChoiceState) => void;
}) {
  const labelId = useId();
  const saved = result?.status === "saved";
  const proposed = proposedAssignment(row, choice.action, plan);
  const actions: BulkChoice["action"][] = !single
    ? ["replace", "priority", "distribution"]
    : [row.current?.mode === "priority" ? "append" : "priority", "distribution"];
  return (
    <section
      key={row.model_id}
      role="region"
      aria-label={`Model ${row.model_name}`}
      className="space-y-4 rounded-lg border p-4"
    >
      <div>
        {!single && (
          <label className="flex w-fit items-start gap-3 font-medium">
            <Checkbox
              aria-labelledby={labelId}
              className="mt-0.5"
              checked={choice.selected}
              disabled={!row.eligible || pending || saved}
              onCheckedChange={(selected) => onChange({ ...choice, selected })}
            />
            <span id={labelId} className="sr-only">{`Select ${row.model_name}`}</span>
            <span aria-hidden className="min-w-0 break-words">
              {row.model_name}
            </span>
          </label>
        )}
        <p className={`mt-0.5 break-words text-muted-foreground ${single ? "" : "pl-7"}`}>
          Upstream model: {row.upstream_model}
        </p>
      </div>
      {row.reason && <p className="text-sm text-muted-foreground">{row.reason}</p>}
      {row.eligible && (row.current?.mode === "fixed" || (single && row.current?.mode === "priority")) && (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">Change for {row.model_name}</p>
          <Select
            value={choice.action}
            disabled={!choice.selected || pending || saved}
            onValueChange={(action) => onChange({ ...choice, action: action ?? "" })}
          >
            <SelectTrigger className="w-full" aria-label={`Change for ${row.model_name}`}>
              <SelectValue>{actionNames[choice.action]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {actions.map((action) => (
                <SelectItem key={action} value={action}>
                  {actionNames[action]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {row.current && (
          <div>
            <h3 className="mb-1 text-xs text-muted-foreground">Current</h3>
            <Membership assignment={row.current} />
          </div>
        )}
        {proposed && choice.selected && (
          <div>
            <h3 className="mb-1 text-xs text-muted-foreground">After saving</h3>
            <Membership assignment={proposed} />
          </div>
        )}
      </div>
      {result && (
        <div role={saved ? "status" : "alert"}>
          {saved ? (
            <StatusBadge tone="success" label={result.message} />
          ) : (
            <p className="text-destructive">{result.message}</p>
          )}
        </div>
      )}
    </section>
  );
}
