import {
  useCallback,
  useInsertionEffect,
  useRef,
  useState,
  type ComponentType,
} from "react"

import { IN_CONTAINER } from "@/app/in-container"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  AiImageEditIcon,
  AudioWaveformIcon,
  BugIcon,
  ChevronLeftIcon,
  Chat01Icon,
  ComputerEthernetIcon,
  HardDriveIcon,
  CpuIcon,
  Image01Icon,
  InformationCircleIcon,
  LicenseIcon,
  LockPasswordIcon,
  Mic01Icon,
  PlugIcon,
  ShareIcon,
  Settings2Icon,
  EmbeddingIcon,
  File02Icon,
  Video01Icon,
} from "@/components/ui/icons"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { AboutSettings } from "@/features/about/about-settings"
import { AccessSettings } from "@/features/access/access-settings"
import { NetworkSettings } from "@/features/egress/network-settings"
import { OfficeSupportSettings } from "@/features/office-support/office-support-settings"
import {
  PluginsSettings,
  type PluginsStart,
} from "@/features/plugins/plugins-settings"
import { LicenseSettings } from "@/features/license/license-settings"
import { useLicensing } from "@/features/license/use-license"
import type { ImportAccepted } from "@/features/migration/api"
import { ImportBundleButton } from "@/features/migration/import-bundle"
import type { ModelSelection } from "@/features/models/selection/api"
import { EmbeddingSettings } from "@/features/embedding/embedding-settings"
import { ReportIssueSettings } from "@/features/feedback/report-issue-settings"
import { ResourceSettings } from "@/features/resources/resource-settings"
import { ShareSettings } from "@/features/shares/share-settings"
import { SearchServerSetting } from "@/features/sources/web/search-server-setting"
import { useBackDismiss } from "@/hooks/use-back-dismiss"
import { useNarrow } from "@/hooks/use-narrow"
import { intl } from "@/i18n/intl"
import { cn } from "@/lib/utils"

import { AppearanceToggle } from "./appearance-toggle"
import { InstructionsSettings } from "./instructions-settings"
import { LanguageSelect } from "./language-select"
import { ReduceMotionSelect } from "./reduce-motion-select"
import { AudioModelsSettings } from "./models/audio-models-settings"
import { ChatModelsSettings } from "./models/chat-models-settings"
import { ImageEditModelsSettings } from "./models/image-edit-models-settings"
import { ImageModelsSettings } from "./models/image-models-settings"
import { SpeechModelsSettings } from "./models/speech-models-settings"
import { VideoModelsSettings } from "./models/video-models-settings"
import { StorageSettings } from "@/features/storage/storage-settings"
import { SettingsSection } from "./settings-section"

type SettingsNavItem = {
  id: SettingsSectionId
  group: "settings" | "models" | "system" | "app"
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
}

export type SettingsSectionId =
  | "general"
  | "shares"
  | "instructions"
  | "chat-models"
  | "image-models"
  | "image-edit-models"
  | "audio-models"
  | "speech-models"
  | "video-models"
  | "embedding-model"
  | "resources"
  | "storage"
  | "office-support"
  | "network"
  | "plugins"
  | "license"
  | "about"
  | "report-issue"
  | "access"

