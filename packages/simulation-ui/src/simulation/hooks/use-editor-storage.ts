import { useEffect, useRef, useState } from "react";
import {
  createDemoSimulationModel,
  createSchematic,
  createSimulationModel,
  parseEditorStorage,
  PLAYBACK_SPEEDS,
  serializeEditorStorage,
  type BlockTemplate,
  type PartTemplate,
  type SimulationModel,
} from "@orbit/sim-view";
import { withApiHint } from "./api-hint";

export const DEFAULT_STORAGE_KEY_PREFIX = "factory-core";

export interface EditorStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Default storage adapter. This is the only place the editor hooks touch
 * browser local storage; hosts may inject a different `storage` prop
 * instead (W-INJ seam, preserved from the original editor component).
 */
export const defaultStorage: EditorStorageAdapter = {
  getItem(key: string): string | null {
    return window.localStorage.getItem(key);
  },
  setItem(key: string, value: string): void {
    window.localStorage.setItem(key, value);
  },
};

export interface EditorSettings {
  verifyDesignOnSave: boolean;
  confirmBeforeLoadSample: boolean;
  defaultPlaybackSpeed: number;
  darkMode: boolean;
}

const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  verifyDesignOnSave: true,
  confirmBeforeLoadSample: true,
  defaultPlaybackSpeed: 1,
  darkMode: false,
};

export function isPlaybackSpeed(
  value: unknown,
): value is (typeof PLAYBACK_SPEEDS)[number] {
  return PLAYBACK_SPEEDS.some((speed) => speed === value);
}

export interface UseEditorStorageOptions {
  storage: EditorStorageAdapter;
  storageKeyPrefix: string;
  fetchFn: typeof fetch;
  verifyEndpoint: string;
  apiHint?: string;
  scheduleErrorFor: (model: SimulationModel) => string | null;
}

/**
 * Storage load/save, settings persistence, and the save-design flow,
 * extracted mechanically from the editor component. Owns the model,
 * templates, part templates (state plus hand-mirrored refs), editor
 * settings, and the loading/save messages the editor renders.
 */
