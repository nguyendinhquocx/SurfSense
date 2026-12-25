import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { SettingsSection } from "@/features/settings/settings-section"
import { intl } from "@/i18n/intl"

import {
  getInstructions,
  instructionsQueryKey,
  MAX_INSTRUCTION_LENGTH,
  saveInstructions,
  type Instructions,
} from "./instructions-api"

export function InstructionsSettings({
  onDirtyChange,
  onSavingChange,
  confirmingDiscard,
  resetKey,
}: {
  onDirtyChange: (dirty: boolean) => void
  onSavingChange: (saving: boolean) => void
  confirmingDiscard: boolean
  resetKey: number
}) {
  const queryClient = useQueryClient()
  const saved = useQuery({
    queryKey: instructionsQueryKey,
    queryFn: ({ signal }) => getInstructions(signal),
  })
  const [localDraft, setLocalDraft] = useState<{
    resetKey: number
    value: Instructions
  } | null>(null)
  const confirmingDiscardRef = useRef(confirmingDiscard)
  const current =
    localDraft?.resetKey === resetKey ? localDraft.value : saved.data
  const dirty =
    current !== undefined &&
    saved.data !== undefined &&
    (current.basic !== saved.data.basic || current.agentic !== saved.data.agentic)
  const save = useMutation({
    mutationFn: saveInstructions,
    onSuccess: (next) => {
      queryClient.setQueryData(instructionsQueryKey, next)
      setLocalDraft(null)
      toast.success(
        intl.formatMessage({
          id: "settings_instructions_saved_toast",
          defaultMessage: "Instructions saved for new turns.",
        })
      )
    },
  })
  const { isError, isPending, mutate, reset } = save

  useLayoutEffect(() => {
    confirmingDiscardRef.current = confirmingDiscard
  }, [confirmingDiscard])

  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    onSavingChange(isPending)
  }, [isPending, onSavingChange])

  useEffect(() => {
    function saveShortcut(event: KeyboardEvent) {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "s"
      ) {
        event.preventDefault()
        if (!confirmingDiscardRef.current && dirty && current && !isPending)
          mutate(current)
      }
    }
    window.addEventListener("keydown", saveShortcut, true)
    return () => window.removeEventListener("keydown", saveShortcut, true)
  }, [current, dirty, isPending, mutate])

  const heading = intl.formatMessage({
    id: "settings_instructions_title",
    defaultMessage: "Instructions",
  })
  const description = intl.formatMessage({
    id: "settings_instructions_body",
    defaultMessage:
      "Add guidance for new Basic and Agentic turns. Leave a field empty to keep SurfSense’s default instructions.",
  })

  if (saved.isPending) {
    return (
      <SettingsSection title={heading} description={description}>
        <Skeleton className="h-56 w-full" />
      </SettingsSection>
    )
  }

  if (saved.isError && !saved.data) {
    return (
      <SettingsSection title={heading} description={description}>
        <div className="space-y-3">
          <p role="alert" className="text-sm text-destructive">
            {intl.formatMessage({
              id: "settings_instructions_load_error",
              defaultMessage:
                "Could not load instructions. Check the connection and retry.",
            })}
          </p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => void saved.refetch()}
          >
            {intl.formatMessage({
              id: "settings_instructions_retry_button",
              defaultMessage: "Retry",
            })}
          </Button>
        </div>
      </SettingsSection>
    )
  }

  if (!current || !saved.data) return null

  const basicId = "settings-instructions-basic"
  const agenticId = "settings-instructions-agentic"
  const savingLabel = intl.formatMessage({
    id: "settings_instructions_saving_button",
    defaultMessage: "Saving",
  })
  const onChange = (next: Instructions) => {
    reset()
    setLocalDraft({ resetKey, value: next })
  }
  const submit = () => {
    if (!confirmingDiscard && dirty && !isPending) mutate(current)
  }

  return (
    <div className="h-full min-w-0 [&_[data-slot=scroll-fade-viewport]]:px-3 sm:[&_[data-slot=scroll-fade-viewport]]:px-7">
      <SettingsSection title={heading} description={description}>
        <div className="space-y-6">
          <div className="min-w-0 space-y-2">
            <Label htmlFor={basicId}>
              {intl.formatMessage({
                id: "settings_instructions_basic_label",
                defaultMessage: "Basic",
              })}
            </Label>
            <p
              id={`${basicId}-description`}
              className="text-sm text-pretty text-muted-foreground"
            >
              {intl.formatMessage({
                id: "settings_instructions_basic_body",
                defaultMessage: "Used by Basic chat replies.",
              })}
            </p>
            <Textarea
              id={basicId}
              aria-describedby={`${basicId}-description`}
              maxLength={MAX_INSTRUCTION_LENGTH}
              value={current.basic}
              placeholder={intl.formatMessage({
                id: "settings_instructions_basic_placeholder",
                defaultMessage:
                  "Example: Answer in Vietnamese, briefly, and cite my sources.",
              })}
              disabled={isPending}
              className="min-h-32 max-h-80 resize-y"
              onChange={(event) =>
                onChange({ ...current, basic: event.currentTarget.value })
              }
            />
          </div>
          <div className="min-w-0 space-y-2">
            <Label htmlFor={agenticId}>
              {intl.formatMessage({
                id: "settings_instructions_agentic_label",
                defaultMessage: "Agentic",
              })}
            </Label>
            <p
              id={`${agenticId}-description`}
              className="text-sm text-pretty text-muted-foreground"
            >
              {intl.formatMessage({
                id: "settings_instructions_agentic_body",
                defaultMessage: "Used by Agentic replies with OpenCode.",
              })}
            </p>
            <Textarea
              id={agenticId}
              aria-describedby={`${agenticId}-description`}
              maxLength={MAX_INSTRUCTION_LENGTH}
              value={current.agentic}
              placeholder={intl.formatMessage({
                id: "settings_instructions_agentic_placeholder",
                defaultMessage:
                  "Example: Check the source files before answering and explain your steps.",
              })}
              disabled={isPending}
              className="min-h-32 max-h-80 resize-y"
              onChange={(event) =>
                onChange({ ...current, agentic: event.currentTarget.value })
              }
            />
          </div>
          <div className="space-y-3">
            {isError ? (
              <p role="alert" className="text-sm text-destructive">
                {intl.formatMessage({
                  id: "settings_instructions_save_error",
                  defaultMessage:
                    "Could not save or reload instructions. Your draft is still here; retry.",
                })}
              </p>
            ) : null}
            <Button
              type="button"
              disabled={!dirty || isPending}
              className="min-h-11 w-full sm:w-auto"
              onClick={submit}
            >
              {isPending
                ? savingLabel
                : isError
                  ? intl.formatMessage({
                      id: "settings_instructions_retry_button",
                      defaultMessage: "Retry",
                    })
                  : intl.formatMessage({
                      id: "settings_instructions_save_button",
                      defaultMessage: "Save",
                    })}
            </Button>
          </div>
        </div>
      </SettingsSection>
    </div>
  )
}