function GeneralSettings({
  onImported,
}: {
  onImported: (accepted: ImportAccepted) => Promise<void> | void
}) {
  return (
    <SettingsSection
      title={intl.formatMessage({
        id: "settings_general_title",
        defaultMessage: "General",
      })}
      description={intl.formatMessage({
        id: "settings_general_body",
        defaultMessage: "Manage how Notebook looks and behaves on this device.",
      })}
    >
      <div className="flex items-center justify-between gap-8">
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">
            {intl.formatMessage({
              id: "settings_general_appearance_title",
              defaultMessage: "Appearance",
            })}
          </h3>
          <p className="text-sm text-pretty text-muted-foreground">
            {intl.formatMessage({
              id: "settings_general_appearance_body",
              defaultMessage: "Choose how Notebook looks on this device.",
            })}
          </p>
        </div>
        <AppearanceToggle />
      </div>
      <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 id="settings-general-language" className="text-sm font-medium">
            {intl.formatMessage({
              id: "settings_general_language_title",
              defaultMessage: "Language",
            })}
          </h3>
          <p className="text-sm text-pretty text-muted-foreground">
            {intl.formatMessage({
              id: "settings_general_language_body",
              defaultMessage:
                "Choose the language Notebook uses on this device.",
            })}
          </p>
        </div>
        <div className="w-full min-w-0 sm:w-40">
          <LanguageSelect
            aria-labelledby="settings-general-language"
            className="w-full min-w-0"
          />
        </div>
      </div>
      <div className="mt-8 flex items-center justify-between gap-8">
        <div className="flex flex-col gap-1">
          <h3
            id="settings-general-reduce-motion"
            className="text-sm font-medium"
          >
            {intl.formatMessage({
              id: "settings_general_reduce_motion_title",
              defaultMessage: "Reduce motion",
            })}
          </h3>
          <p className="text-sm text-pretty text-muted-foreground">
            {intl.formatMessage({
              id: "settings_general_reduce_motion_body",
              defaultMessage: "Keep animations to a minimum on this device.",
            })}
          </p>
        </div>
        <ReduceMotionSelect
          aria-labelledby="settings-general-reduce-motion"
          className="w-40"
        />
      </div>
      <div className="mt-8 flex items-center justify-between gap-8">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1">
            <h3 className="text-sm font-medium text-balance">
              {intl.formatMessage({
                id: "settings_general_cloud_import_title",
                defaultMessage: "Import from Notebook cloud",
              })}
            </h3>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="bare"
                    className="relative inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground before:absolute before:-inset-2.5 hover:text-foreground focus-visible:ring-2"
                    aria-label={intl.formatMessage({
                      id: "settings_general_cloud_import_info_aria",
                      defaultMessage:
                        "More about importing from Notebook cloud",
                    })}
                  >
                    <InformationCircleIcon
                      className="size-3.5"
                      strokeWidth={1.5}
                    />
                  </Button>
                }
              />
              <TooltipContent
                side="top"
                collisionPadding={12}
                className="max-w-64 leading-5 font-normal"
              >
                {intl.formatMessage({
                  id: "settings_general_cloud_import_tooltip",
                  defaultMessage:
                    "Your workspaces, folders, and chats come with it. Documents come in as text and get indexed after import. Original files and generated artifacts stay in the cloud.",
                })}
              </TooltipContent>
            </Tooltip>
          </div>
          <p className="text-sm text-pretty text-muted-foreground">
            {intl.formatMessage({
              id: "settings_general_cloud_import_body",
              defaultMessage:
                "Upload the ZIP you exported from Notebook cloud.",
            })}
          </p>
        </div>
        <ImportBundleButton onImported={onImported} />
      </div>
    </SettingsSection>
  )
}

// Add future settings pages here; the dialog navigation is generated from this list.
const ALL_SECTIONS = [
  { id: "general", group: "settings", icon: Settings2Icon },
  { id: "shares", group: "settings", icon: ShareIcon },
  { id: "instructions", group: "settings", icon: Chat01Icon },
  { id: "access", group: "settings", icon: LockPasswordIcon },
  { id: "license", group: "settings", icon: LicenseIcon },
  { id: "plugins", group: "settings", icon: PlugIcon },
  { id: "chat-models", group: "models", icon: Chat01Icon },
  { id: "image-models", group: "models", icon: Image01Icon },
  { id: "image-edit-models", group: "models", icon: AiImageEditIcon },
  { id: "audio-models", group: "models", icon: AudioWaveformIcon },
  { id: "speech-models", group: "models", icon: Mic01Icon },
  { id: "video-models", group: "models", icon: Video01Icon },
  { id: "embedding-model", group: "models", icon: EmbeddingIcon },
  { id: "resources", group: "system", icon: CpuIcon },
  { id: "storage", group: "system", icon: HardDriveIcon },
  { id: "office-support", group: "system", icon: File02Icon },
  { id: "network", group: "system", icon: ComputerEthernetIcon },
  { id: "report-issue", group: "app", icon: BugIcon },
  { id: "about", group: "app", icon: InformationCircleIcon },
] satisfies SettingsNavItem[]

