import { readFileSync } from "node:fs"
import { installedPackageSmoke } from "./installed-package-smoke.mjs"
import { installWhenListed, npmErrorCode, waitForPublishedVersion } from "./registry.mjs"

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const version = process.argv[2] ?? pkg.version
let installing = false
try {
  if (process.argv.length > 3) throw new Error("usage: npm run test:published -- [version]")
  /** @param {object} check */
  const report = (check) => console.log(JSON.stringify(check))
  await waitForPublishedVersion(version, { report })
  installing = true
  const smoke = () => installedPackageSmoke(`crispctl@${version}`, version)
  report(await installWhenListed(version, smoke, report))
} catch (error) {
  // execFileSync errors include captured subprocess output; keep that private.
  const message = installing
    ? "Published package installation or executable smoke failed; rerun verification without republishing."
    : error instanceof Error
      ? error.message
      : "Published package verification failed"
  const code = npmErrorCode(error)
  console.error(
    JSON.stringify({ check: "published-package", version, passed: false, code, message }),
  )
  process.exitCode = 1
}
