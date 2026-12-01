import type { ReactNode } from "react";
import {
  NUMERIC_CELL_CLASS,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/cva.config";

type Column = string | { label: string; align?: "right"; hidden?: boolean };

// The first column absorbs the remaining width and shortens long names, so the values stay in view.
export function FairUseTable({ name, columns, children }: { name: string; columns: Column[]; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-lg border">
      <Table aria-label={name}>
        <TableHeader className="bg-muted/50">
          <TableRow>
            {columns.map((column, index) => {
              const { label, align, hidden } =
                typeof column === "string" ? { label: column, align: undefined, hidden: false } : column;
              return (
                <TableHead
                  key={label}
                  scope="col"
                  className={cn("px-3", index === 0 && "w-full min-w-40", align && NUMERIC_CELL_CLASS)}
                >
                  {hidden ? <span className="sr-only">{label}</span> : label}
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>{children}</TableBody>
      </Table>
    </div>
  );
}

export function NameCell({ children, id }: { children: string; id?: string }) {
  return (
    <TableCell className="max-w-0 min-w-40 px-3" title={children}>
      <span className={cn("block truncate", children === id && "font-mono text-xs text-muted-foreground")}>
        {children}
      </span>
    </TableCell>
  );
}

export function NumberCell({ children }: { children: ReactNode }) {
  return <TableCell className={cn("px-3", NUMERIC_CELL_CLASS)}>{children}</TableCell>;
}