// Access is the Docker image's sign-in (ADR 0074); the desktop has none.
// Storage needs main: the Docker image's folder is its volume, and a snap can reach no other.
// License only while licensing runs, which no release does since ADR 0092.
function settingsSections(licensing: boolean) {
  return ALL_SECTIONS.filter(
    (section) =>
      (section.id !== "access" || IN_CONTAINER) &&
      (section.id !== "license" || licensing) &&
      (section.id !== "storage" || window.surfsense?.storage !== undefined)
  )
}

const GROUP_LABELS: Record<SettingsNavItem["group"], () => string> = {
  settings: () =>
    intl.formatMessage({
      id: "settings_nav_title",
      defaultMessage: "Settings",
    }),
  models: () =>
    intl.formatMessage({
      id: "settings_nav_models_title",
      defaultMessage: "Models",
    }),
  system: () =>
    intl.formatMessage({
      id: "settings_nav_system_title",
      defaultMessage: "System",
    }),
  app: () =>
    intl.formatMessage({
      id: "settings_nav_app_title",
      defaultMessage: "App",
    }),
}

const SECTION_LABELS: Record<SettingsSectionId, () => string> = {
  shares: () =>
    intl.formatMessage({ id: "share_settings_title", defaultMessage: "Links" }),
  general: () =>
    intl.formatMessage({
      id: "settings_nav_general_label",
      defaultMessage: "General",
    }),
  instructions: () =>
    intl.formatMessage({
      id: "settings_nav_instructions_label",
      defaultMessage: "Instructions",
    }),
  "chat-models": () =>
    intl.formatMessage({
      id: "settings_nav_chat_label",
      defaultMessage: "Text gen",
    }),
  "image-models": () =>
    intl.formatMessage({
      id: "settings_nav_image_label",
      defaultMessage: "Image gen",
    }),
  "image-edit-models": () =>
    intl.formatMessage({
      id: "settings_nav_image_edit_label",
      defaultMessage: "Image edit",
    }),
  "video-models": () =>
    intl.formatMessage({
      id: "settings_nav_video_label",
      defaultMessage: "Video",
    }),
  "audio-models": () =>
    intl.formatMessage({
      id: "settings_nav_audio_label",
      defaultMessage: "Audio",
    }),
  "speech-models": () =>
    intl.formatMessage({
      id: "settings_nav_speech_label",
      defaultMessage: "Speech recognition",
    }),
  "embedding-model": () =>
    intl.formatMessage({
      id: "settings_nav_embedding_label",
      defaultMessage: "Embedding",
    }),
  storage: () =>
    intl.formatMessage({
      id: "settings_nav_storage_label",
      defaultMessage: "Storage",
    }),
  resources: () =>
    intl.formatMessage({
      id: "settings_nav_resources_label",
      defaultMessage: "Resources",
    }),
  "office-support": () =>
    intl.formatMessage({
      id: "settings_nav_office_support_label",
      defaultMessage: "Office support",
    }),
  network: () =>
    intl.formatMessage({
      id: "settings_nav_network_label",
      defaultMessage: "Network",
    }),
  plugins: () =>
    intl.formatMessage({
      id: "settings_nav_plugins_label",
      defaultMessage: "Plugins",
    }),
  license: () =>
    intl.formatMessage({
      id: "settings_nav_license_label",
      defaultMessage: "License",
    }),
  about: () =>
    intl.formatMessage({
      id: "settings_nav_about_label",
      defaultMessage: "About",
    }),
  access: () =>
    intl.formatMessage({
      id: "settings_nav_access_label",
      defaultMessage: "Access",
    }),
  "report-issue": () =>
    intl.formatMessage({
      id: "settings_nav_report_issue_label",
      defaultMessage: "Report issue",
    }),
}

