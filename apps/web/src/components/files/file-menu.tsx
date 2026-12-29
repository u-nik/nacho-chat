import { Ellipsis, Trash2 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { FileAttachment } from "@/types";

interface FileMenuProps {
  file: FileAttachment;
  onRemove: () => void;
  className?: string;
}

// The menu on a file of a sent message. It is there only for whoever may remove the file.
export function FileMenu({ file, onRemove, className }: FileMenuProps) {
  const texts = useMessages().files;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={texts.actionsFor({ name: file.name })}
        title={texts.actionsFor({ name: file.name })}
        className={cn(buttonVariants({ variant: "secondary", size: "icon" }), "shrink-0", className)}
        data-testid="attachment-menu"
      >
        <Ellipsis aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-testid="attachment-menu-content">
        <DropdownMenuItem variant="danger" onSelect={onRemove} data-testid="attachment-remove">
          <Trash2 aria-hidden="true" />
          {texts.removeFile}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
