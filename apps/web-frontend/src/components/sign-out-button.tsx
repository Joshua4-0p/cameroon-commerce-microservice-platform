"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { signOut } from "@/lib/api";

export function SignOutButton() {
  const t = useTranslations("auth");
  const [pending, setPending] = useState(false);
  return (
    <Button
      variant="secondary"
      disabled={pending}
      onClick={() => {
        setPending(true);
        void signOut();
      }}
    >
      {t("signOut")}
    </Button>
  );
}
