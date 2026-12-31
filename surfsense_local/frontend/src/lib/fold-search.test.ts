import { describe, expect, it } from "vitest"

import { foldSearch } from "./fold-search"

describe("foldSearch", () => {
  it("folds Vietnamese text in either Unicode form and case", () => {
    for (const value of ["Điều khoản đính kèm", "ĐIỀU KHOẢN ĐÍNH KÈM".normalize("NFD")]) {
      expect(foldSearch(value)).toBe("dieu khoan dinh kem")
    }
    expect(foldSearch("Quyền lợi")).toBe("quyen loi")
  })

  it("preserves Devanagari combining marks", () => {
    expect(foldSearch("हिन्दी")).toBe("हिन्दी")
  })
})
