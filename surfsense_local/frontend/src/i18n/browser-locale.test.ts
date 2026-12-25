import { afterEach, describe, expect, it, vi } from "vitest"

import { browserLocale, LOCALE_KEY } from "./browser-locale"

function browserLanguages(languages: string[]) {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(languages)
}

describe("the browser's locale, without Electron", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it("defaults directly to Vietnamese on a fresh browser, ignoring browser languages", async () => {
    localStorage.clear()
    browserLanguages(["en-US"])
    expect(await browserLocale.preference()).toBe("vi")
    expect(browserLocale.get()).toBe("vi")
    expect(localStorage.getItem(LOCALE_KEY)).toBeNull()
  })

  it("keeps a saved locale over the browser's languages", async () => {
    browserLanguages(["ja-JP"])
    localStorage.setItem(LOCALE_KEY, "en")
    expect(await browserLocale.preference()).toBe("en")
    expect(browserLocale.get()).toBe("en")
  })

  it("follows browser languages when the saved preference is system", async () => {
    browserLanguages(["vi-VN"])
    localStorage.setItem(LOCALE_KEY, "system")
    expect(await browserLocale.preference()).toBe("system")
    expect(browserLocale.get()).toBe("vi")
  })

  it("reads an unknown stored choice as system", async () => {
    browserLanguages(["fr-FR"])
    localStorage.setItem(LOCALE_KEY, "klingon")
    expect(await browserLocale.preference()).toBe("system")
    expect(browserLocale.get()).toBe("fr")
  })

  it("tells listeners the language a choice resolves to", async () => {
    browserLanguages(["ko-KR"])
    const listener = vi.fn()
    const stop = browserLocale.onChange(listener)
    await browserLocale.set("es")
    await browserLocale.set("system")
    stop()
    await browserLocale.set("ru")
    expect(listener.mock.calls).toEqual([["es"], ["ko"]])
  })

  it("follows a choice made in another tab", () => {
    browserLanguages(["en-US"])
    const listener = vi.fn()
    const stop = browserLocale.onChange(listener)
    localStorage.setItem(LOCALE_KEY, "hi")
    window.dispatchEvent(new StorageEvent("storage", { key: LOCALE_KEY }))
    stop()
    expect(listener).toHaveBeenCalledWith("hi")
  })

  it("follows the browser's languages when they change", () => {
    browserLanguages(["en-US"])
    localStorage.setItem(LOCALE_KEY, "system")
    const listener = vi.fn()
    const stop = browserLocale.onChange(listener)
    browserLanguages(["pt-PT"])
    window.dispatchEvent(new Event("languagechange"))
    stop()
    expect(listener).toHaveBeenCalledWith("pt-BR")
  })
})
