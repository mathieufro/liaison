// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Parallel test namespaces share one bucket. An app's packages were kept at
// `instance/apps/<name>/` for all of them, so one namespace pruning or
// uninstalling an app deleted the package another was materialising (NoSuchKey
// on instance/apps/invoicing/<version>.liaisonapp in a full run). Each namespace
// now has its own folder; production keeps `instance/apps/`.
import { describe, expect, it } from "bun:test"
import { packagesRoot } from "~/modules/apps/package-store"

const INSTANCE_FOLDER = /^instance\/([A-Za-z0-9._-]+\/)+$/ // deleteInstancePrefix's guard

describe("app packages per test namespace", () => {
  it("production keeps instance/apps/, and the test prefix is ignored outside NODE_ENV=test", () => {
    expect(packagesRoot({ NODE_ENV: "production" })).toBe("instance/apps/")
    expect(packagesRoot({ NODE_ENV: "production", LIAISON_TEST_PACKAGE_PREFIX: "tree_1_n1" })).toBe(
      "instance/apps/",
    )
    expect(
      packagesRoot({ NODE_ENV: "development", LIAISON_TEST_PACKAGE_PREFIX: "tree_1_n1" }),
    ).toBe("instance/apps/")
    expect(packagesRoot({ NODE_ENV: "test" })).toBe("instance/apps/")
  })

  it("two namespaces' prune and uninstall folders never cover each other's packages", () => {
    const a = packagesRoot({ NODE_ENV: "test", LIAISON_TEST_PACKAGE_PREFIX: "tree_3564_n1" })
    const b = packagesRoot({ NODE_ENV: "test", LIAISON_TEST_PACKAGE_PREFIX: "tree_3564_n10" })
    const shared = "instance/apps/"
    // Uninstall deletes <root><name>/ (deleteStoredPackages), prune deletes <root><name>/<version>.liaisonapp.
    for (const [mine, theirs] of [
      [a, b],
      [b, a],
      [a, shared],
      [shared, a],
    ]) {
      const uninstall = `${mine}invoicing/`
      const theirPackage = `${theirs}invoicing/0.49.12.liaisonapp`
      expect(theirPackage.startsWith(uninstall)).toBe(false)
      expect(`${mine}invoicing/0.49.12.liaisonapp`).not.toBe(theirPackage)
      // The folder is still one deleteInstancePrefix accepts.
      expect(uninstall).toMatch(INSTANCE_FOLDER)
    }
  })
})
