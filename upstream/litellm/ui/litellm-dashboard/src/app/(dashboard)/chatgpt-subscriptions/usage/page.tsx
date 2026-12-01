"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import useAuthorized from "@/app/(dashboard)/hooks/useAuthorized";
import { isProxyAdminRole } from "@/utils/roles";
import { uiHref } from "@/utils/uiHref";
import { RefreshCw } from "lucide-react";
import { Field, FieldLabel } from "@/components/ui/field";
import { StatusBadge } from "@/components/shared/table_cells/status_badge";
import { ErrorMessage, LoadingCard, SubscriptionPage } from "@/components/subscriptions/SubscriptionPage";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import type { SubscriptionAccount } from "@/lib/http/chatgptSubscriptions";
import { subscriptionLogsLink, useSubscriptionLogRouting } from "@/components/logs/request/subscriptionLogRouting";
import { FairUseTable, NumberCell } from "@/components/subscriptions/fair-use/FairUseTable";
import { SubscriptionBrowser, type SubscriptionItem } from "@/components/subscriptions/SubscriptionBrowser";
import { useModelSubscriptions } from "@/components/subscriptions/SubscriptionPicker";
import { TableCell, TableRow } from "@/components/ui/table";
import { getObservedUsage, type SubscriptionUsage, type UsageRange } from "@/lib/http/subscriptionUsage";

function recorded(value: number | null | undefined, unknown: number | undefined, direction: string) {
  const amount = value == null ? "Unknown" : `${value.toLocaleString()} recorded`;
  return unknown
    ? `${amount} · ${unknown} ${unknown === 1 ? "attempt" : "attempts"} without ${direction} usage`
    : amount;
}

function UsageCard({ item, range }: { item: SubscriptionUsage; range: UsageRange }) {
  const metrics = [
    ["Logical requests", item.logical_requests],
    ["Provider attempts", item.provider_attempts],
    ["Failed attempts", item.failed_attempts],
    ["Reserve switches", item.reserve_switches],
    ["Input tokens", recorded(item.input_tokens, item.unknown_input_attempts, "input")],
    ["Output tokens", recorded(item.output_tokens, item.unknown_output_attempts, "output")],
  ];
  const selected = { ...range, subscription_id: item.subscription_id };
  let status = "Subscription";
  if (item.retired === null) status = "Historical subscription";
  if (item.retired) status = "Retired subscription";
  return (
    <Card role="region" aria-label={`Usage for ${item.display_name}`}>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <CardTitle>
            <h2 className="break-words">{item.display_name}</h2>
          </CardTitle>
          <StatusBadge tone="neutral" label={status} />
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Link
            className={buttonVariants({ variant: "outline", size: "sm" })}
            href={subscriptionLogsLink(uiHref("logs/"), selected)}
            aria-label={`View logs for ${item.display_name}`}
          >
            View logs
          </Link>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
          {metrics.map(([name, value]) => (
            <div key={name} className="min-w-0">
              <dt className="text-sm text-muted-foreground">{name}</dt>
              <dd className="break-words font-medium tabular-nums">
                {typeof value === "number" ? value.toLocaleString() : value ?? 0}
              </dd>
            </div>
          ))}
        </dl>
        {!!item.historical_names?.length && (
          <p className="text-sm break-words text-muted-foreground">
            Names in retained logs: {item.historical_names.join(", ")}
          </p>
        )}
        <details className="space-y-2 text-sm">
          <summary className="cursor-pointer font-medium">Connection history</summary>
          {item.revisions?.length ? (
            item.revisions.map((revision) => (
              <div key={revision.connection_revision ?? "unknown"} className="mt-3 space-y-1 rounded-lg border p-3">
                <p className="font-mono text-xs break-all text-muted-foreground">
                  {revision.connection_revision ?? "Unknown connection revision"}
                </p>
                <p>
                  {revision.logical_requests} requests · {revision.provider_attempts} attempts ·{" "}
                  {revision.failed_attempts} failures · {revision.reserve_switches} reserve switches
                </p>
                <p>Input: {recorded(revision.input_tokens, revision.unknown_input_attempts, "input")}</p>
                <p>Output: {recorded(revision.output_tokens, revision.unknown_output_attempts, "output")}</p>
              </div>
            ))
          ) : (
            <p>No recorded attempts in this period.</p>
          )}
        </details>
      </CardContent>
    </Card>
  );
}

