import { createContext, useContext, useId, type ComponentProps } from "react";
import Link from "next/link";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/http/client";
import { uiHref } from "@/utils/uiHref";

export function modelNameConflict(error: unknown) {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const body = error.body as {
    error?: { type?: string; provider_specific_fields?: { model_id?: unknown; model_name?: unknown } };
  } | null;
  const holder = body?.error?.provider_specific_fields;
  if (
    body?.error?.type !== "subscription_name_conflict" ||
    typeof holder?.model_id !== "string" ||
    typeof holder.model_name !== "string"
  )
    return null;
  return { id: holder.model_id, name: holder.model_name, message: error.message };
}

export const NameConflictContext = createContext<ReturnType<typeof modelNameConflict>>(null);

export function ModelNameInput(props: ComponentProps<typeof Input>) {
  const conflict = useContext(NameConflictContext);
  const id = useId();
  if (!conflict || props.value !== conflict.name) return <Input {...props} />;
  return (
    <>
      <Input {...props} aria-invalid aria-describedby={id} />
      <p role="alert" id={id} className="mt-1 whitespace-normal break-words text-sm text-destructive">
        {conflict.message}{" "}
        <Link
          className="underline"
          href={`${uiHref("models-and-endpoints/")}?model=${encodeURIComponent(conflict.id)}`}
        >
          Open {conflict.name}
        </Link>
      </p>
    </>
  );
}