export function useEditorStorage({
  storage,
  storageKeyPrefix,
  fetchFn,
  verifyEndpoint,
  apiHint,
  scheduleErrorFor,
}: UseEditorStorageOptions) {
  const editorStorageKey = `${storageKeyPrefix}.editor.v1`;
  const editorSettingsKey = `${storageKeyPrefix}.settings.v1`;

  const [model, setModel] = useState(createSimulationModel);
  const modelRef = useRef(model);
  const [templates, setTemplates] = useState<BlockTemplate[]>([]);
  const templatesRef = useRef(templates);
  const [partTemplates, setPartTemplates] = useState<PartTemplate[]>([]);
  const partTemplatesRef = useRef(partTemplates);
  const [loadingMessage, setLoadingMessage] = useState<string | null>(
    "Loading saved design…",
  );
  const [settings, setSettings] = useState(DEFAULT_EDITOR_SETTINGS);
  const [saveMessage, setSaveMessage] = useState("");
  const saveRequestInFlight = useRef(false);

  function commitModel(nextModel: SimulationModel) {
    modelRef.current = nextModel;
    setModel(nextModel);
  }

  function commitTemplates(nextTemplates: BlockTemplate[]) {
    templatesRef.current = nextTemplates;
    setTemplates(nextTemplates);
  }

  function commitPartTemplates(nextParts: PartTemplate[]) {
    partTemplatesRef.current = nextParts;
    setPartTemplates(nextParts);
  }

  // Mount-only load: uses the storage and key prefix from the first render.
  useEffect(() => {
    try {
      const serialized = storage.getItem(editorStorageKey);
      const saved = parseEditorStorage(serialized);
      if (saved) {
        modelRef.current = saved.model;
        templatesRef.current = saved.templates;
        partTemplatesRef.current = saved.parts;
        setModel(saved.model);
        setTemplates(saved.templates);
        setPartTemplates(saved.parts);
      } else {
        const demo = createDemoSimulationModel();
        modelRef.current = demo;
        setModel(demo);
        if (serialized) {
          setSaveMessage("Saved design is invalid; loaded the sample line instead.");
        }
      }
    } catch {
      setSaveMessage("Could not load the saved design from browser storage.");
    } finally {
      try {
        const serializedSettings = storage.getItem(editorSettingsKey);
        if (serializedSettings) {
          const parsed: unknown = JSON.parse(serializedSettings);
          if (
            typeof parsed === "object" &&
            parsed !== null &&
            "verifyDesignOnSave" in parsed &&
            typeof parsed.verifyDesignOnSave === "boolean" &&
            "confirmBeforeLoadSample" in parsed &&
            typeof parsed.confirmBeforeLoadSample === "boolean" &&
            "defaultPlaybackSpeed" in parsed &&
            isPlaybackSpeed(parsed.defaultPlaybackSpeed) &&
            (!("darkMode" in parsed) || typeof parsed.darkMode === "boolean")
          ) {
            setSettings({
              verifyDesignOnSave: parsed.verifyDesignOnSave,
              confirmBeforeLoadSample: parsed.confirmBeforeLoadSample,
              defaultPlaybackSpeed: parsed.defaultPlaybackSpeed,
              darkMode: "darkMode" in parsed ? parsed.darkMode === true : false,
            });
          } else {
            setSaveMessage("Saved editor settings are invalid; using defaults.");
          }
        }
      } catch {
        setSaveMessage("Could not load editor settings from browser storage.");
      }
      setLoadingMessage(null);
    }
  }, []);

  async function saveDesign(): Promise<boolean> {
    if (saveRequestInFlight.current) {
      return false;
    }
    const scheduleError = scheduleErrorFor(modelRef.current);
    if (scheduleError) {
      setSaveMessage(`Design was not saved: ${scheduleError}`);
      return false;
    }
    saveRequestInFlight.current = true;
    try {
      if (settings.verifyDesignOnSave) {
        setLoadingMessage("Verifying design…");
        let response: Response;
        try {
          response = await fetchFn(verifyEndpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ schematic: createSchematic(modelRef.current) }),
          });
        } catch {
          throw new Error(
            withApiHint(
              verifyEndpoint,
              "Design verification failed: cannot reach the Go API",
              apiHint,
            ),
          );
        }
        const result: unknown = await response.json().catch(() => undefined);
        if (!response.ok) {
          const errors =
            typeof result === "object" &&
            result !== null &&
            "errors" in result &&
            Array.isArray(result.errors)
              ? result.errors.filter(
                  (message): message is string => typeof message === "string",
                )
              : [];
          const apiError =
            typeof result === "object" &&
            result !== null &&
            "error" in result &&
            typeof result.error === "string"
              ? result.error
              : undefined;
          const detail =
            errors.join(" ") ||
            apiError ||
            `Design verification failed with status ${response.status}.`;
          if (response.status === 403 || response.status === 503) {
            throw new Error(withApiHint(verifyEndpoint, detail, apiHint));
          }
          throw new Error(detail);
        }
      }
      storage.setItem(
        editorStorageKey,
        serializeEditorStorage({
          model: modelRef.current,
          templates: templatesRef.current,
          parts: partTemplatesRef.current,
        }),
      );
      setSaveMessage(
        settings.verifyDesignOnSave
          ? "Design verified and saved on this device."
          : "Design saved on this device.",
      );
      return true;
    } catch (error) {
      setSaveMessage(
        error instanceof Error
          ? `Design was not saved: ${error.message}`
          : "Design was not saved because an unexpected error occurred.",
      );
      return false;
    } finally {
      saveRequestInFlight.current = false;
      setLoadingMessage(null);
    }
  }

  function updateSettings(nextSettings: EditorSettings) {
    try {
      storage.setItem(
        editorSettingsKey,
        JSON.stringify(nextSettings),
      );
      setSettings(nextSettings);
    } catch {
      setSaveMessage("Could not save editor settings to browser storage.");
    }
  }

  return {
    model,
    modelRef,
    commitModel,
    templates,
    templatesRef,
    commitTemplates,
    partTemplates,
    partTemplatesRef,
    commitPartTemplates,
    settings,
    updateSettings,
    loadingMessage,
    setLoadingMessage,
    saveMessage,
    setSaveMessage,
    saveDesign,
  };
}
