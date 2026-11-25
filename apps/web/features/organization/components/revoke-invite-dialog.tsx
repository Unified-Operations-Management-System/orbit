"use client";

import { Button, Dialog } from "@/components/ui";
import type { Member } from "@orbit/api-client";

// Mirrors the deactivate dialog: a plain confirm. The member stays in the list
// as Revoked; only their invite link dies.
export function RevokeInviteDialog({
  member,
  open,
  onClose,
  onConfirm,
}: {
  member: Member;
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} title={`Revoke ${member.name}'s invitation?`}>
      <div className="flex flex-col gap-4">
        <p className="text-muted">
          Their invite link stops working right away. The membership stays in the list, marked Revoked.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={onConfirm}>Revoke</Button>
        </div>
      </div>
    </Dialog>
  );
}
