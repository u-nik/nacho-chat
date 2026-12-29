export interface Catalogs<Language extends string, Texts> {
  // Shows a language as soon as its texts are there. Until then, and if they cannot be loaded, those before stay; what
  // was asked for last counts.
  show: (language: Language) => Promise<void>;
  // The language on show.
  shown: () => Language;
  // The texts of a language, or those on show as long as it is not loaded.
  texts: (language: Language) => Texts;
  subscribe: (listener: () => void) => () => void;
}

// The texts by language, each loaded when it is shown for the first time.
export function createCatalogs<Language extends string, Texts>(
  load: Readonly<Record<Language, () => Promise<Texts>>>,
): Catalogs<Language, Texts> {
  const loaded = new Map<Language, Texts>();
  const loading = new Map<Language, Promise<void>>();
  const listeners = new Set<() => void>();
  let wanted: Language | undefined;
  let current: { language: Language; texts: Texts } | undefined;

  const loadOnce = (language: Language): Promise<void> => {
    const running = loading.get(language);
    if (running !== undefined) {
      return running;
    }
    const started = load[language]()
      .then((texts) => {
        loaded.set(language, texts);
      })
      // The next attempt loads again what failed.
      .finally(() => loading.delete(language));
    loading.set(language, started);
    return started;
  };

  const onShow = () => {
    if (current === undefined) {
      throw new Error("no texts are loaded");
    }
    return current;
  };

  return {
    show: async (language) => {
      wanted = language;
      if (!loaded.has(language)) {
        await loadOnce(language);
      }
      const texts = loaded.get(language);
      if (wanted !== language || current?.language === language || texts === undefined) {
        return;
      }
      current = { language, texts };
      for (const listener of listeners) {
        listener();
      }
    },
    shown: () => onShow().language,
    texts: (language) => loaded.get(language) ?? onShow().texts,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