function usageItems(accounts: SubscriptionAccount[], usage: SubscriptionUsage[]): SubscriptionItem[] {
  const known = new Set(accounts.map((account) => account.subscription_id));
  const recorded = usage.filter((item) => !known.has(item.subscription_id));
  return [
    ...accounts.map((account) => ({
      id: account.subscription_id,
      name: account.display_name || account.account,
      retired: account.retired,
    })),
    ...recorded.map((item) => ({
      id: item.subscription_id,
      name: item.display_name,
      retired: item.retired !== false,
    })),
  ];
}

function UsageOverview({ items, range }: { items: SubscriptionUsage[]; range: UsageRange }) {
  return (
    <FairUseTable
      name="Observed usage by subscription"
      columns={[
        "Subscription",
        { label: "Requests", align: "right" },
        { label: "Attempts", align: "right" },
        { label: "Failed", align: "right" },
        { label: "Reserve switches", align: "right" },
        { label: "Actions", hidden: true },
      ]}
    >
      {items.map((item) => {
        const selected = { ...range, subscription_id: item.subscription_id };
        const counts = [item.logical_requests, item.provider_attempts, item.failed_attempts, item.reserve_switches];
        return (
          <TableRow key={item.subscription_id}>
            <TableCell className="max-w-0 min-w-40 truncate px-3" title={item.display_name}>
              <Link
                className={
                  item.retired === false ? "font-medium hover:underline" : "text-muted-foreground hover:underline"
                }
                href={subscriptionLogsLink(uiHref("chatgpt-subscriptions/usage/"), selected)}
                aria-label={`View usage for ${item.display_name}`}
              >
                {item.display_name}
              </Link>
            </TableCell>
            {counts.map((count, index) => (
              <NumberCell key={index}>{count.toLocaleString()}</NumberCell>
            ))}
            <TableCell className="text-right">
              <Link
                className={buttonVariants({ variant: "ghost", size: "xs" })}
                href={subscriptionLogsLink(uiHref("logs/"), selected)}
                aria-label={`View logs for ${item.display_name}`}
              >
                View logs
              </Link>
            </TableCell>
          </TableRow>
        );
      })}
    </FairUseTable>
  );
}

