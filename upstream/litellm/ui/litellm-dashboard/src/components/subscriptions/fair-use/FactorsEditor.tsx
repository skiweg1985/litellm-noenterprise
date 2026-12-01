import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { ErrorMessage, LoadingCard } from "../SubscriptionPage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TableRow, TableCell } from "@/components/ui/table";
import { getFactors, saveFactors, type Factors } from "@/lib/http/subscriptionFairUse";
import { fairUseKey, polling, useDirectoryNames, useSaveSetting, type Session } from "./queries";
import { FairUseTable, NameCell, NumberCell } from "./FairUseTable";
import { MemberPicker, groupLabel } from "./MemberPicker";

type Edit = { group: keyof Factors; id: string; value: string; adding: boolean };

export function FactorsEditor({ session, unknown }: { session: Session; unknown: Record<keyof Factors, Set<string>> }) {
  const factorId = useId();
  const query = useQuery({
    queryKey: [...fairUseKey(session), "factors"],
    queryFn: ({ signal }) => getFactors(session.accessToken, signal),
    ...polling,
  });
  const [edit, setEdit] = useState<Edit | null>(null);
  const names = useDirectoryNames(session, Object.keys(query.data?.users ?? {}));
  const save = useSaveSetting(
    session,
    ["factors"],
    (body: Factors) => saveFactors(session.accessToken, body),
    () => setEdit(null),
  );
  function memberName(group: keyof Factors, id: string) {
    return unknown[group].has(id)
      ? "Unknown " + groupLabel[group].toLowerCase() + " · " + id
      : names[group].get(id) ?? id;
  }
  function start(group: keyof Factors, id = "", value = 1) {
    save.reset();
    const entry = { group, id, adding: !id, value: String(value) };
    setEdit(entry);
  }
  function apply(remove: boolean) {
    if (!edit?.id || !query.data) return;
    const factors: Record<string, number> = { ...query.data[edit.group] };
    if (remove) delete factors[edit.id];
    else factors[edit.id] = Number(edit.value);
    save.mutate({ ...query.data, [edit.group]: factors });
  }
  const duplicate = !!(edit?.adding && Object.hasOwn(query.data?.[edit.group] ?? {}, edit.id));
  return (
    <section className="min-w-0 space-y-4" aria-labelledby="factors-heading">
      <h2 id="factors-heading" className="text-lg font-semibold">
        Factors
      </h2>
      {query.isPending && <LoadingCard label="Loading factors…" />}
      {query.isError ? (
        <ErrorMessage>Could not load factors.</ErrorMessage>
      ) : (
        query.data && (
          <>
            <div className="grid gap-6 xl:grid-cols-2">
              {(["teams", "users"] as const).map((group) => {
                const label = groupLabel[group];
                const rows = Object.entries(query.data[group] ?? {});
                return (
                  <Card key={group} className="min-w-0">
                    <CardHeader>
                      <CardTitle>
                        <h3>{label}s</h3>
                      </CardTitle>
                      <CardAction>
                        <Button variant="outline" size="sm" onClick={() => start(group)}>
                          <Plus />
                          Add {label.toLowerCase()} factor
                        </Button>
                      </CardAction>
                    </CardHeader>
                    <CardContent>
                      {rows.length ? (
                        <FairUseTable
                          name={label + " factors"}
                          columns={[label, { label: "Factor", align: "right" }, { label: "Actions", hidden: true }]}
                        >
                          {rows.map(([id, factor]) => {
                            const name = memberName(group, id);
                            return (
                              <TableRow key={id}>
                                <NameCell id={id}>{name}</NameCell>
                                <NumberCell>{factor === 0 ? "0 · Exempt" : factor}</NumberCell>
                                <TableCell className="text-right">
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    title="Edit"
                                    aria-label={"Edit factor for " + name}
                                    onClick={() => start(group, id, factor)}
                                  >
                                    <Pencil />
                                  </Button>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </FairUseTable>
                      ) : (
                        <p className="text-sm text-muted-foreground">No {label.toLowerCase()} factors.</p>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
            {edit && (
              <Dialog
                open
                onOpenChange={(open) => {
                  if (!open && !save.isPending) setEdit(null);
                }}
              >
                <DialogContent
                  showCloseButton={!save.isPending}
                  className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
                >
                  <DialogHeader>
                    <DialogTitle className="pr-8 leading-snug break-all">
                      {edit.adding
                        ? "Add " + groupLabel[edit.group].toLowerCase() + " factor"
                        : "Edit factor for " + memberName(edit.group, edit.id)}
                    </DialogTitle>
                  </DialogHeader>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      apply(false);
                    }}
                  >
                    <fieldset className="space-y-6" disabled={save.isPending}>
                      {edit.adding && (
                        <MemberPicker
                          group={edit.group}
                          value={edit.id}
                          onSelect={(id) => setEdit({ ...edit, id: id ?? "" })}
                        />
                      )}
                      <Field>
                        <FieldLabel htmlFor={factorId}>Factor</FieldLabel>
                        <Input
                          id={factorId}
                          type="number"
                          min="0"
                          max="10"
                          step="any"
                          required
                          value={edit.value}
                          onChange={(event) => setEdit({ ...edit, value: event.target.value })}
                        />
                        {edit.value !== "" && Number(edit.value) === 0 && <FieldDescription>Exempt</FieldDescription>}
                      </Field>
                      {duplicate && <ErrorMessage>This factor already exists.</ErrorMessage>}
                      {save.isError && <ErrorMessage>Could not save this factor. Try again.</ErrorMessage>}
                      <DialogFooter>
                        {!edit.adding && (
                          <Button
                            type="button"
                            variant="destructive"
                            className="sm:mr-auto"
                            onClick={() => apply(true)}
                          >
                            Remove factor
                          </Button>
                        )}
                        <Button type="button" variant="outline" onClick={() => setEdit(null)}>
                          Cancel
                        </Button>
                        <Button type="submit" disabled={!edit.id || duplicate}>
                          {save.isPending ? "Saving…" : "Save factor"}
                        </Button>
                      </DialogFooter>
                    </fieldset>
                  </form>
                </DialogContent>
              </Dialog>
            )}
          </>
        )
      )}
    </section>
  );
}
