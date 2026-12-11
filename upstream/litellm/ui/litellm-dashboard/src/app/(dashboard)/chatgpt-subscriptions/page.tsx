"use client";

import { PolicyCard } from "@/components/subscriptions/fair-use/PolicyCard";
import { useFairUseStatus } from "@/components/subscriptions/fair-use/queries";
import Link from "next/link";
import { Plus, RefreshCw } from "lucide-react";
import { AccountActions, type RequestAction } from "@/components/subscriptions/AccountActions";
import { Alert, AlertDescription, AlertTitle } from "@/components/shared/Alert";
import { Meter, MeterIndicator, MeterTrack } from "@/components/shared/Meter";
import { StatusBadge, type StatusTone } from "@/components/shared/table_cells/status_badge";
import { ErrorMessage, LoadingCard, SubscriptionPage } from "@/components/subscriptions/SubscriptionPage";
import { Field, FieldLabel } from "@/components/ui/field";
import { SubscriptionBrowser, selectSubscription } from "@/components/subscriptions/SubscriptionBrowser";
import { SubscriptionBulkAssignment } from "@/components/subscriptions/SubscriptionBulkAssignment";
import { subscriptionLogsLink, useSubscriptionLogRouting } from "@/components/logs/request/subscriptionLogRouting";
import { subscriptionModelHref } from "@/components/subscriptions/modelPrefill";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient, UseMutationOptions, UseQueryOptions } from "@tanstack/react-query";
import useAuthorized from "@/app/(dashboard)/hooks/useAuthorized";
import { isProxyAdminRole } from "@/utils/roles";
import { uiHref } from "@/utils/uiHref";
import { ApiError } from "@/lib/http/client";
import {
  getSubscriptions,
  createSubscription,
  renameSubscription,
  updateSubscription,
  SubscriptionAccount,
  SubscriptionAction,
  SubscriptionIdentity,
  QuotaWindow,
  SubscriptionOverview,
  type SubscriptionModelUsage,
} from "@/lib/http/chatgptSubscriptions";
import { Input } from "@/components/ui/input";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const STATES: Record<string, string> = {
  ok: "Signed in",
  login_pending: "Sign-in in progress",
  token_expired: "Session expired",
  login_required: "Sign-in required",
  logged_out: "Disconnected",
  retired: "Retired",
};
const ERRORS: Record<string, string> = {
  unreachable: "The sign-in provider is unavailable. Try again later.",
  refresh_rejected: "The provider rejected renewal. Sign in again.",
  wrong_account: "The sign-in used a different account and was discarded.",
  duplicate_account: "This account is already assigned to another subscription.",
  login_failed: "Sign-in failed. Try again.",
  no_refresh_token: "This session cannot be renewed. Sign in again.",
  busy: "The account is busy. Try again shortly.",
};

function subscriptionName(account: SubscriptionAccount) {
  return account.display_name || account.account;
}

function date(seconds?: number | null) {
  return seconds ? new Date(seconds * 1000).toLocaleString() : "—";
}

function workspace(identity?: SubscriptionIdentity | null) {
  return identity?.account_id ? `${identity.plan || "Workspace"} · ${identity.account_id}` : "—";
}

