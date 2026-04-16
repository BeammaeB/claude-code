/**
 * Regression tests for execFileNoThrowWithCwd — fix 221fb6eb.
 *
 * Bug: execa v9 renamed the `signal` option to `cancelSignal`. The old
 * code passed `signal: abortSignal`, which execa did not recognise. This
 * caused a TypeError at call-time, making every `git ls-files` invocation
 * fail silently (caught → empty stdout → no file suggestions in the
 * @typeahead UI).
 *
 * Fix: Pass `cancelSignal` instead of `signal` so AbortSignal-based
 * cancellation works correctly.
 */

import { describe, expect, test } from "bun:test"
import { execFileNoThrowWithCwd } from "../execFileNoThrow"

describe("execFileNoThrowWithCwd — regression 221fb6eb", () => {
  test("does not throw when abortSignal is provided", async () => {
    // Before the fix, passing an AbortSignal caused a TypeError because
    // execa v9 expects `cancelSignal`, not `signal`.
    const controller = new AbortController()
    const result = await execFileNoThrowWithCwd("echo", ["hello"], {
      abortSignal: controller.signal,
      timeout: 5000,
    })

    // Should succeed without throwing
    expect(result.code).toBe(0)
    expect(result.stdout.trim()).toBe("hello")
  })

  test("abortSignal actually cancels a long-running command", async () => {
    const controller = new AbortController()

    // Start a long sleep and abort immediately
    const promise = execFileNoThrowWithCwd("sleep", ["30"], {
      abortSignal: controller.signal,
      timeout: 10000,
    })

    // Abort after a short delay
    setTimeout(() => controller.abort(), 100)
    const result = await promise

    // The command should have been cancelled (non-zero exit)
    expect(result.code).not.toBe(0)
  })

  test("returns stdout/stderr on success without abortSignal", async () => {
    const result = await execFileNoThrowWithCwd("echo", ["world"], {
      timeout: 5000,
    })
    expect(result.code).toBe(0)
    expect(result.stdout.trim()).toBe("world")
    expect(result.stderr).toBe("")
  })

  test("returns non-zero code for failing commands", async () => {
    const result = await execFileNoThrowWithCwd("false", [], {
      timeout: 5000,
    })
    expect(result.code).not.toBe(0)
  })

  test("supports cwd option", async () => {
    const result = await execFileNoThrowWithCwd("pwd", [], {
      cwd: "/tmp",
      timeout: 5000,
    })
    expect(result.code).toBe(0)
    expect(result.stdout.trim()).toBe("/tmp")
  })
})
