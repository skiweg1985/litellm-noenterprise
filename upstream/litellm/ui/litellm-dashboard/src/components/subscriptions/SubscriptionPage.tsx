import Link from "next/link";
import type { ReactNode } from "react";
import { WalletCards } from "lucide-react";
import { Page, PageContent } from "@/components/shared/Page";
import { PageHeader, PageHeaderControls, PageHeaderDescription, PageHeaderTitle } from "@/components/shared/PageHeader";
import { Alert, AlertDescription } from "@/components/shared/Alert";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cva.config";
import { subscriptionLogsLink } from "@/components/logs/request/subscriptionLogRouting";
import { uiHref } from "@/utils/uiHref";

const VIEWS = [
  { id: "accounts", label: "Subscriptions", path: "chatgpt-subscriptions/" },
  { id: "fair-use", label: "Fair use", path: "chatgpt-subscriptions/fair-use/" },
  { id: "usage", label: "Observed usage", path: "chatgpt-subscriptions/usage/" },
] as const;

export function SubscriptionPage({
  view,
  subscriptionId = null,
  description,
  controls,
  children,
}: {
  view: (typeof VIEWS)[number]["id"];
  subscriptionId?: string | null;
  description: string;
  controls?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Page>
      <PageHeader>
        <PageHeaderTitle>
          <WalletCards aria-hidden />
          ChatGPT subscriptions
        </PageHeaderTitle>
        <PageHeaderDescription>{description}</PageHeaderDescription>
        {controls && <PageHeaderControls className="flex-wrap">{controls}</PageHeaderControls>}
      </PageHeader>
      <nav aria-label="Subscription views" className="flex shrink-0 gap-6 overflow-x-auto border-b">
        {VIEWS.map(({ id, label, path }) => (
          <Link
            key={id}
            href={subscriptionLogsLink(uiHref(path), { subscription_id: subscriptionId })}
            aria-current={id === view ? "page" : undefined}
            className={cn(
              "flex h-10 items-center border-b-2 text-sm whitespace-nowrap transition-colors outline-none hover:text-foreground focus-visible:bg-muted",
              id === view ? "border-foreground text-foreground" : "border-transparent text-muted-foreground",
            )}
          >
            {label}
          </Link>
        ))}
      </nav>
      <PageContent>{children}</PageContent>
    </Page>
  );
}

export function LoadingCard({ label }: { label: string }) {
  return (
    <Card role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      <CardHeader>
        <Skeleton className="h-5 w-40" />
      </CardHeader>
      <CardContent className="space-y-3">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
      </CardContent>
    </Card>
  );
}

export function ErrorMessage({ children }: { children: ReactNode }) {
  return (
    <Alert variant="error">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}