function verificationLink(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function quotaTone(remaining: number) {
  if (remaining <= 0) return "over";
  return remaining <= 20 ? "warning" : "default";
}

function WindowQuota({ window }: { window: QuotaWindow }) {
  const remaining = window.remaining_percent;
  const duration = window.window_seconds;
  let label = "Window";
  if (duration) label = duration % 86400 === 0 ? `${duration / 86400} days` : `${Math.round(duration / 3600)} hours`;
  return (
    <div className="space-y-1.5">
      <p className="flex flex-wrap justify-between gap-2 text-sm">
        <span>{label}</span>
        <span className="font-medium tabular-nums">
          {remaining == null ? "Unknown" : `${Math.round(remaining)}% remaining`}
        </span>
      </p>
      {remaining != null && (
        <Meter value={Math.max(0, Math.min(100, remaining))} aria-label={`${label} quota remaining`}>
          <MeterTrack>
            <MeterIndicator tone={quotaTone(remaining)} />
          </MeterTrack>
        </Meter>
      )}
      {window.reset_at && <p className="text-xs text-muted-foreground">Resets {date(window.reset_at)}</p>}
    </div>
  );
}

type ActionRequest = {
  account: SubscriptionAccount;
  steps: SubscriptionAction[];
  title?: string;
  description?: string;
};

function DeviceSignIn({ account, busy }: { account: SubscriptionAccount; busy: boolean }) {
  const verification = account.login && verificationLink(account.login.verification_url);
  const [copyState, setCopyState] = useState("");
  return (
    <>
      {" "}
      {account.state === "login_pending" && account.login && (
        <section className="space-y-4 rounded-lg bg-muted p-4" aria-label="Device sign-in">
          <p>
            Enter this code at the provider to sign in to <strong>{subscriptionName(account)}</strong>.
          </p>
          <p className="break-all font-mono text-2xl font-semibold tracking-wider" aria-label="Sign-in code">
            {account.login.user_code}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {verification ? (
              <a className={buttonVariants()} href={verification} target="_blank" rel="noopener noreferrer">
                Open sign-in page
              </a>
            ) : (
              <p role="alert" className="text-destructive">
                The provider did not return a secure sign-in URL.
              </p>
            )}
            <Button
              variant="outline"
              disabled={busy}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(account.login!.user_code);
                  setCopyState("Code copied");
                } catch {
                  setCopyState("Copy unavailable. Select and copy the code above.");
                }
              }}
            >
              Copy code
            </Button>
            <span className="text-sm text-muted-foreground" role="status">
              {copyState}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">
            Expires {date(account.login.expires_at)}
            {account.auto_login ? ". A new code is requested automatically after expiry." : ""}
          </p>
          {account.known_account?.email && (
            <p className="break-words text-sm">
              Expected account: {account.known_account.email} · {workspace(account.known_account)}
            </p>
          )}
        </section>
      )}
    </>
  );
}

function PendingAccount({
  account,
  busy,
  request,
}: {
  account: SubscriptionAccount;
  busy: boolean;
  request: RequestAction;
}) {
  return (
    <>
      {" "}
      {account.pending_account && (
        <section
          className="space-y-4 rounded-lg border border-warning/20 bg-warning/5 p-4"
          aria-label="Pending account replacement"
        >
          <h3 className="font-medium">A different account is waiting for confirmation</h3>
          <p className="text-sm">
            {account.token_valid
              ? "The current account remains active until you decide."
              : "Requests remain unavailable until you decide."}{" "}
            Confirm only if you intend to change accounts.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 break-words">
              <h4 className="text-xs text-muted-foreground">Current account</h4>
              <p>{account.known_account?.email || "—"}</p>
              <p className="text-muted-foreground">{workspace(account.known_account)}</p>
            </div>
            <div className="min-w-0 break-words">
              <h4 className="text-xs text-muted-foreground">New account</h4>
              <p>{account.pending_account.email || "—"}</p>
              <p className="text-muted-foreground">{workspace(account.pending_account)}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy}
              onClick={() =>
                request(
                  ["pending/confirm"],
                  `Replace the account for ${subscriptionName(account)}?`,
                  `Use ${account.pending_account?.email || "the new account"} for future requests?`,
                )
              }
            >
              Use new account
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => request(["pending/discard"])}>
              Discard new account
            </Button>
          </div>
        </section>
      )}
    </>
  );
}

function ModelUsage({ model, elsewhere = false }: { model: SubscriptionModelUsage; elsewhere?: boolean }) {
  const modes = { fixed: "Fixed", priority: "Preferred with reserves", distribution: "Distributed" };
  return (
    <p className="text-xs text-muted-foreground">
      Used by{" "}
      <Link
        className="text-primary underline"
        href={`${uiHref("models-and-endpoints/")}?model=${encodeURIComponent(model.model_id)}`}
      >
        {model.model_name}
      </Link>
      {elsewhere && (model.subscription_count === 1 ? " on another subscription" : " on other subscriptions")}
      {` · ${modes[model.mode]} · ${model.subscription_count} ${model.subscription_count === 1 ? "subscription" : "subscriptions"}`}
    </p>
  );
}

type OpenAssignment = (account: SubscriptionAccount, modelId?: string) => void;

