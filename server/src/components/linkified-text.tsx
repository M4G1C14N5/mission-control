import { Fragment } from "react";
import { ExternalLink } from "lucide-react";
import { splitTextWithLinks } from "@/lib/notifications";

export function LinkifiedText({
  text,
  showExternalIcon = false,
}: {
  text: string;
  showExternalIcon?: boolean;
}) {
  const segments = splitTextWithLinks(text);
  return (
    <>
      {segments.map((seg, idx) =>
        seg.type === "link" ? (
          <a
            key={idx}
            href={seg.href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent break-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
          >
            {seg.label}
            {showExternalIcon ? (
              <ExternalLink
                className="inline-block h-3 w-3 ml-1 align-[-0.125em]"
                aria-hidden="true"
              />
            ) : null}
          </a>
        ) : (
          <Fragment key={idx}>{seg.value}</Fragment>
        )
      )}
    </>
  );
}
