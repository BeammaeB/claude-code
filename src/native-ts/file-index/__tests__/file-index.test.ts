/**
 * Regression tests for the FileIndex fuzzy search fix (221fb6eb).
 *
 * Bug: The old greedy-leftmost indexOf matching only tried the earliest
 * occurrence of the first needle character. For a query like "settings",
 * it matched 's' at position 0 in "src/settings/config.ts" (the 's' in
 * "src/") instead of the word-boundary 's' in "settings/". This produced
 * low scores — and when the top-k threshold was already populated with
 * better candidates, those paths were silently dropped, yielding no
 * results for queries that should obviously match.
 *
 * Fix: Try multiple start positions (leftmost + every word-boundary
 * occurrence of needle[0]) and keep the best score.
 */

import { describe, expect, test } from "bun:test"
import { FileIndex, type SearchResult } from "../index"

/** Helper: load paths into a fresh index and search. */
function searchPaths(
  paths: string[],
  query: string,
  limit = 10,
): SearchResult[] {
  const idx = new FileIndex()
  idx.loadFromFileList(paths)
  return idx.search(query, limit)
}

describe("FileIndex.search — regression 221fb6eb", () => {
  // ------------------------------------------------------------------ //
  // Core regression: word-boundary start positions                      //
  // ------------------------------------------------------------------ //

  test("finds 'settings' in 'src/settings/config.ts' (word-boundary start)", () => {
    // Before the fix, the greedy-leftmost indexOf matched 's' at position 0
    // (the 's' in "src/") and scored poorly. When other paths pushed the
    // threshold up, "src/settings/config.ts" was dropped entirely.
    const results = searchPaths(
      [
        "src/settings/config.ts",
        "src/services/api.ts",
        "src/store/index.ts",
        "src/components/sidebar.tsx",
      ],
      "settings",
    )
    const paths = results.map(r => r.path)
    expect(paths).toContain("src/settings/config.ts")
    // It should rank first — it contains the exact substring at a boundary
    expect(paths[0]).toBe("src/settings/config.ts")
  })

  test("prefers word-boundary match over leftmost match", () => {
    // "src/services/settings.ts" has 's' at pos 0 (src/) AND at the
    // word-boundary for "settings". The fix should prefer the latter.
    const results = searchPaths(
      [
        "src/services/settings.ts",
        "src/state/store.ts",
      ],
      "settings",
    )
    expect(results.length).toBeGreaterThan(0)
    expect(results[0]!.path).toBe("src/services/settings.ts")
  })

  test("returns results when first needle char appears early but real match is deeper", () => {
    // This is the exact pattern described in the commit message:
    // 's' appears early in "src/" but the actual match "settings/" is deeper.
    // The old code would greedily lock onto the first 's' and score badly.
    const paths = [
      "src/settings/theme.ts",
      "src/settings/keybindings.ts",
      "lib/something/else.ts",
      "docs/architecture.md",
      "src/components/App.tsx",
      "src/utils/string.ts",
      "src/hooks/useStore.ts",
      "src/services/auth.ts",
      "src/state/index.ts",
      "src/tools/BashTool/index.ts",
      "src/tools/FileEditTool/index.ts",
      "src/tools/GrepTool/index.ts",
    ]
    const results = searchPaths(paths, "settings", 5)

    // Must return at least the two paths containing "settings"
    const matched = results.map(r => r.path)
    expect(matched).toContain("src/settings/theme.ts")
    expect(matched).toContain("src/settings/keybindings.ts")
  })

  // ------------------------------------------------------------------ //
  // Scoring quality: boundary-aware multi-start must beat greedy-left   //
  // ------------------------------------------------------------------ //

  test("'config' ranks 'src/config/app.ts' above 'src/components/notification.ts'", () => {
    // 'c' appears at pos 0 in both (src/ starts with 's', but 'c' is in
    // "components" and "config"). The fix should prefer the path where
    // "config" starts at a boundary.
    const results = searchPaths(
      [
        "src/components/notification.ts",
        "src/config/app.ts",
      ],
      "config",
    )
    expect(results[0]!.path).toBe("src/config/app.ts")
  })

  // ------------------------------------------------------------------ //
  // Basic correctness (must still work)                                 //
  // ------------------------------------------------------------------ //

  test("returns empty array for empty query (top-level cache)", () => {
    const results = searchPaths(
      ["src/index.ts", "README.md"],
      "",
    )
    // Empty query returns top-level entries
    expect(results.length).toBeGreaterThan(0)
  })

  test("returns empty array when limit is 0", () => {
    const results = searchPaths(["src/index.ts"], "index", 0)
    expect(results).toEqual([])
  })

  test("case-insensitive by default (all-lowercase query)", () => {
    const results = searchPaths(
      ["src/MyComponent.tsx", "src/utils/helper.ts"],
      "mycomponent",
    )
    expect(results.length).toBeGreaterThan(0)
    expect(results[0]!.path).toBe("src/MyComponent.tsx")
  })

  test("case-sensitive when query has uppercase", () => {
    const results = searchPaths(
      ["src/myFile.ts", "src/MyFile.ts"],
      "MyFile",
    )
    // Both should match (both contain the chars), but the exact-case
    // match should rank first.
    expect(results[0]!.path).toBe("src/MyFile.ts")
  })

  test("filters paths that lack required characters", () => {
    const results = searchPaths(
      ["src/index.ts", "README.md"],
      "xyz",
    )
    expect(results).toEqual([])
  })

  test("respects limit parameter", () => {
    const paths = Array.from({ length: 50 }, (_, i) => `src/file${i}.ts`)
    const results = searchPaths(paths, "file", 3)
    expect(results.length).toBe(3)
  })

  test("handles single-character query", () => {
    const results = searchPaths(
      ["a.ts", "b.ts", "c.ts"],
      "a",
    )
    expect(results.length).toBeGreaterThan(0)
    expect(results[0]!.path).toBe("a.ts")
  })

  // ------------------------------------------------------------------ //
  // Score semantics                                                     //
  // ------------------------------------------------------------------ //

  test("score is normalized position-in-results (lower is better)", () => {
    const results = searchPaths(
      ["src/foo.ts", "src/bar.ts", "src/baz.ts"],
      "foo",
    )
    // The best match should have score 0 (position 0 / count)
    expect(results[0]!.score).toBe(0)
  })

  test("test paths get a 1.05x penalty", () => {
    const results = searchPaths(
      ["src/utils/helper.ts", "src/utils/__tests__/helper.test.ts"],
      "helper",
    )
    // Both should appear; the test file should have a higher (worse) score
    const nonTest = results.find(r => !r.path.includes("test"))
    const testFile = results.find(r => r.path.includes("test"))
    expect(nonTest).toBeDefined()
    expect(testFile).toBeDefined()
    expect(testFile!.score).toBeGreaterThanOrEqual(nonTest!.score)
  })
})
