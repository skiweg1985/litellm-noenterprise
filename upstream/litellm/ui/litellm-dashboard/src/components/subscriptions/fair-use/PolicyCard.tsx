import { useId, useState } from "react";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { MemberPicker, groupLabel } from "./MemberPicker";
import { X, Users } from "lucide-react";
import { ErrorMessage } from "../SubscriptionPage";
import { Field, FieldLabel } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  type Access,
  type AdminAccount,
  type FairUse,
  getAccess,
  getFairUse,
  saveAccess,
  saveFairUse,
} from "@/lib/http/subscriptionFairUse";
import { fairUseKey, type Session, useSaveSetting, useDirectoryNames } from "./queries";
import { windowTitle } from "./presentation";
import { cn } from "@/lib/cva.config";

type PolicyProps = { session: Session; account: AdminAccount };
const groups = ["teams", "users"] as const;
function Members({
  access,
  unknown,
  session,
  onChange,
}: {
  access: Access;
  unknown: Access;
  session: Session;
  onChange?: (next: Access) => void;
}) {
  const names = useDirectoryNames(session, access.users ?? []);
  return (
    <div className={onChange ? "space-y-6" : "grid gap-4 pt-2 sm:grid-cols-2"}>
      {groups.map((group) => {
        const ids = access[group] ?? [];
        return (
          <div key={group} className="min-w-0 space-y-2">
            {onChange && (
              <MemberPicker
                group={group}
                onSelect={(id) => {
                  if (id && !ids.includes(id)) onChange({ ...access, [group]: [...ids, id] });
                }}
              />
            )}
            {!onChange && ids.length > 0 && <p className="font-medium">{groupLabel[group]}s</p>}
            <ul className={onChange && ids.length ? "divide-y rounded-lg border" : "space-y-1"}>
              {ids.map((id) => {
                const name = unknown[group]?.includes(id)
                  ? "Unknown " + groupLabel[group].toLowerCase() + " · " + id
                  : names[group].get(id) ?? id;
                return (
                  <li
                    key={id}
                    className={cn("flex min-w-0 items-center justify-between gap-2", onChange && "py-1 pr-1 pl-3")}
                  >
                    <span className="min-w-0 break-all">{name}</span>
                    {onChange && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        title="Remove"
                        aria-label={"Remove " + name}
                        onClick={() => onChange({ ...access, [group]: ids.filter((value) => value !== id) })}
                      >
                        <X />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

function AccessEditor({ account, session, initial, close }: PolicyProps & { initial: Access; close: () => void }) {
  const [access, setAccess] = useState(initial);
  const save = useSaveSetting(
    session,
    [account.account, "access"],
    (body: Access) => saveAccess(session.accessToken, account.account, body),
    close,
  );
  return (
    <fieldset disabled={save.isPending} className="min-w-0 space-y-6">
      {!access.teams?.length && !access.users?.length && (
        <div className="flex items-start gap-3 rounded-lg bg-muted p-3">
          <Users className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div>
            <p className="font-medium">Everyone</p>
            <p className="text-muted-foreground">Add a team or user to restrict access.</p>
          </div>
        </div>
      )}
      <Members access={access} unknown={account.unknown_ids} session={session} onChange={setAccess} />
      {save.isError && <ErrorMessage>Could not save access. Try again.</ErrorMessage>}
      <DialogFooter>
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button onClick={() => save.mutate(access)}>{save.isPending ? "Saving…" : "Save access"}</Button>
      </DialogFooter>
    </fieldset>
  );
}

function ThresholdField({
  title,
  value,
  onChange,
}: {
  title: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{title} (%)</FieldLabel>
      <Input
        id={id}
        type="number"
        min={1}
        max={100}
        required
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

function FairUseEditor({ account, session, initial, close }: PolicyProps & { initial: FairUse; close: () => void }) {
  const [enabled, setEnabled] = useState(initial.enabled);
  const [primary, setPrimary] = useState(String(initial.primary_threshold));
  const [secondary, setSecondary] = useState(String(initial.secondary_threshold));
  // Plans report one or two windows; a window the plan does not report keeps its stored threshold.
  const titles = Object.fromEntries(account.windows.map((window) => [window.id, windowTitle(window)]));
  const save = useSaveSetting(
    session,
    [account.account, "fair-use"],
    (body: FairUse) => saveFairUse(session.accessToken, account.account, body),
    close,
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({ enabled, primary_threshold: Number(primary), secondary_threshold: Number(secondary) });
      }}
    >
      <fieldset className="space-y-6" disabled={save.isPending}>
        <label className="flex items-center justify-between gap-3 font-medium">
          Enable fair use
          <Switch checked={enabled} onCheckedChange={setEnabled} disabled={save.isPending} />
        </label>
        {account.windows.length > 0 && (
          <fieldset className="space-y-3">
            <legend className="font-medium">Start limiting at</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              {titles.primary && <ThresholdField title={titles.primary} value={primary} onChange={setPrimary} />}
              {titles.secondary && (
                <ThresholdField title={titles.secondary} value={secondary} onChange={setSecondary} />
              )}
            </div>
          </fieldset>
        )}
        {save.isError && <ErrorMessage>Could not save fair use. Try again.</ErrorMessage>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button type="submit">{save.isPending ? "Saving…" : "Save fair use"}</Button>
        </DialogFooter>
      </fieldset>
    </form>
  );
}

function PolicyDialog({
  session,
  account,
  kind,
  close,
}: PolicyProps & { kind: "access" | "fair-use"; close: () => void }) {
  const prefix = [...fairUseKey(session), account.account];
  const saving = useIsMutating({ mutationKey: [...prefix, kind] }) > 0;
  const readOptions = (setting: typeof kind) => ({
    queryKey: [...prefix, setting],
    enabled: kind === setting,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const access = useQuery({
    ...readOptions("access"),
    queryFn: ({ signal }) => getAccess(session.accessToken, account.account, signal),
  });
  const policy = useQuery({
    ...readOptions("fair-use"),
    queryFn: ({ signal }) => getFairUse(session.accessToken, account.account, signal),
  });
  const query = kind === "access" ? access : policy;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent showCloseButton={!saving} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{kind === "access" ? "Edit access" : "Edit fair use"}</DialogTitle>
          <DialogDescription className="break-words">{account.display_name}</DialogDescription>
        </DialogHeader>
        {query.isError && (
          <div className="space-y-3">
            <ErrorMessage>Could not load settings.</ErrorMessage>
            <Button variant="outline" onClick={() => void query.refetch()}>
              Retry
            </Button>
          </div>
        )}
        {query.isPending && (
          <div role="status" className="space-y-3">
            <span className="sr-only">Loading settings…</span>
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        )}
        {query.isSuccess && (
          <>
            {kind === "access" && access.data && (
              <AccessEditor session={session} account={account} initial={access.data} close={close} />
            )}
            {kind === "fair-use" && policy.data && (
              <FairUseEditor session={session} account={account} initial={policy.data} close={close} />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function PolicyCard({ account, session, retired }: PolicyProps & { retired: boolean }) {
  const [editing, setEditing] = useState<"access" | "fair-use" | null>(null);
  const [expanded, setExpanded] = useState(false);
  const teams = account.access.teams?.length ?? 0;
  const users = account.access.users?.length ?? 0;
  return (
    <section aria-label="Subscription settings" className="grid gap-6 border-t pt-6 text-sm md:grid-cols-2">
      <div className="flex min-w-0 items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h3 className="font-medium">Access</h3>
          {teams + users ? (
            <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                {[
                  teams && teams + (teams === 1 ? " team" : " teams"),
                  users && users + (users === 1 ? " user" : " users"),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </summary>
              {expanded && <Members access={account.access} unknown={account.unknown_ids} session={session} />}
            </details>
          ) : (
            <p className="text-muted-foreground">Everyone</p>
          )}
        </div>
        {!retired && (
          <Button size="sm" variant="outline" onClick={() => setEditing("access")}>
            Edit access
          </Button>
        )}
      </div>
      <div className="flex min-w-0 items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h3 className="font-medium">Fair use</h3>
          <p className="text-muted-foreground">
            {account.enabled ? "On" : "Off"}
            {account.windows.length > 0 && " · limits from "}
            {account.windows.map((window) => window.threshold + "% (" + window.name + ")").join(", ")}
          </p>
        </div>
        {!retired && (
          <Button size="sm" variant="outline" onClick={() => setEditing("fair-use")}>
            Edit fair use
          </Button>
        )}
      </div>
      {editing && !retired && (
        <PolicyDialog session={session} account={account} kind={editing} close={() => setEditing(null)} />
      )}
    </section>
  );
}
