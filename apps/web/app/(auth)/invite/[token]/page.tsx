import { Suspense } from "react";
import { AcceptInviteView } from "@/features/organization";

// params are URL data: read them inside <Suspense>. The (auth) group keeps this
// page outside the dashboard shell — the person isn't signed in yet.
export default function InvitePage({ params }: PageProps<"/invite/[token]">) {
  return (
    <Suspense fallback={null}>
      {params.then(({ token }) => (
        <AcceptInviteView token={token} />
      ))}
    </Suspense>
  );
}
