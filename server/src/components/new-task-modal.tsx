"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";
import { asOwner } from "@/components/owner-sign-in";
import { AlertTriangle, ChevronDown, Cpu, Plus, Terminal, X } from "lucide-react";
import {
  reconcileModelSelection,
  type AgentModelOption,
} from "@/lib/agent-model";
import type { HarnessChoice } from "@/lib/agent-harness";
import { HarnessOptions, harnessHelp, modelListKey } from "@/components/harness-options";

export interface AgentOption {
  id: string;
  name: string;
  defaultModel?: string | null;
  harness?: string | null;
  harnesses?: HarnessChoice[];
}

export type AddMissionActionResult = { ok: boolean; error?: string } | void;

interface NewTaskModalProps {
  agents: AgentOption[];
  modelsByAgent?: Readonly<Record<string, readonly AgentModelOption[]>>;
  action: (formData: FormData) => Promise<AddMissionActionResult>;
  triggerLabel?: string;
  /** The agent chosen when it opens. */
  agentId?: string;
}

const MIN_TEXTAREA_HEIGHT_PX = 160;

export function NewTaskModal({
  agents,
  modelsByAgent = {},
  action,
  triggerLabel = "Add task",
  agentId = "",
}: NewTaskModalProps) {
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState(agentId);
  const [selectedHarness, setSelectedHarness] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const idPrefix = useId();
  const dialogTitleId = `${idPrefix}-dialog-title`;
  const dialogDescId = `${idPrefix}-dialog-desc`;
  const titleInputId = `${idPrefix}-title`;
  const descInputId = `${idPrefix}-description`;
  const assigneeInputId = `${idPrefix}-assignee`;
  const priorityInputId = `${idPrefix}-priority`;
  const modelInputId = `${idPrefix}-model`;
  const modelHelpId = `${idPrefix}-model-help`;

  const harnessInputId = `${idPrefix}-harness`;

  const selectedAgent = agents.find((a) => a.id === selectedAgentId) ?? null;
  const harnesses = selectedAgent?.harnesses ?? [];
  const listKey = modelListKey(harnesses, selectedHarness) || selectedAgentId;
  const defaultModel = selectedHarness
    ? harnesses.find((h) => h.harness === selectedHarness)?.defaultModel
    : selectedAgent?.defaultModel;
  const {
    models: agentModels,
    enabled: hasModels,
    model: effectiveModel,
  } = reconcileModelSelection(listKey, selectedModel, modelsByAgent);
  const selectedModelOption =
    agentModels.find((m) => m.id === effectiveModel) ?? null;
  const defaultModelOption = defaultModel
    ? (agentModels.find((m) => m.id === defaultModel) ?? null)
    : null;

  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const adjustTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(MIN_TEXTAREA_HEIGHT_PX, el.scrollHeight)}px`;
  }, []);

  const closeModal = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => {
      triggerRef.current?.focus();
    });
  }, []);

  useEffect(() => {
    if (!open) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusTimer = requestAnimationFrame(() => {
      titleInputRef.current?.focus();
      adjustTextareaHeight();
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeModal();
        return;
      }

      if (e.key === "Tab" && dialogRef.current) {
        const focusableElements = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );

        if (focusableElements.length === 0) return;

        const firstEl = focusableElements[0];
        const lastEl = focusableElements[focusableElements.length - 1];
        const activeEl = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (activeEl === firstEl || !dialogRef.current.contains(activeEl)) {
            e.preventDefault();
            lastEl.focus();
          }
        } else {
          if (activeEl === lastEl || !dialogRef.current.contains(activeEl)) {
            e.preventDefault();
            firstEl.focus();
          }
        }
      }
    };

    const handleResize = () => {
      adjustTextareaHeight();
    };

    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleResize);

    return () => {
      cancelAnimationFrame(focusTimer);
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleResize);
    };
  }, [open, closeModal, adjustTextareaHeight]);

  const handleDescriptionChange = (
    e: React.ChangeEvent<HTMLTextAreaElement>
  ) => {
    setDescription(e.target.value);
    adjustTextareaHeight();
  };

  const handleAgentChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextAgentId = e.target.value;
    const next = reconcileModelSelection(
      nextAgentId,
      selectedModel,
      modelsByAgent
    );
    setSelectedAgentId(nextAgentId);
    setSelectedHarness("");
    setSelectedModel(next.model);
    setErrorMessage(null);
  };

  const handleHarnessChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedHarness(e.target.value);
    setSelectedModel(reconcileModelSelection(modelListKey(harnesses, e.target.value), selectedModel, modelsByAgent).model);
    setErrorMessage(null);
  };

  const handleModelChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedModel(e.target.value);
    setErrorMessage(null);
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const title = String(formData.get("title") || "").trim();
    if (!title) {
      titleInputRef.current?.focus();
      return;
    }

    setErrorMessage(null);
    startTransition(async () => {
      try {
        const result = await asOwner(() => action(formData));
        if (result && !result.ok) {
          setErrorMessage(result.error || "Could not create task. Try again.");
          return;
        }
        setDescription("");
        setSelectedAgentId(agentId);
        setSelectedHarness("");
        setSelectedModel("");
        setErrorMessage(null);
        formRef.current?.reset();
        if (textareaRef.current) {
          textareaRef.current.style.height = `${MIN_TEXTAREA_HEIGHT_PX}px`;
        }
        closeModal();
      } catch {
        setErrorMessage("Could not create task. Try again.");
      }
    });
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center justify-center gap-1.5 min-h-11 rounded-lg bg-accent px-3 text-base whitespace-nowrap sm:px-4 font-semibold text-panel hover:bg-accent-hover transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
        <span>{triggerLabel}</span>
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center sm:p-4 bg-black/50"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              closeModal();
            }
          }}
        >
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={dialogTitleId}
            aria-describedby={dialogDescId}
            className="flex h-dvh w-full flex-col bg-panel text-ink sm:h-auto sm:max-h-[90dvh] sm:max-w-2xl sm:rounded-xl sm:border sm:border-line shadow-xl"
          >
            {/* Modal Header */}
            <div className="flex flex-none items-start justify-between gap-3 border-b border-line px-4 py-3.5 sm:px-6 sm:py-4">
              <div className="space-y-0.5">
                <h2
                  id={dialogTitleId}
                  className="text-base font-semibold text-ink"
                >
                  Add new task
                </h2>
                <p id={dialogDescId} className="text-xs text-ink-3">
                  Create a pending task on the Mission Control board.
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label="Close add task dialog"
                className="inline-flex h-9 w-9 flex-none items-center justify-center rounded-md text-ink-3 hover:bg-panel-muted hover:text-ink transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* Modal Form */}
            <form
              ref={formRef}
              onSubmit={handleSubmit}
              className="flex flex-1 min-h-0 flex-col"
            >
              <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5 space-y-4">
                <div>
                  <label
                    htmlFor={titleInputId}
                    className="block text-xs font-medium text-ink-2 mb-1.5"
                  >
                    Title <span className="text-status-danger-fg">*</span>
                  </label>
                  <input
                    ref={titleInputRef}
                    id={titleInputId}
                    type="text"
                    name="title"
                    placeholder="Short summary of the task..."
                    required
                    className="w-full rounded-md border border-line bg-bg px-3 py-2 text-sm text-ink placeholder:text-ink-3 outline-none focus:border-accent focus:ring-1 focus:ring-accent"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label
                      htmlFor={descInputId}
                      className="block text-xs font-medium text-ink-2"
                    >
                      Description
                    </label>
                    <span className="text-xs text-ink-3">
                      Auto-expands as you type
                    </span>
                  </div>
                  <textarea
                    ref={textareaRef}
                    id={descInputId}
                    name="description"
                    rows={6}
                    value={description}
                    onChange={handleDescriptionChange}
                    placeholder="Write the full task specification, context, and acceptance criteria..."
                    style={{ minHeight: `${MIN_TEXTAREA_HEIGHT_PX}px` }}
                    className="w-full resize-none overflow-hidden rounded-md border border-line bg-bg px-3 py-2.5 text-sm leading-relaxed text-ink placeholder:text-ink-3 outline-none focus:border-accent focus:ring-1 focus:ring-accent"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor={assigneeInputId}
                      className="block text-xs font-medium text-ink-2 mb-1.5"
                    >
                      Assignee
                    </label>
                    <div className="relative">
                      <select
                        id={assigneeInputId}
                        name="agentId"
                        value={selectedAgentId}
                        onChange={handleAgentChange}
                        disabled={isPending}
                        className="w-full min-h-11 sm:min-h-10 appearance-none rounded-md border border-line bg-bg py-2 pl-3 pr-9 text-sm text-ink transition-colors hover:border-line-strong disabled:opacity-50 outline-none focus:border-accent focus:ring-1 focus:ring-accent"
                      >
                        <option value="">Unassigned</option>
                        {agents.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3"
                        aria-hidden="true"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor={priorityInputId}
                      className="block text-xs font-medium text-ink-2 mb-1.5"
                    >
                      Priority
                    </label>
                    <div className="relative">
                      <select
                        id={priorityInputId}
                        name="priority"
                        defaultValue="medium"
                        disabled={isPending}
                        className="w-full min-h-11 sm:min-h-10 appearance-none rounded-md border border-line bg-bg py-2 pl-3 pr-9 text-sm text-ink transition-colors hover:border-line-strong disabled:opacity-50 outline-none focus:border-accent focus:ring-1 focus:ring-accent"
                      >
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                      </select>
                      <ChevronDown
                        className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3"
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                </div>

                {harnesses.length > 1 ? (
                  <div>
                    <label htmlFor={harnessInputId} className="flex items-center gap-1.5 text-xs font-medium text-ink-2 mb-1.5">
                      <Terminal className="h-3.5 w-3.5 text-accent flex-none" aria-hidden="true" />
                      <span>Harness</span>
                    </label>
                    <div className="relative">
                      <select
                        id={harnessInputId}
                        name="harness"
                        value={selectedHarness}
                        onChange={handleHarnessChange}
                        disabled={isPending}
                        aria-describedby={`${harnessInputId}-help`}
                        className="w-full min-h-11 sm:min-h-10 appearance-none rounded-md border border-line bg-bg py-2 pl-3 pr-9 text-sm text-ink transition-colors hover:border-line-strong disabled:opacity-50 outline-none focus:border-accent focus:ring-1 focus:ring-accent"
                      >
                        <HarnessOptions choices={harnesses} value={selectedHarness} />
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" aria-hidden="true" />
                    </div>
                    <p id={`${harnessInputId}-help`} className="mt-1.5 text-xs text-ink-3">{harnessHelp(harnesses, selectedHarness)}</p>
                  </div>
                ) : null}

                <div>
                  <label
                    htmlFor={modelInputId}
                    className="flex items-center gap-1.5 text-xs font-medium text-ink-2 mb-1.5"
                  >
                    <Cpu
                      className="h-3.5 w-3.5 text-accent flex-none"
                      aria-hidden="true"
                    />
                    <span>Model</span>
                  </label>
                  <div className="relative">
                    <select
                      id={modelInputId}
                      name="model"
                      value={effectiveModel}
                      onChange={handleModelChange}
                      disabled={!hasModels || isPending}
                      aria-describedby={modelHelpId}
                      className="w-full min-h-11 sm:min-h-10 appearance-none rounded-md border border-line bg-bg py-2 pl-3 pr-9 text-sm text-ink transition-colors hover:border-line-strong disabled:cursor-not-allowed disabled:bg-panel-muted disabled:text-ink-3 outline-none focus:border-accent focus:ring-1 focus:ring-accent"
                    >
                      <option value="">Agent default</option>
                      {agentModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3"
                      aria-hidden="true"
                    />
                  </div>
                  <p id={modelHelpId} className="mt-1.5 text-xs text-ink-3">
                    {!selectedAgentId ? (
                      "Choose an agent to override its model."
                    ) : selectedAgent?.harness === "openclaw" ? (
                      `${selectedAgent.name}'s model is managed in OpenClaw config.`
                    ) : !hasModels ? (
                      selectedHarness ? "Uses this harness's default model." : "Model override is not configurable for this agent."
                    ) : selectedModelOption ? (
                      <>
                        Per-task override:{" "}
                        <code className="font-mono text-ink-2">
                          {selectedModelOption.id}
                        </code>
                      </>
                    ) : selectedAgent && defaultModel ? (
                      <>
                        Uses {selectedAgent.name}&apos;s default:{" "}
                        <span className="font-medium text-ink-2">
                          {defaultModelOption
                            ? defaultModelOption.label
                            : defaultModel}
                        </span>
                        .
                      </>
                    ) : (
                      `Uses ${selectedAgent?.name || selectedAgentId}'s harness default.`
                    )}
                  </p>
                </div>

                {errorMessage ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-md border border-status-danger-border bg-status-danger-bg px-3 py-2 text-xs text-status-danger-fg"
                  >
                    <AlertTriangle
                      className="h-4 w-4 flex-none mt-0.5"
                      aria-hidden="true"
                    />
                    <span className="min-w-0">{errorMessage}</span>
                  </div>
                ) : null}
              </div>

              {/* Modal Footer */}
              <div className="flex flex-none items-center justify-end gap-2.5 border-t border-line bg-panel px-4 py-3.5 sm:px-6 sm:py-4">
                <button
                  type="button"
                  onClick={closeModal}
                  className="min-h-11 rounded-md border border-line bg-panel px-4 py-2 text-sm font-medium text-ink-2 hover:bg-panel-muted hover:text-ink transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isPending}
                  className="min-h-11 rounded-md bg-accent px-4 py-2 text-sm font-medium text-panel hover:bg-accent-hover disabled:opacity-50 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  {isPending ? "Adding..." : "Add task"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}
