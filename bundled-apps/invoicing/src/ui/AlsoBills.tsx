// SPDX-License-Identifier: FSL-1.1-ALv2
//
// "Also bills": the one field and flow every Invoicing surface shows when making an invoice is
// refused because the customer pays a live Stripe subscription (issuer-guard.ts,
// `subscription_stream_conflict`). The person says, in their own words, what else this invoice
// bills; their click stores it (`bills_other_statement_create`, made for this draft, quote or
// row) and the same action, tried again, names it by id. The field follows the server's one rule
// (bills-other.ts), so it never accepts what the server then refuses. Used by the invoice editor,
// a quote's convert, a sourced draft's issue and a row added to a month-end run.
import { app } from "@liaison/host"
import { type Accessor, type Component, createSignal, Show } from "solid-js"
import { statementProblem } from "../bills-other"
import { tr } from "./i18n"
import { inputClass } from "./kit"

export const STREAM_CONFLICT = "subscription_stream_conflict"

/** Whether a tool's answer (or what it threw) is the guard's refusal of a Stripe-billed customer. */
export function isStreamConflict(result: unknown): boolean {
  if (result instanceof Error) return result.message.startsWith(`${STREAM_CONFLICT}:`)
  if (!result || typeof result !== "object") return false
  const err = (result as { error?: { code?: unknown; message?: unknown } }).error
  return (
    err?.code === STREAM_CONFLICT ||
    (typeof err?.message === "string" && err.message.startsWith(`${STREAM_CONFLICT}:`))
  )
}

/** Who the invoice bills and what the statement is for (a saved draft or quote, or none yet). */
export interface StatementFor {
  contact_id?: string | null
  company_id?: string | null
  email?: string | null
  target_id?: string | null
}

export interface AlsoBillsState {
  /** The refusal was seen: the field shows. */
  conflict: Accessor<boolean>
  text: Accessor<string>
  setText: (v: string) => void
  /** Note a tool's answer: a refusal for a Stripe-billed customer opens the field. */
  note: (result: unknown) => void
  /**
   * The call's params, with the person's statement stored first and named by id once the field
   * holds one; the params as they are while it does not. `{ error }` when storing it was refused.
   */
  withStatement: (
    payload: Record<string, unknown>,
    who: StatementFor,
  ) => Promise<{ payload: Record<string, unknown> } | { error: string }>
}

/** The field's state and flow for one surface. */
export function createAlsoBills(): AlsoBillsState {
  const [conflict, setConflict] = createSignal(false)
  const [text, setText] = createSignal("")
  return {
    conflict,
    text,
    setText,
    note: (result) => {
      if (isStreamConflict(result)) setConflict(true)
    },
    withStatement: async (payload, who) => {
      if (!conflict() || statementProblem(text()) !== null) return { payload }
      const r = (await app.invokeTool("bills_other_statement_create", {
        contact_id: who.contact_id ?? null,
        company_id: who.company_id ?? null,
        email: who.email ?? null,
        made_for: "invoice",
        target_id: who.target_id ?? null,
        statement: text().trim(),
      })) as { status?: string; statement_id?: string; error?: { message?: string } } | null
      if (r?.status === "completed" && r.statement_id)
        return { payload: { ...payload, billsOtherStatementId: r.statement_id } }
      return { error: r?.error?.message ?? tr("The request failed.") }
    },
  }
}

/** The field, shown once the refusal was seen. `prompt` says what to do after writing it. */
export const AlsoBillsField: Component<{
  state: AlsoBillsState
  prompt: string
  testid: string
  class?: string
}> = (props) => (
  <Show when={props.state.conflict()}>
    <label
      data-testid={props.testid}
      class={
        props.class ?? "flex flex-col gap-1.5 border-b border-border-subtle px-5 py-2.5 text-[12px]"
      }
    >
      <span class="text-text-tertiary">{props.prompt}</span>
      <input
        data-testid={`${props.testid}-input`}
        class={inputClass}
        value={props.state.text()}
        onInput={(e) => props.state.setText(e.currentTarget.value)}
      />
      <Show
        when={props.state.text().trim() !== "" && statementProblem(props.state.text()) !== null}
      >
        <span data-testid={`${props.testid}-problem`} class="text-text-tertiary">
          {tr(statementProblem(props.state.text()) ?? "")}
        </span>
      </Show>
    </label>
  </Show>
)