function Usage({ accessToken, userId }: { accessToken: string; userId: string | null }) {
  const [route, setRoute] = useSubscriptionLogRouting();
  const [defaults] = useState(() => {
    const end = new Date();
    end.setMilliseconds(0);
    return { start_date: new Date(end.getTime() - 86400000).toISOString(), end_date: end.toISOString() };
  });
  const range: UsageRange = {
    start_date: route.start_date ?? defaults.start_date,
    end_date: route.end_date ?? defaults.end_date,
    subscription_id: route.subscription_id,
  };
  const [draft, setDraft] = useState({ start: range.start_date.slice(0, 19), end: range.end_date.slice(0, 19) });
  const [invalid, setInvalid] = useState(false);
  const query = useQuery({
    queryKey: ["subscription-observed-usage", userId, range],
    queryFn: ({ signal }) => getObservedUsage(accessToken, range, signal),
    retry: false,
  });
  const registry = useModelSubscriptions(accessToken);
  const items = usageItems(registry.data?.accounts ?? [], query.data?.subscriptions ?? []);
  const data = query.isError ? undefined : query.data;
  const period = { start_date: data?.start_date ?? range.start_date, end_date: data?.end_date ?? range.end_date };
  function applyPeriod(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const start = Date.parse(draft.start + "Z"),
      end = Date.parse(draft.end + "Z");
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    void setRoute({ start_date: new Date(start).toISOString(), end_date: new Date(end).toISOString() });
  }
  return (
    <SubscriptionPage
      view="usage"
      subscriptionId={route.subscription_id}
      description="Requests and provider attempts recorded by this gateway"
      controls={
        <>
          <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
            <RefreshCw />
            Refresh usage
          </Button>
        </>
      }
    >
      <p className="max-w-prose text-sm text-muted-foreground">
        These are locally recorded requests and provider attempts, separate from provider quota and reset windows. No
        subscription fee is converted into a per-request charge. One request can use multiple subscriptions, so their
        request counts must not be added together.
      </p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={applyPeriod}>
        <Field className="w-full gap-2 sm:w-56">
          <FieldLabel htmlFor="usage-start">From (UTC)</FieldLabel>
          <Input
            id="usage-start"
            type="datetime-local"
            step="1"
            value={draft.start}
            onChange={(event) => setDraft({ ...draft, start: event.target.value })}
            required
          />
        </Field>
        <Field className="w-full gap-2 sm:w-56">
          <FieldLabel htmlFor="usage-end">Through (UTC, inclusive)</FieldLabel>
          <Input
            id="usage-end"
            type="datetime-local"
            step="1"
            value={draft.end}
            onChange={(event) => setDraft({ ...draft, end: event.target.value })}
            required
          />
        </Field>
        <Button type="submit">Apply period</Button>
      </form>
      {invalid && <ErrorMessage>Choose a valid period whose start is before its end.</ErrorMessage>}
      <SubscriptionBrowser
        items={items}
        selectedId={route.subscription_id}
        onSelect={(id) => void setRoute({ subscription_id: id }, { history: "push" })}
        allLabel="All subscriptions"
      >
        {query.isPending && <LoadingCard label="Loading observed usage…" />}
        {query.isError && (
          <ErrorMessage>
            Observed usage is unavailable or your session no longer has administrator access. Retry with Refresh usage.
          </ErrorMessage>
        )}
        {data && (
          <>
            {!data.subscriptions.length && (
              <p className="text-sm text-muted-foreground">No subscriptions or attributed attempts in this period.</p>
            )}
            {route.subscription_id &&
              data.subscriptions.map((item) => <UsageCard key={item.subscription_id} item={item} range={period} />)}
            {!route.subscription_id && data.subscriptions.length > 0 && (
              <UsageOverview items={data.subscriptions} range={period} />
            )}
            <section
              aria-label="History coverage"
              className="max-w-prose space-y-2 border-t pt-6 text-sm text-muted-foreground"
            >
              <h2 className="font-medium text-foreground">History coverage</h2>
              <p>
                Only retained request logs are included. Complete historical coverage is unknown; older or deleted logs
                cannot be reconstructed.
              </p>
              <p>
                Oldest retained log:{" "}
                {data.coverage.earliest_retained_log_at
                  ? new Date(data.coverage.earliest_retained_log_at).toISOString()
                  : "Unknown — no retained logs"}
                .
              </p>
              <p>
                {data.coverage.unattributed_log_records} unattributed log records from ChatGPT in this period. They are
                not assigned to any subscription.
              </p>
              <p>
                {data.coverage.unknown_provider_log_records} records have neither a provider nor subscription
                attribution; their source is unknown.
              </p>
              <p>
                {data.coverage.cache_hit_log_records} ChatGPT cache-hit log records are excluded from provider usage.
                Token totals include recorded values only; missing usage stays unknown.
              </p>
            </section>
          </>
        )}
      </SubscriptionBrowser>
    </SubscriptionPage>
  );
}

export default function SubscriptionUsagePage() {
  const { accessToken, userId, userRole, isLoading, isAuthorized } = useAuthorized();
  if (isLoading)
    return (
      <p className="p-6" role="status">
        Checking your session…
      </p>
    );
  if (!isAuthorized || !accessToken || !isProxyAdminRole(userRole ?? ""))
    return (
      <p className="p-6" role="alert">
        Proxy administrator access is required to view subscription usage.
      </p>
    );
  return <Usage key={`${userId}:${accessToken}`} accessToken={accessToken} userId={userId} />;
}