type DocumentOverflowX = { root: string; body: string }

type PendingSettingsAction =
  { kind: "close" } | { kind: "section"; section: SettingsSectionId }

export function SettingsDialog({
  workspaceId = 1,
  open,
  section,
  askOfficeConsent = false,
  pluginsStart,
  onOpenChange,
  onSectionChange,
  onModelUnavailable = () => undefined,
  onModelSelected,
  onImported = () => undefined,
}: {
  workspaceId?: number
  open: boolean
  section: SettingsSectionId
  /** Opens Office support's download consent with the section. */
  askOfficeConsent?: boolean
  /** Opens Plugins on Browse or on Add custom plugin. */
  pluginsStart?: PluginsStart
  onOpenChange: (open: boolean) => void
  onSectionChange: (section: SettingsSectionId) => void
  onModelUnavailable?: () => void
  onModelSelected: (selection: ModelSelection) => void
  onImported?: (accepted: ImportAccepted) => Promise<void> | void
}) {
  const sections = settingsSections(useLicensing())
  const activeSection =
    sections.find((candidate) => candidate.id === section) ?? sections[0]
  const [instructionsDirty, setInstructionsDirty] = useState(false)
  const [instructionsSaving, setInstructionsSaving] = useState(false)
  const [instructionsResetKey, setInstructionsResetKey] = useState(0)
  // A phone shows the list of sections or one section, never both. Opened
  // for a particular section, it starts on that one.
  const narrow = useNarrow()
  const [listing, setListing] = useState(false)
  const [wasOpen, setWasOpen] = useState(false)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setListing(section === "general")
  }
  const onList = narrow && listing
  const overflowBeforeOpen = useRef<DocumentOverflowX | null>(null)
  const overflowLockOpen = useRef(open)
  const [pendingAction, setPendingAction] =
    useState<PendingSettingsAction | null>(null)
  useInsertionEffect(() => {
    overflowLockOpen.current = open
    if (!open) return
    if (overflowBeforeOpen.current === null) {
      overflowBeforeOpen.current = {
        root: document.documentElement.style.overflowX,
        body: document.body.style.overflowX,
      }
    }
    document.documentElement.style.overflowX = "hidden"
    document.body.style.overflowX = "hidden"
    return () => {
      overflowLockOpen.current = false
      window.setTimeout(() => {
        const previous = overflowBeforeOpen.current
        if (overflowLockOpen.current || previous === null) return
        document.documentElement.style.overflowX = previous.root
        document.body.style.overflowX = previous.body
        overflowBeforeOpen.current = null
      }, 150)
    }
  }, [open])
  const reportInstructionsDirty = useCallback((dirty: boolean) => {
    setInstructionsDirty(dirty)
  }, [])
  const reportInstructionsSaving = useCallback((saving: boolean) => {
    setInstructionsSaving(saving)
  }, [])
  const requestOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      if (instructionsSaving) return
      if (instructionsDirty) {
        setPendingAction({ kind: "close" })
        return
      }
    }
    onOpenChange(nextOpen)
  }
  const requestSectionChange = (nextSection: SettingsSectionId) => {
    if (nextSection === activeSection.id) return
    if (instructionsSaving) return
    if (instructionsDirty) {
      setPendingAction({ kind: "section", section: nextSection })
      return
    }
    onSectionChange(nextSection)
  }
  useBackDismiss(narrow && open, () => requestOpenChange(false))
  useBackDismiss(narrow && open && !listing, () => setListing(true))
  const discardAndContinue = () => {
    if (instructionsSaving) return
    const action = pendingAction
    setPendingAction(null)
    setInstructionsDirty(false)
    setInstructionsResetKey((key) => key + 1)
    if (action?.kind === "close") onOpenChange(false)
    if (action?.kind === "section") onSectionChange(action.section)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={requestOpenChange}
      onOpenChangeComplete={(nextOpen) => {
        overflowLockOpen.current = nextOpen
        const previous = overflowBeforeOpen.current
        if (!nextOpen && previous !== null) {
          document.documentElement.style.overflowX = previous.root
          document.body.style.overflowX = previous.body
          overflowBeforeOpen.current = null
        }
      }}
    >
      <DialogContent
        className={cn(
          "min-h-0 gap-0 overflow-hidden p-0 shadow-xl select-none",
          narrow
            ? "h-dvh max-h-dvh w-screen max-w-none rounded-none sm:max-w-none"
            : "h-192 max-h-[calc(100vh-2rem)] w-5xl rounded-2xl sm:max-w-[calc(100%-2rem)]"
        )}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>
            {intl.formatMessage({
              id: "settings_dialog_title",
              defaultMessage: "Settings",
            })}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({
              id: "settings_dialog_body",
              defaultMessage: "Manage your Notebook preferences.",
            })}
          </DialogDescription>
        </DialogHeader>

        <div
          className={cn(
            "grid h-full min-h-0",
            narrow
              ? "grid-cols-[minmax(0,1fr)]"
              : "grid-cols-[auto_minmax(0,1fr)]"
          )}
        >
          <aside
            hidden={narrow && !listing}
            className={cn(
              "min-h-0 overflow-y-auto overscroll-contain bg-sidebar text-sidebar-foreground",
              narrow ? "w-full p-3" : "w-14 border-r p-1 sm:w-50 sm:p-3"
            )}
          >
            {(Object.keys(GROUP_LABELS) as SettingsNavItem["group"][]).map(
              (group, index) => (
                <div key={group} className={cn(index > 0 && "mt-3")}>
                  <p
                    id={`settings-nav-${group}`}
                    className={cn(
                      "px-2 pb-1.5 text-xs font-medium text-muted-foreground",
                      !narrow && "sr-only sm:not-sr-only",
                      index === 0 ? "pt-5" : "pt-2"
                    )}
                  >
                    {GROUP_LABELS[group]()}
                  </p>
                  <nav
                    className="flex flex-col gap-0.5"
                    aria-labelledby={`settings-nav-${group}`}
                  >
                    {sections
                      .filter((section) => section.group === group)
                      .map((section) => {
                        const Icon = section.icon
                        const selected = section.id === activeSection.id
                        return (
                          <Button
                            static
                            key={section.id}
                            type="button"
                            variant="ghost"
                            className={cn(
                              narrow
                                ? "min-h-11 w-full justify-start rounded-lg px-2.5"
                                : "h-8 min-h-11 w-full justify-center rounded-lg px-0 sm:min-h-0 sm:justify-start sm:px-2.5",
                              selected &&
                                "bg-sidebar-accent text-sidebar-accent-foreground"
                            )}
                            aria-current={selected ? "page" : undefined}
                            aria-label={SECTION_LABELS[section.id]()}
                            disabled={instructionsSaving}
                            onClick={() => {
                              setListing(false)
                              requestSectionChange(section.id)
                            }}
                          >
                            <Icon />
                            <span
                              className={cn(
                                !narrow && "sr-only sm:not-sr-only"
                              )}
                            >
                              {SECTION_LABELS[section.id]()}
                            </span>
                          </Button>
                        )
                      })}
                  </nav>
                </div>
              )
            )}
          </aside>

          {/* Kept mounted under the list, so unsaved text survives it. */}
          <section
            hidden={onList}
            className={cn(
              "min-h-0 min-w-0 overflow-hidden bg-popover text-popover-foreground",
              narrow && !listing && "grid grid-rows-[auto_minmax(0,1fr)]"
            )}
          >
            {narrow ? (
              <div className="border-b px-2 py-2">
                <Button
                  static
                  type="button"
                  variant="ghost"
                  className="min-h-10"
                  onClick={() => setListing(true)}
                >
                  <ChevronLeftIcon data-icon="inline-start" />
                  {intl.formatMessage({
                    id: "settings_back_button",
                    defaultMessage: "Settings",
                  })}
                </Button>
              </div>
            ) : null}
            <div className={narrow ? "min-h-0 min-w-0" : "contents"}>
              {activeSection.id === "general" ? (
                <GeneralSettings onImported={onImported} />
              ) : null}
              {activeSection.id === "shares" ? (
                <ShareSettings
                  workspaceId={workspaceId}
                  onOpenModels={() => onSectionChange("chat-models")}
                />
              ) : null}
              {activeSection.id === "instructions" ? (
                <InstructionsSettings
                  key={instructionsResetKey}
                  onDirtyChange={reportInstructionsDirty}
                  onSavingChange={reportInstructionsSaving}
                  confirmingDiscard={pendingAction !== null}
                  resetKey={instructionsResetKey}
                />
              ) : null}
              {activeSection.id === "chat-models" ? (
                <ChatModelsSettings
                  onModelUnavailable={onModelUnavailable}
                  onSelected={onModelSelected}
                />
              ) : null}
              {activeSection.id === "image-models" ? (
                <ImageModelsSettings onModelUnavailable={onModelUnavailable} />
              ) : null}
              {activeSection.id === "image-edit-models" ? (
                <ImageEditModelsSettings
                  onModelUnavailable={onModelUnavailable}
                />
              ) : null}
              {activeSection.id === "video-models" ? (
                <VideoModelsSettings onModelUnavailable={onModelUnavailable} />
              ) : null}
              {activeSection.id === "audio-models" ? (
                <AudioModelsSettings onModelUnavailable={onModelUnavailable} />
              ) : null}
              {activeSection.id === "speech-models" ? (
                <SpeechModelsSettings />
              ) : null}
              {activeSection.id === "embedding-model" ? (
                <EmbeddingSettings />
              ) : null}
              {activeSection.id === "resources" ? <ResourceSettings /> : null}
              {activeSection.id === "storage" ? <StorageSettings /> : null}
              {activeSection.id === "office-support" ? (
                <OfficeSupportSettings askConsent={askOfficeConsent} />
              ) : null}
              {activeSection.id === "network" ? (
                <NetworkSettings>
                  <SearchServerSetting />
                </NetworkSettings>
              ) : null}
              {activeSection.id === "plugins" ? (
                <PluginsSettings
                  start={pluginsStart}
                  onOpenLicense={() => onSectionChange("license")}
                />
              ) : null}
              {activeSection.id === "license" ? <LicenseSettings /> : null}
              {activeSection.id === "about" ? <AboutSettings /> : null}
              {activeSection.id === "access" ? <AccessSettings /> : null}
              {activeSection.id === "report-issue" ? (
                <ReportIssueSettings />
              ) : null}
            </div>
          </section>
        </div>
        <AlertDialog
          open={pendingAction !== null}
          onOpenChange={(isOpen) => {
            if (!isOpen) setPendingAction(null)
          }}
        >
          <AlertDialogContent className="select-none">
            <AlertDialogHeader>
              <AlertDialogTitle>
                {intl.formatMessage({
                  id: "settings_instructions_discard_title",
                  defaultMessage: "Discard unsaved instructions?",
                })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {intl.formatMessage({
                  id: "settings_instructions_discard_body",
                  defaultMessage:
                    "Your changes have not been saved. Keep editing or discard them.",
                })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel
                disabled={instructionsSaving}
                className="min-h-11"
              >
                {intl.formatMessage({
                  id: "settings_instructions_keep_button",
                  defaultMessage: "Keep editing",
                })}
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={instructionsSaving}
                className="min-h-11"
                onClick={discardAndContinue}
              >
                {intl.formatMessage({
                  id: "settings_instructions_discard_button",
                  defaultMessage: "Discard changes",
                })}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}
