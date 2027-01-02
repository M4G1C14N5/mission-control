"use client";

import { useState, useTransition, type FormEvent } from "react";
import { asOwner } from "@/components/owner-sign-in";

/**
 * [state, onSubmit, pending] for a form with a server action. Unlike <form action>, it keeps what
 * was typed when the answer is an error.
 * Put method="post" on the form, so nothing ends up in the address before the page is ready.
 */
export function useSubmit<S extends { ok: boolean } | null>(action: (prev: S, form: FormData) => Promise<S>, done?: () => void) {
  const [state, setState] = useState<S>(null as S);
  const [pending, start] = useTransition();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    start(async () => {
      const res = await asOwner(() => action(state, form));
      setState(res);
      if (res?.ok) done?.();
    });
  };
  return [state, submit, pending] as const;
}
