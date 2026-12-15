"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { useApiAction } from "@/hooks/useApiAction";

export function DeleteAccountButton() {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const { error, run } = useApiAction();

  async function handleDelete() {
    await run(() => fetch("/api/profile", { method: "DELETE" }), {
      onSuccess: () => {
        // The route handler already cleared the session cookie; this ends
        // the session on the device the user is using.
        router.push("/login");
        router.refresh();
      },
      fallbackErrorMessage: "Could not delete account. Please try again.",
    });
  }

  if (!confirming) {
    return (
      <button className="btn btn-danger" onClick={() => setConfirming(true)}>
        Delete account
      </button>
    );
  }

  return (
    <div className="confirm-box">
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      <p>Are you sure? This can&apos;t be undone.</p>
      <div className="actions">
        <button className="btn btn-danger" onClick={handleDelete}>
          Yes, delete my account
        </button>
        <button className="btn btn-secondary" onClick={() => setConfirming(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
