import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { StatusTone } from "@/components/shared/table_cells/status_badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cva.config";

export interface SubscriptionItem {
  id: string;
  name: string;
  status?: string;
  tone?: StatusTone;
  value?: string;
  retired?: boolean;
}

const DOTS: Record<StatusTone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  error: "bg-destructive",
  info: "bg-info",
  neutral: "bg-muted-foreground/50",
};

/** An explicit choice may be retired; the fallback is always the first active subscription. */
export function selectSubscription<T extends SubscriptionItem>(items: T[], id: string | null): T | undefined {
  return items.find((item) => item.id === id) ?? items.find((item) => !item.retired);
}

function Entry({ item, current, onSelect }: { item: SubscriptionItem; current: boolean; onSelect: () => void }) {
  return (
    <li>
      <button
        type="button"
        aria-current={current ? "true" : undefined}
        onClick={onSelect}
        title={item.name}
        className={cn(
          "w-full rounded-md px-3 py-2 text-left text-sm transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
          current && "bg-muted",
        )}
      >
        <span className="flex items-baseline justify-between gap-3">
          <span className={cn("min-w-0 truncate", item.retired ? "text-muted-foreground" : "font-medium")}>
            {item.name}
          </span>
          {item.value && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{item.value}</span>}
        </span>
        {item.status && (
          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={cn("size-1.5 shrink-0 rounded-full", DOTS[item.tone ?? "neutral"])} aria-hidden />
            <span className="min-w-0 truncate">{item.status}</span>
          </span>
        )}
      </button>
    </li>
  );
}

export function SubscriptionBrowser({
  items,
  selectedId,
  onSelect,
  allLabel,
  children,
}: {
  items: SubscriptionItem[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  allLabel?: string;
  children: ReactNode;
}) {
  const active = items.filter((item) => !item.retired);
  const retired = items.filter((item) => item.retired);
  const position = active.findIndex((item) => item.id === selectedId);
  const retiredSelected = retired.some((item) => item.id === selectedId);
  const [retiredOpen, setRetiredOpen] = useState(retiredSelected);
  const entry = (item: SubscriptionItem) => (
    <Entry key={item.id} item={item} current={item.id === selectedId} onSelect={() => onSelect(item.id)} />
  );
  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <nav aria-label="Subscriptions" className="min-w-0 space-y-2 lg:sticky lg:top-6 lg:self-start">
        {active.length > 1 && (
          <div className="flex h-8 items-center justify-between pl-3 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {position < 0 ? `${active.length} subscriptions` : `${position + 1} of ${active.length}`}
            </span>
            <span className="flex">
              <Button
                variant="ghost"
                size="icon-sm"
                title="Previous subscription"
                aria-label="Previous subscription"
                disabled={position <= 0}
                onClick={() => onSelect(active[position - 1].id)}
              >
                <ChevronLeft />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                title="Next subscription"
                aria-label="Next subscription"
                disabled={retiredSelected || position === active.length - 1}
                onClick={() => onSelect(active[position + 1].id)}
              >
                <ChevronRight />
              </Button>
            </span>
          </div>
        )}
        <ul className="max-h-60 space-y-1 overflow-y-auto p-1 lg:max-h-[60dvh]">
          {allLabel && (
            <Entry item={{ id: "", name: allLabel }} current={selectedId === null} onSelect={() => onSelect(null)} />
          )}
          {active.map(entry)}
        </ul>
        {retired.length > 0 && (
          <details
            open={retiredOpen || retiredSelected}
            onToggle={(event) => setRetiredOpen(event.currentTarget.open)}
            className="text-xs"
          >
            <summary className="cursor-pointer px-3 py-1 text-muted-foreground hover:text-foreground">
              Retired subscriptions ({retired.length})
            </summary>
            <ul className="max-h-60 space-y-1 overflow-y-auto p-1">{retired.map(entry)}</ul>
          </details>
        )}
      </nav>
      <div className="min-w-0 space-y-6">{children}</div>
    </div>
  );
}