function SubscriptionModels({
  account,
  busy,
  assign,
}: {
  account: SubscriptionAccount;
  busy: boolean;
  assign?: OpenAssignment;
}) {
  const canAddModel = account.token_valid && !account.retired && account.subscription_id;
  return (
    <section className="space-y-3 border-t pt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Subscription models</h3>
        {account.token_valid && assign && (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => assign(account)}>
            Assign to models
          </Button>
        )}
      </div>
      {account.available_models ? (
        <>
          <ul className="grid gap-x-6 md:grid-cols-2 2xl:grid-cols-3">
            {account.available_models.models.map((model) => (
              <li
                key={model.slug}
                className="flex min-h-10 min-w-0 items-center gap-3 border-b py-1 text-sm"
                title={model.name}
              >
                <div className="min-w-0 flex-1 space-y-1 break-words">
                  <span>{model.slug}</span>
                  {model.used_here?.map((usage) => <ModelUsage key={usage.model_id} model={usage} />)}
                  {model.used_elsewhere?.map((usage) => (
                    <div key={usage.model_id}>
                      <ModelUsage model={usage} elsewhere />
                      {canAddModel && assign && !model.configured && !model.used_here?.length && (
                        <Button
                          className="mt-1 h-auto max-w-full whitespace-normal break-all"
                          variant="outline"
                          size="xs"
                          disabled={busy}
                          onClick={() => assign(account, usage.model_id)}
                        >
                          Add to {usage.model_name}
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
                {canAddModel && !model.configured && !model.used_here?.length && !model.used_elsewhere?.length && (
                  <Link
                    className={buttonVariants({ variant: "ghost", size: "xs" })}
                    href={subscriptionModelHref(account.subscription_id!, model.slug)}
                    aria-label={`Add model ${model.slug}`}
                  >
                    <Plus />
                    Add
                  </Link>
                )}
              </li>
            ))}
          </ul>
          {account.available_models.models.length === 0 && (
            <p className="text-sm text-muted-foreground">No models returned by the provider.</p>
          )}
          {account.available_models.missing.length > 0 && (
            <p className="break-words text-sm text-destructive">
              Configured but missing from this subscription:{" "}
              {account.available_models.missing.map((model) => `${model.model_name} (${model.slug})`).join(", ")}
            </p>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {account.available_models_error
            ? "The model catalog is temporarily unavailable."
            : "Sign in to see the model catalog."}
        </p>
      )}
    </section>
  );
}

function problemDescription(problem: SubscriptionOverview["problems"][number]) {
  switch (problem.problem) {
    case "credential_missing":
      return `Credential ${problem.credential || ""} is missing.`;
    case "no_subscription":
      return "No subscription is assigned.";
    case "unknown_subscription":
      return `Subscription ${problem.account || ""} is not configured.`;
    default:
      return "Check its subscription assignment.";
  }
}

function AccountDetails({ account }: { account: SubscriptionAccount }) {
  const quota = account.quota?.limits.find((group) => group.id === "codex");
  const details = [
    ["Email", account.email || "—"],
    ["Workspace", workspace(account)],
    ["Credentials", account.credentials.join(", ") || "None assigned"],
    ["Assigned models", account.models.join(", ") || "No models assigned"],
    ["Session expires", date(account.token_expires_at)],
    ["Last renewed", date(account.last_refresh_at)],
    ["Automatic sign-in", account.auto_login ? "Enabled" : "Disabled"],
  ];
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <section className="min-w-0 space-y-3">
        <h3 className="font-medium">Account</h3>
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2">
          {details.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">Quota</h3>
          <Link
            className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
            aria-label={`Observed usage for ${subscriptionName(account)}`}
            href={subscriptionLogsLink(uiHref("chatgpt-subscriptions/usage/"), {
              subscription_id: account.subscription_id,
            })}
          >
            Observed usage
          </Link>
        </div>
        {quota?.primary && <WindowQuota window={quota.primary} />}
        {quota?.secondary && <WindowQuota window={quota.secondary} />}
        {!quota?.primary && !quota?.secondary && (
          <p className="text-muted-foreground">
            {account.quota_error ? "Quota is temporarily unavailable." : "No quota information."}
          </p>
        )}
      </section>
    </div>
  );
}

function accountStatus(account: SubscriptionAccount) {
  const quota = account.quota?.limits.find((group) => group.id === "codex");
  let state = STATES[account.state] || "Status unavailable";
  const exhausted = quota?.allowed === false && account.token_valid;
  let tone: StatusTone = account.token_valid ? "success" : "warning";
  if (account.error) tone = "error";
  if (exhausted || account.pending_account) tone = "warning";
  if (account.retired || account.state === "logged_out") tone = "neutral";
  if (exhausted) state = "Quota exhausted";
  if (account.pending_account) state = "Account confirmation required";
  if (account.retired) state = "Retired";
  return { state, tone };
}

function accountItem(account: SubscriptionAccount) {
  const quota = account.quota?.limits.find((group) => group.id === "codex");
  const windows = [quota?.primary?.remaining_percent, quota?.secondary?.remaining_percent];
  const remaining = windows.filter((value) => value != null);
  const { state, tone } = accountStatus(account);
  return {
    id: account.subscription_id,
    name: subscriptionName(account),
    status: account.retired ? undefined : state,
    tone,
    value: !account.retired && remaining.length ? `${Math.round(Math.min(...remaining))}% left` : undefined,
    retired: account.retired,
    account,
  };
}

function AccountCard({
  account,
  busy,
  act,
  rename,
  assign,
  settings,
}: {
  account: SubscriptionAccount;
  busy: boolean;
  act: (request: ActionRequest) => void;
  rename: (account: SubscriptionAccount) => void;
  assign?: OpenAssignment;
  settings: React.ReactNode;
}) {
  const request: RequestAction = (steps, title, description) => {
    const operation = { account, steps, title, description };
    act(operation);
  };
  const { state, tone } = accountStatus(account);

  return (
    <Card role="region" aria-label={`Subscription ${subscriptionName(account)}`}>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <CardTitle className="flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 break-words">{subscriptionName(account)}</h2>
            <StatusBadge tone={tone} label={state} />
          </CardTitle>
        </div>
        {!account.retired && (
          <AccountActions account={account} busy={busy} request={request} rename={() => rename(account)} />
        )}
      </CardHeader>
      <CardContent className="space-y-6">
        {!account.retired && (
          <>
            <DeviceSignIn account={account} busy={busy} />
            <PendingAccount account={account} busy={busy} request={request} />
          </>
        )}
        {account.error && (
          <ErrorMessage>
            {ERRORS[account.error.code] || "An account operation failed. Retry or sign in again."}
          </ErrorMessage>
        )}
        <AccountDetails account={account} />
        {settings}
        {!account.retired && <SubscriptionModels account={account} busy={busy} assign={assign} />}
      </CardContent>
    </Card>
  );
}

function SubscriptionNameDialog({
  nameDialog,
  displayName,
  setDisplayName,
  busy,
  failed,
  close,
  save,
}: {
  nameDialog: { account?: SubscriptionAccount } | null;
  displayName: string;
  setDisplayName: (name: string) => void;
  busy: boolean;
  failed: boolean;
  close: () => void;
  save: () => void;
}) {
  const saveLabel = nameDialog?.account ? "Save name" : "Add subscription";
  return (
    <Dialog
      open={nameDialog !== null}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{nameDialog?.account ? "Rename subscription" : "Add subscription"}</DialogTitle>
          <DialogDescription>
            {nameDialog?.account
              ? "Changing the name preserves its connection, model assignments and history."
              : "Give this subscription a name. You can sign in after adding it."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (nameDialog && !busy && displayName.trim()) save();
          }}
        >
          <Field>
            <FieldLabel htmlFor="subscription-display-name">Subscription name</FieldLabel>
            <Input
              id="subscription-display-name"
              required
              maxLength={100}
              autoComplete="off"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              disabled={busy}
            />
          </Field>
          {failed && <ErrorMessage>The subscription could not be saved. Check the name and try again.</ErrorMessage>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => close()}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !displayName.trim()}>
              {busy ? "Saving…" : saveLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NoActiveSubscriptions() {
  return (
    <p className="text-sm text-muted-foreground">No active subscriptions. Choose Add subscription to get started.</p>
  );
}

function AffectedModels({ confirmation }: { confirmation: ActionRequest | null }) {
  return (
    <>
      {confirmation?.steps.some((step) => step === "logout" || step === "retire") && (
        <section aria-label="Affected models" className="space-y-2 text-sm">
          <h3 className="font-medium">Affected models</h3>
          {confirmation.account.models.length ? (
            <ul className="list-inside list-disc break-words">
              {confirmation.account.models.map((model) => (
                <li key={model}>{model}</li>
              ))}
            </ul>
          ) : (
            <p>No models assigned.</p>
          )}
        </section>
      )}
    </>
  );
}

function ConfigurationProblems({ problems }: Pick<SubscriptionOverview, "problems">) {
  if (!problems.length) return null;
  return (
    <Alert variant="warning">
      <AlertTitle>Model configuration needs attention</AlertTitle>
      <AlertDescription>
        <ul className="list-inside list-disc break-words">
          {problems.map((problem, index) => (
            <li key={`${problem.deployment}-${index}`}>
              {problem.deployment}: {problemDescription(problem)}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function ConfirmDialog({
  confirmation,
  pending,
  failed,
  close,
  confirm,
}: {
  confirmation: ActionRequest | null;
  pending: boolean;
  failed: boolean;
  close: () => void;
  confirm: (request: ActionRequest) => void;
}) {
  return (
    <Dialog
      open={!!confirmation}
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{confirmation?.title}</DialogTitle>
          <DialogDescription>{confirmation?.description}</DialogDescription>
        </DialogHeader>
        <AffectedModels confirmation={confirmation} />
        {failed && (
          <ErrorMessage>The action could not be completed. Close this dialog and refresh the status.</ErrorMessage>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={close}>
            Cancel
          </Button>
          <Button
            variant={
              confirmation?.steps.some((step) => step === "logout" || step === "retire") ? "destructive" : "default"
            }
            disabled={pending}
            onClick={() => {
              if (confirmation) confirm(confirmation);
            }}
          >
            {pending ? "Working…" : "Confirm"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Subscriptions({ accessToken, userId }: { accessToken: string; userId: string | null }) {
  const session = { accessToken, userId };
  const status = useFairUseStatus(session);
  const policies = new Map(status.data?.accounts.map((account) => [account.account, account]));
  function settingsFor(account: SubscriptionAccount) {
    const policy = policies.get(account.account);
    if (status.isError || (!policy && !status.isPending))
      return <p className="border-t pt-6 text-muted-foreground">Subscription settings are unavailable.</p>;
    return policy ? (
      <PolicyCard account={policy} session={session} retired={!!account.retired} />
    ) : (
      <p className="border-t pt-6 text-muted-foreground">Loading subscription settings…</p>
    );
  }
  const [route, setRoute] = useSubscriptionLogRouting();
  const selectAccount = (id: string | null) => void setRoute({ subscription_id: id }, { history: "push" });
  const queryClient = useQueryClient();
  const key = ["chatgpt-subscriptions", userId];
  const [confirmation, setConfirmation] = useState<ActionRequest | null>(null);
  const [nameDialog, setNameDialog] = useState<{ account?: SubscriptionAccount } | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [review, setReview] = useState<{ account: string; modelId?: string } | null>(null);
  const nameOptions: UseMutationOptions<
    SubscriptionAccount,
    Error,
    { account?: SubscriptionAccount; displayName: string }
  > = {
    mutationFn: ({ account, displayName }) =>
      account
        ? renameSubscription(accessToken, account.account, displayName)
        : createSubscription(accessToken, displayName),
    onMutate: () => queryClient.cancelQueries({ queryKey: key }),
    onSuccess: (saved, { account }) => {
      setNameDialog(null);
      if (!account) selectAccount(saved.subscription_id);
      void status.refetch();
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  };
  const nameMutation = useMutation(nameOptions);
  const openNameDialog = (account?: SubscriptionAccount) => {
    nameMutation.reset();
    setDisplayName(account ? subscriptionName(account) : "");
    setNameDialog({ account });
  };
  const mutationOptions: UseMutationOptions<void, Error, ActionRequest> = {
    mutationFn: async ({ account, steps }: ActionRequest) => {
      for (const step of steps) await updateSubscription(accessToken, account.account, step);
    },
    onMutate: () => queryClient.cancelQueries({ queryKey: key }),
    onSuccess: (_, { steps }) => {
      setConfirmation(null);
      if (steps.includes("retire")) selectAccount(null);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  };
  const mutation = useMutation(mutationOptions);
  const options: UseQueryOptions<SubscriptionOverview, Error> = {
    queryKey: key,
    queryFn: ({ signal }) => getSubscriptions(accessToken, signal),
    enabled: !mutation.isPending && !nameMutation.isPending,
    retry: false,
    refetchInterval: (state) => {
      if (state.state.error instanceof ApiError && [401, 403].includes(state.state.error.status)) return false;
      return state.state.data?.accounts.some((account) => account.state === "login_pending") ? 3000 : 15000;
    },
  };
  const query = useQuery(options);
  const items = (query.data?.accounts ?? []).map(accountItem);
  const selected = selectSubscription(items, route.subscription_id);
  const authError = [status.error, query.error, mutation.error, nameMutation.error].find(
    (error) => error instanceof ApiError && [401, 403].includes(error.status),
  );
  const act = (request: ActionRequest) => {
    mutation.reset();
    if (request.title) setConfirmation(request);
    else mutation.mutate(request);
  };
  const busy = mutation.isPending || nameMutation.isPending;
  const unavailable = query.isPending || query.isError;
  function renderCard(account: SubscriptionAccount) {
    return (
      <AccountCard
        key={account.account}
        account={account}
        busy={busy || query.isFetching || query.isError}
        act={act}
        rename={openNameDialog}
        assign={(item, modelId) => setReview({ account: item.account, modelId })}
        settings={settingsFor(account)}
      />
    );
  }
  function refreshStatus() {
    mutation.reset();
    void status.refetch();
    void query.refetch();
  }
  if (authError)
    return (
      <div role="alert" className="p-6">
        <h1 className="text-xl font-semibold">Administrator access required</h1>
        <p className="my-3">Your session has expired or no longer has permission to manage subscriptions.</p>
        <a className="text-primary underline" href={uiHref("login")}>
          Sign in again
        </a>
      </div>
    );

  return (
    <SubscriptionPage
      view="accounts"
      subscriptionId={selected?.id}
      description="Manage the subscription accounts used by this gateway"
      controls={
        <>
          <Button disabled={unavailable || busy} onClick={() => openNameDialog()}>
            <Plus />
            Add subscription
          </Button>
          <Button
            variant="outline"
            disabled={query.isFetching || mutation.isPending || nameMutation.isPending}
            onClick={refreshStatus}
          >
            <RefreshCw />
            Refresh status
          </Button>
        </>
      }
    >
      {query.isPending && <LoadingCard label="Loading subscriptions…" />}
      {query.isError && <ErrorMessage>Subscriptions could not be refreshed. Retry with Refresh status.</ErrorMessage>}
      {mutation.isError && (
        <ErrorMessage>The action could not be completed. Refresh the status before retrying.</ErrorMessage>
      )}
      {query.data && (
        <>
          <p className="text-sm text-muted-foreground">
            {query.data.accounts.filter((account) => !account.retired && account.token_valid).length} of{" "}
            {query.data.accounts.filter((account) => !account.retired).length} subscriptions signed in
          </p>
          <ConfigurationProblems problems={query.data.problems} />
          {items.length > 0 && (
            <SubscriptionBrowser items={items} selectedId={selected?.id ?? null} onSelect={selectAccount}>
              {selected ? renderCard(selected.account) : <NoActiveSubscriptions />}
            </SubscriptionBrowser>
          )}
          {items.length === 0 && <NoActiveSubscriptions />}
        </>
      )}
      {review && (
        <SubscriptionBulkAssignment
          accessToken={accessToken}
          account={review.account}
          modelId={review.modelId}
          onClose={() => setReview(null)}
          onSaved={() => {
            void queryClient.invalidateQueries({ queryKey: key });
          }}
        />
      )}
      <SubscriptionNameDialog
        nameDialog={nameDialog}
        displayName={displayName}
        setDisplayName={setDisplayName}
        busy={nameMutation.isPending}
        failed={nameMutation.isError}
        close={() => setNameDialog(null)}
        save={() => {
          if (nameDialog) nameMutation.mutate({ ...nameDialog, displayName: displayName.trim() });
        }}
      />
      <ConfirmDialog
        confirmation={confirmation}
        pending={mutation.isPending}
        failed={mutation.isError}
        close={() => setConfirmation(null)}
        confirm={(request) => mutation.mutate(request)}
      />
    </SubscriptionPage>
  );
}

export default function ChatGPTSubscriptionsPage() {
  const { accessToken, userId, userRole, isViewOnly, isLoading, isAuthorized } = useAuthorized();
  if (isLoading)
    return (
      <p className="p-6" role="status">
        Checking your session…
      </p>
    );
  const canManage = !isViewOnly && isProxyAdminRole(userRole ?? "");
  if (!isAuthorized || !accessToken || !canManage)
    return (
      <p className="p-6" role="alert">
        Proxy administrator access is required to manage ChatGPT subscriptions.
      </p>
    );
  return <Subscriptions key={`${userId}:${accessToken}`} accessToken={accessToken} userId={userId} />;
}
